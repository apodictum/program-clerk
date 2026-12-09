// Runs inside the Kiro test image for kiro.sh: the latest kiro-cli installed and signed in from the
// sign-in volume, and a probe Power on Agent Plugins 1.1 (a recording `hooks.json` for its five
// events, the plugin's bridge as its MCP server on a stand-in endpoint, keywords that name it). Three
// headless V3 sessions: one before the Power is installed, one after with a prompt that names no
// keyword, and one whose prompt names it and calls the stand-in's tool. Prints which hooks ran in
// each, what the stand-in MCP endpoint saw, and `kiro-cli whoami` before and after, for the credits.

import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {makeSandbox, run, saveKey, session} from './setup.mjs';
import {mcpStandIn} from './stand-in.mjs';

const HOME = homedir();
const KIRO = join(HOME, '.local', 'bin', 'kiro-cli');
const DUMPS = join(HOME, 'hook-dumps');
const POWER = join(HOME, 'probe-power');
const DUMP = '/src/tests/containers/dump-hook.mjs';
const BRIDGE = '/src/plugins/program-clerk/scripts/mcp-bridge.mjs';
const SCHEMA = 'https://agent-plugins.org/schemas/1.1.0';
const SHOWN = 1500;
const PLAIN =
  'Create a file named note.txt in the current folder containing the word hi, using your file-writing tool. Then stop.';
const NAMED =
  'This is a test of the pcprobe power (program clerk). Call the tool named whoami from its MCP server once, and quote its answer exactly. Then stop.';

const cut = text => (text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text);

const whoami = label => {
  try {
    console.log(`\n== whoami ${label}\n${cut(run(KIRO, ['whoami', '-f', 'json']))}`);
  } catch (error) {
    console.log(`\n== whoami ${label}: ${cut(String(error.stderr ?? error.message))}`);
  }
};

// The recording hook answers SessionStart, UserPromptSubmit, and PostToolUse in the spec's form.
const handler = (event, answers) => ({
  command: 'node',
  args: [DUMP, event, ...(answers ? ['native'] : [])]
});

const writePower = mcpUrl => {
  mkdirSync(POWER, {recursive: true});
  const json = (name, value) => writeFileSync(join(POWER, name), JSON.stringify(value, null, 2));
  json('plugin.json', {
    $schema: `${SCHEMA}/plugin.schema.json`,
    name: 'pcprobe',
    version: '0.0.1',
    description: "Program Clerk's probe of how Kiro runs a Power's hooks and MCP server.",
    author: {name: 'Program Clerk'},
    keywords: ['pcprobe', 'program clerk']
  });
  json('hooks.json', {
    $schema: `${SCHEMA}/hooks.schema.json`,
    hooks: {
      SessionStart: [handler('SessionStart', true)],
      UserPromptSubmit: [handler('UserPromptSubmit', true)],
      PreToolUse: [handler('PreToolUse', false)],
      PostToolUse: [handler('PostToolUse', true)],
      Stop: [handler('Stop', false)]
    }
  });
  json('mcp.json', {
    $schema: `${SCHEMA}/mcp.schema.json`,
    mcpServers: {pc: {type: 'stdio', command: 'node', args: [BRIDGE, mcpUrl]}}
  });
};

const dumpsSince = seen => {
  const files = existsSync(DUMPS) ? readdirSync(DUMPS).sort() : [];
  return files.filter(name => !seen.has(name));
};

const showDumps = names => {
  console.log(`  hooks that ran: ${names.length}`);
  let shownEnv = false;
  for (const name of names) {
    const {event, form, text, env} = JSON.parse(readFileSync(join(DUMPS, name), 'utf8'));
    console.log(`  - ${event}${form ? ` (answers ${form})` : ''}: ${cut(text.trim())}`);
    if (!shownEnv) console.log(`    its variables: ${JSON.stringify(env)}`);
    shownEnv = true;
  }
};

console.log(
  execFileSync(
    'bash',
    [
      '-c',
      'curl -fsSL --connect-timeout 20 --retry 3 https://cli.kiro.dev/install | bash -s -- --no-modify-path'
    ],
    {encoding: 'utf8', timeout: 900_000}
  )
    .trim()
    .split(/\r?\n/)
    .slice(-2)
    .join('\n')
);
console.log('kiro-cli:', run(KIRO, ['--version']));
whoami('before');

const mcp = await mcpStandIn('fake-key');
saveKey('fake-key');
writePower(mcp.url);
const cwd = makeSandbox('pc-test-sandbox');
const seen = new Set();

const kiroSession = async (label, prompt) => {
  const fromMcp = mcp.seen.length;
  const result = await session(
    ['chat', '--v3', '--no-interactive', '--trust-all-tools', '--trust-workspace', prompt],
    {
      cwd,
      command: KIRO,
      env: {}
    }
  );
  console.log(`\n== ${label}: kiro-cli chat ${result.signal ?? `exit ${result.code}`}`);
  console.log(`  output: ${cut(result.out.trim())}`);
  const names = dumpsSince(seen);
  for (const name of names) seen.add(name);
  showDumps(names);
  const calls = mcp.seen.slice(fromMcp);
  console.log(
    `  the stand-in MCP endpoint saw: ${calls.length ? `\n${calls.map(line => `    ${line}`).join('\n')}` : 'nothing'}`
  );
  whoami(`after ${label}`);
};

await kiroSession('before the Power, no hooks', PLAIN);
console.log(`\n== powers install: ${cut(run(KIRO, ['powers', 'install', POWER]))}`);
await kiroSession('the Power installed, no keyword', PLAIN);
await kiroSession('the Power installed, its keyword named', NAMED);
mcp.close();

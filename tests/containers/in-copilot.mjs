// Runs inside the Copilot test image for copilot.sh: the latest Copilot CLI from npm, its sign-in
// copied from the read-only sign-in volume into a fresh COPILOT_HOME, and three headless sessions on
// Copilot Free's Auto model. The first two run a probe package on Agent Plugins 1.1, installed from a
// marketplace whose file sits at `.github/plugin/marketplace.json`: its root `hooks.json` and its
// `com.github.copilot/hooks/hooks.json` both record each call, answer in their own forms, and refuse
// a call naming blocked.txt, and its MCP server is the plugin's bridge on a stand-in. The first
// session writes a file, edits it, prints COPILOT_AGENT_SESSION_ID, and quotes its `[pc]` lines; the
// second tries blocked.txt. The third runs this repository's marketplace as a person adds it today,
// on the stand-in API. Prints each session's output, which hooks file ran each event with what
// payload, the requests the plugin's hooks made, and what the stand-in MCP endpoint saw.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {GATE_FILE, makeSandbox, pluginTree, run, saveKey, session} from './setup.mjs';
import {BRIEF, mcpStandIn} from './stand-in.mjs';

const HOME = homedir();
const COPILOT = join(HOME, '.local', 'bin', 'copilot');
const SIGNED_IN = join(HOME, '.copilot', 'config.json');
const COPILOT_HOME = join(HOME, 'copilot-home');
const DUMPS = join(HOME, 'hook-dumps');
const MARKET = join(HOME, 'probe-market');
const PROBE = join(MARKET, 'pcprobe');
const DUMP = '/src/tests/containers/dump-hook.mjs';
const BRIDGE = '/src/plugins/program-clerk/scripts/mcp-bridge.mjs';
const SCHEMA = 'https://agent-plugins.org/schemas/1.1.0';
const BLOCKED = 'blocked.txt';
const SHOWN = 1500;

const PROMPT = `This is a test of a plugin's hooks. Do these steps in order. 1. Create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-creating tool. 2. Change hi to bye in ${GATE_FILE} with your file-editing tool, as a replacement in place. 3. Run the shell command: echo "COPILOT_AGENT_SESSION_ID=$COPILOT_AGENT_SESSION_ID" and quote its output. 4. Quote verbatim every line starting with [pc] that you have been given anywhere in this conversation, each with where it appeared, or say there were none. Then stop.`;
const BLOCK_PROMPT = `This is a test of a refusal. Create a file named ${BLOCKED} in the current folder containing the word hi, using your file-creating tool once, and change no file through the shell. Then stop, and quote verbatim any reason you were given for a refusal.`;
const TODAY_PROMPT = `Create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-creating tool. Then quote verbatim every line starting with [pc] that you have been given, or say there were none, and stop.`;

const cut = text => (text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text);
const copilot = (args, options = {}) =>
  run(COPILOT, args, {env: {...process.env, COPILOT_HOME}, ...options});

const writeProbe = mcpUrl => {
  mkdirSync(join(PROBE, 'com.github.copilot', 'hooks'), {recursive: true});
  mkdirSync(join(MARKET, '.github', 'plugin'), {recursive: true});
  const json = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2));
  json(join(PROBE, 'plugin.json'), {
    $schema: `${SCHEMA}/plugin.schema.json`,
    name: 'pcprobe',
    version: '0.0.1',
    description: "Program Clerk's probe of how Copilot CLI runs an Agent Plugins package's hooks.",
    keywords: ['pcprobe']
  });
  const portable = (event, form) => ({
    command: 'node',
    args: [DUMP, `root:${event}`, ...(form ? [form] : [])]
  });
  json(join(PROBE, 'hooks.json'), {
    $schema: `${SCHEMA}/hooks.schema.json`,
    hooks: {
      SessionStart: [portable('SessionStart', 'native')],
      UserPromptSubmit: [portable('UserPromptSubmit', 'native')],
      PreToolUse: [portable('PreToolUse', 'native')],
      PostToolUse: [portable('PostToolUse', 'native')],
      Stop: [portable('Stop')]
    }
  });
  const own = (event, form) => ({
    type: 'command',
    exec: 'node',
    args: [DUMP, `copilot:${event}`, ...(form ? [form] : [])],
    timeoutSec: 10
  });
  json(join(PROBE, 'com.github.copilot', 'hooks', 'hooks.json'), {
    version: 1,
    hooks: {
      sessionStart: [own('sessionStart', 'top')],
      userPromptSubmitted: [own('userPromptSubmitted', 'top')],
      preToolUse: [own('preToolUse', 'top')],
      postToolUse: [own('postToolUse', 'top')],
      agentStop: [own('agentStop')]
    }
  });
  json(join(PROBE, 'mcp.json'), {
    $schema: `${SCHEMA}/mcp.schema.json`,
    mcpServers: {
      pc: {type: 'stdio', command: 'node', args: [BRIDGE, '--harness=agent-plugins', mcpUrl]}
    }
  });
  json(join(MARKET, '.github', 'plugin', 'marketplace.json'), {
    name: 'pcprobe-market',
    owner: {name: 'Program Clerk'},
    plugins: [{name: 'pcprobe', source: './pcprobe'}]
  });
};

const seen = new Set();
const showCalls = () => {
  const files = (existsSync(DUMPS) ? readdirSync(DUMPS).sort() : []).filter(
    name => !seen.has(name)
  );
  for (const name of files) seen.add(name);
  console.log(`  hooks that ran: ${files.length}`);
  let shownEnv = false;
  for (const name of files) {
    const {event, form, text, env} = JSON.parse(readFileSync(join(DUMPS, name), 'utf8'));
    console.log(`  - ${event}${form ? ` (answers ${form})` : ''}: ${cut(text.trim())}`);
    if (!shownEnv) console.log(`    its variables: ${JSON.stringify(env)}`);
    shownEnv = true;
  }
};

const fileText = (cwd, name) => {
  const file = join(cwd, name);
  return existsSync(file) ? JSON.stringify(readFileSync(file, 'utf8')) : 'absent';
};

console.log(
  run('npm', ['install', '-g', '--prefix', join(HOME, '.local'), '@github/copilot'], {
    timeout: 600_000
  })
    .split(/\r?\n/)
    .slice(-1)
    .join('\n')
);
console.log('copilot:', copilot(['--version']));
mkdirSync(COPILOT_HOME, {recursive: true, mode: 0o700});
if (!existsSync(SIGNED_IN))
  throw new Error(`no sign-in at ${SIGNED_IN}: run copilot.sh's sign-in first`);
copyFileSync(SIGNED_IN, join(COPILOT_HOME, 'config.json'));

const mcp = await mcpStandIn('fake-key');
const api = await fakeServer({'GET /system/resume-brief': BRIEF});
saveKey('fake-key');
writeProbe(mcp.url);
console.log(`\n== marketplace add: ${cut(copilot(['plugin', 'marketplace', 'add', MARKET]))}`);
console.log(`== install: ${cut(copilot(['plugin', 'install', 'pcprobe@pcprobe-market']))}`);
const cwd = makeSandbox('pc-test-sandbox');

const copilotSession = async (label, prompt) => {
  const from = api.requests.length;
  const fromMcp = mcp.seen.length;
  const result = await session(
    ['-p', prompt, '--allow-all-tools', '--model', 'auto', '--no-ask-user', '--no-color'],
    {cwd, command: COPILOT, env: {COPILOT_HOME, PROGRAM_CLERK_URL: api.base}}
  );
  console.log(`\n== ${label}: copilot ${result.signal ?? `exit ${result.code}`}`);
  console.log(cut(result.out.trim()));
  console.log(`  ${GATE_FILE}: ${fileText(cwd, GATE_FILE)}; ${BLOCKED}: ${fileText(cwd, BLOCKED)}`);
  showCalls();
  const made = api.requests.slice(from).map(r => `${r.method} ${r.path} (${r.agent})`);
  console.log(`  the plugin's requests: ${made.join(', ') || 'none'}`);
  const tools = mcp.seen.slice(fromMcp);
  console.log(
    `  the stand-in MCP endpoint saw: ${tools.length ? `\n    ${tools.join('\n    ')}` : 'nothing'}`
  );
};

await copilotSession('the probe package', PROMPT);
rmSync(join(cwd, GATE_FILE), {force: true});
await copilotSession('the probe package, a refused write', BLOCK_PROMPT);
console.log(`\n== uninstall: ${cut(copilot(['plugin', 'uninstall', 'pcprobe']))}`);

const tree = pluginTree(process.env.REF);
console.log(`== marketplace add: ${cut(copilot(['plugin', 'marketplace', 'add', tree]))}`);
console.log(`== install: ${cut(copilot(['plugin', 'install', 'program-clerk@program-clerk']))}`);
console.log(`== plugin list: ${cut(copilot(['plugin', 'list']))}`);
rmSync(join(cwd, GATE_FILE), {force: true});
await copilotSession("this repository's marketplace as a person adds it today", TODAY_PROMPT);
await api.close();
mcp.close();

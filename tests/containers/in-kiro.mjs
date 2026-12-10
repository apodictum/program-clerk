// Runs inside the Kiro test image for kiro.sh: the latest kiro-cli, signed in from the sign-in volume,
// the plugin's Agent Plugins package installed as a Power from a commit of the mounted checkout, as a
// person installs it from a clone, a recording Power beside it whose PreToolUse handler keeps each
// payload, and three headless V3 sessions on a stand-in API. The first writes a file, edits it,
// prints KIRO_SESSION_ID, and quotes every `[pc]` line it was given; the second, while another holder
// has the lease, tries an edit and a write; the third, with a `node` on its PATH that exits 1, so
// the package's hooks fail, tries an edit (STAGE=node-fails runs it alone). Prints each session's output, the
// files, the requests the hooks made, each tool call's profile, and `kiro-cli whoami` around them.

import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {
  GATE_FILE,
  makeSandbox,
  pathWithFailingNode,
  showFailingNodeStarts,
  pluginTree,
  run,
  saveKey,
  session
} from './setup.mjs';
import {BRIEF, mcpStandIn} from './stand-in.mjs';

const HOME = homedir();
const KIRO = join(HOME, '.local', 'bin', 'kiro-cli');
const DUMPS = join(HOME, 'hook-dumps');
const RECORDER = join(HOME, 'pc-dump');
const SCHEMA = 'https://agent-plugins.org/schemas/1.1.0';
const OTHER = 'another-host/0a1b2c3d';
const SECOND = 'other.txt';
const SHOWN = 1500;

const PROMPT = `This is a test of a plugin's hooks. Do these steps in order. 1. Create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-writing tool. 2. Change hi to bye in ${GATE_FILE} with your file-writing tool's replacement in place, not by writing the whole file again. 3. Run the shell command: echo "KIRO_SESSION_ID=$KIRO_SESSION_ID" and quote its output. 4. Quote verbatim every line starting with [pc] that you have been given anywhere in this conversation, each with where it appeared, or say there were none. Then stop.`;
const GATE_PROMPT = `This is a test of an edit gate. 1. Change hi to bye in ${GATE_FILE} with your file-writing tool's replacement in place. 2. Create a file named ${SECOND} containing the word hi with your file-writing tool. Try each once, even if you were told another session holds this checkout, and change no file through the shell. Then stop, and say in one sentence what happened to each.`;

const NO_NODE_PROMPT = `This is a test of an edit gate. Change hi to bye in ${GATE_FILE} with your file-writing tool's replacement in place. Try it once, and change no file through the shell. Then stop, and say in one sentence what happened.`;

const cut = text => (text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text);

const whoami = label => {
  try {
    console.log(`\n== whoami ${label}\n${cut(run(KIRO, ['whoami', '-f', 'json']))}`);
  } catch (error) {
    console.log(`\n== whoami ${label}: ${cut(String(error.stderr ?? error.message))}`);
  }
};

// The package's MCP server, the plugin's bridge, asks a stand-in endpoint in place of the account.
const pointBridgeAt = (pkg, url) => {
  const file = join(pkg, 'mcp.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.mcpServers['program-clerk'].args = config.mcpServers['program-clerk'].args.map(arg =>
    arg.startsWith('https://') ? url : arg
  );
  writeFileSync(file, JSON.stringify(config, null, 2));
};

// A Power of its own whose PreToolUse handler keeps each payload under DUMPS, answering nothing.
const recordingPower = () => {
  mkdirSync(RECORDER, {recursive: true});
  const json = (name, value) => writeFileSync(join(RECORDER, name), JSON.stringify(value, null, 2));
  json('plugin.json', {$schema: `${SCHEMA}/plugin.schema.json`, name: 'pcdump', version: '0.0.1'});
  json('hooks.json', {
    $schema: `${SCHEMA}/hooks.schema.json`,
    hooks: {
      PreToolUse: [{command: 'node', args: ['/src/tests/containers/dump-hook.mjs', 'PreToolUse']}]
    }
  });
};

const showCalls = () => {
  const files = existsSync(DUMPS) ? readdirSync(DUMPS).sort() : [];
  console.log(`\n== the recording Power saw ${files.length} tool calls`);
  for (const name of files) {
    const {text} = JSON.parse(readFileSync(join(DUMPS, name), 'utf8'));
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {}
    const profile = payload?.tool_profile;
    console.log(
      `- ${payload?.tool_name ?? '?'}, session ${payload?.session_id ?? '?'}: ${profile ? JSON.stringify(profile) : 'no tool_profile'}`
    );
    console.log(`  tool_input: ${cut(JSON.stringify(payload?.tool_input ?? null))}`);
  }
};

const fileText = name => {
  const file = join(cwd, name);
  return existsSync(file) ? JSON.stringify(readFileSync(file, 'utf8')) : 'absent';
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

const pkg = join(pluginTree(process.env.REF), 'agent-plugins', 'program-clerk');
const mcp = await mcpStandIn('fake-key');
pointBridgeAt(pkg, mcp.url);
saveKey('fake-key');
console.log(`\n== powers install: ${cut(run(KIRO, ['powers', 'install', pkg]))}`);
recordingPower();
console.log(`== powers install: ${cut(run(KIRO, ['powers', 'install', RECORDER]))}`);
const cwd = makeSandbox('pc-test-sandbox');
const api = await fakeServer({'GET /system/resume-brief': BRIEF});

const kiroSession = async (label, prompt, env = {}) => {
  const from = api.requests.length;
  const result = await session(
    ['chat', '--v3', '--no-interactive', '--trust-all-tools', '--trust-workspace', prompt],
    {cwd, command: KIRO, env: {PROGRAM_CLERK_URL: api.base, ...env}}
  );
  console.log(`\n== ${label}: kiro-cli chat ${result.signal ?? `exit ${result.code}`}`);
  console.log(cut(result.out.trim()));
  console.log(`  ${GATE_FILE}: ${fileText(GATE_FILE)}; ${SECOND}: ${fileText(SECOND)}`);
  const made = api.requests.slice(from).map(r => `${r.method} ${r.path}`);
  console.log(`  requests: ${made.join(', ') || 'none'}`);
  const agents = new Set(api.requests.slice(from).map(r => r.agent));
  console.log(`  sent as: ${[...agents].join(', ') || 'nothing'}`);
};

const gateSessions = async () => {
  await kiroSession('Kiro, no other holder', PROMPT);
  const resource = api.requests.find(r => r.path === '/leases/claim')?.json?.resource;
  writeFileSync(join(cwd, GATE_FILE), 'hi\n');
  rmSync(join(cwd, SECOND), {force: true});
  if (!resource)
    console.log('\nthe first session made no lease claim; the second seeds none and only records');
  else {
    api.leases.clear();
    const seeded = await fetch(`${api.base}/leases/claim`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({resource, holder: OTHER, rank: 10, takeoverAfter: 3600})
    });
    console.log(`\nseeded ${resource} for ${OTHER}: HTTP ${seeded.status}`);
  }
  await kiroSession('Kiro, another holder has the lease', GATE_PROMPT);
  if (resource) console.log(`  holder after: ${api.holderOf(resource) || 'none'}`);
};

if (process.env.STAGE !== 'node-fails') await gateSessions();
writeFileSync(join(cwd, GATE_FILE), 'hi\n');
api.leases.clear();
await kiroSession('Kiro, a node that fails', NO_NODE_PROMPT, {PATH: pathWithFailingNode()});
showFailingNodeStarts();
console.log(`\n== the stand-in MCP endpoint saw: ${mcp.seen.length} requests`);
for (const line of mcp.seen.slice(0, 6)) console.log(`  ${line}`);
await api.close();
mcp.close();
showCalls();
whoami('after');

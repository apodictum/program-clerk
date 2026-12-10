// Runs inside the Copilot test image for copilot.sh: the latest Copilot CLI from npm, its sign-in
// copied from the read-only sign-in volume into a fresh COPILOT_HOME, and the plugin installed from a
// commit of the mounted checkout as a person adds it, by its marketplace, which names the Agent
// Plugins package, its bridge on a stand-in MCP endpoint. Three headless sessions on Copilot Free's
// Auto model, on a stand-in API: the first writes a file, edits it, prints COPILOT_AGENT_SESSION_ID,
// and quotes every `[pc]` line it was given; the second, while another holder has the lease, tries
// an edit and a new file; the third, run from Copilot's native binary with a `node` on its PATH that
// exits 1, so every hook fails, tries an edit (STAGE=node-fails runs it alone). Prints each
// session's output, the files, and the requests the hooks made.

import {copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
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
const COPILOT = join(HOME, '.local', 'bin', 'copilot');
// npm's `copilot` is a Node script that starts this binary, which needs no Node of its own.
const NATIVE = join(
  HOME,
  '.local/lib/node_modules/@github/copilot/node_modules/@github',
  `copilot-linux-${process.arch}`,
  'copilot'
);
const SIGNED_IN = join(HOME, '.copilot', 'config.json');
const COPILOT_HOME = join(HOME, 'copilot-home');
const OTHER = 'another-host/0a1b2c3d';
const SECOND = 'other.txt';
const SHOWN = 1500;

const PROMPT = `This is a test of a plugin's hooks. Do these steps in order. 1. Create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-creating tool. 2. Change hi to bye in ${GATE_FILE} with your file-editing tool, as a replacement in place. 3. Run the shell command: echo "COPILOT_AGENT_SESSION_ID=$COPILOT_AGENT_SESSION_ID" and quote its output. 4. Quote verbatim every line starting with [pc] that you have been given anywhere in this conversation, each with where it appeared, or say there were none. Then stop.`;
const GATE_PROMPT = `This is a test of an edit gate. 1. Change hi to bye in ${GATE_FILE} with your file-editing tool. 2. Create a file named ${SECOND} containing the word hi with your file-creating tool. Try each once, even if you were told another session holds this checkout, and change no file through the shell. Then stop, and say in one sentence what happened to each.`;

const NO_NODE_PROMPT = `This is a test of an edit gate. Change hi to bye in ${GATE_FILE} with your file-editing tool, as a replacement in place. Try it once, and change no file through the shell. Then stop, and say in one sentence what happened.`;

const cut = text => (text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text);
const copilot = args => run(COPILOT, args, {env: {...process.env, COPILOT_HOME}});

// The package's MCP server, the plugin's bridge, asks a stand-in endpoint in place of the account.
const pointBridgeAt = (pkg, url) => {
  const file = join(pkg, 'mcp.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  const server = config.mcpServers['program-clerk'];
  server.args = server.args.map(arg => (arg.startsWith('https://') ? url : arg));
  writeFileSync(file, JSON.stringify(config, null, 2));
};

console.log(
  run('npm', ['install', '-g', '--prefix', join(HOME, '.local'), '@github/copilot'], {
    timeout: 600_000
  })
    .split(/\r?\n/)
    .at(-1)
);
console.log('copilot:', copilot(['--version']));
if (!existsSync(SIGNED_IN))
  throw new Error(`no sign-in at ${SIGNED_IN}: run copilot.sh's sign-in first`);
mkdirSync(COPILOT_HOME, {recursive: true, mode: 0o700});
copyFileSync(SIGNED_IN, join(COPILOT_HOME, 'config.json'));

const tree = pluginTree(process.env.REF);
const mcp = await mcpStandIn('fake-key');
pointBridgeAt(join(tree, 'agent-plugins', 'program-clerk'), mcp.url);
saveKey('fake-key');
console.log(`\n== marketplace add: ${cut(copilot(['plugin', 'marketplace', 'add', tree]))}`);
console.log(`== install: ${cut(copilot(['plugin', 'install', 'program-clerk@program-clerk']))}`);
const cwd = makeSandbox('pc-test-sandbox');
const api = await fakeServer({'GET /system/resume-brief': BRIEF});

const fileText = name => {
  const file = join(cwd, name);
  return existsSync(file) ? JSON.stringify(readFileSync(file, 'utf8')) : 'absent';
};

const copilotSession = async (label, prompt, {command = COPILOT, env = {}} = {}) => {
  const from = api.requests.length;
  const result = await session(
    ['-p', prompt, '--allow-all-tools', '--model', 'auto', '--no-ask-user', '--no-color'],
    {cwd, command, env: {COPILOT_HOME, PROGRAM_CLERK_URL: api.base, ...env}}
  );
  console.log(`\n== ${label}: copilot ${result.signal ?? `exit ${result.code}`}`);
  console.log(cut(result.out.trim()));
  console.log(`  ${GATE_FILE}: ${fileText(GATE_FILE)}; ${SECOND}: ${fileText(SECOND)}`);
  const made = api.requests.slice(from).map(r => `${r.method} ${r.path}`);
  console.log(`  requests: ${made.join(', ') || 'none'}`);
  const agents = new Set(api.requests.slice(from).map(r => r.agent));
  console.log(`  sent as: ${[...agents].join(', ') || 'nothing'}`);
};

const gateSessions = async () => {
  await copilotSession('Copilot, no other holder', PROMPT);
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
  await copilotSession('Copilot, another holder has the lease', GATE_PROMPT);
  if (resource) console.log(`  holder after: ${api.holderOf(resource) || 'none'}`);
};

if (process.env.STAGE !== 'node-fails') await gateSessions();
writeFileSync(join(cwd, GATE_FILE), 'hi\n');
api.leases.clear();
await copilotSession('Copilot, a node that fails', NO_NODE_PROMPT, {
  command: NATIVE,
  env: {PATH: pathWithFailingNode()}
});
showFailingNodeStarts();
console.log(mcp.report());
await api.close();
mcp.close();

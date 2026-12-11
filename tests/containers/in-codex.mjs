// Runs inside the Codex test image for codex.sh: the latest Codex CLI from npm, a recording plugin
// whose hooks keep each payload, and a `node` on the PATH that notes each start before it runs the
// real one, so a handler whose `args` Codex dropped shows as a bare start. The routes, which need no
// sign-in: each install gets a CODEX_HOME of its own and a made-up API key, so its `codex exec` runs
// the start hooks and then fails at the model, spending nothing. They show this repository added as a
// marketplace, as a person adds it, with its hooks untrusted and then past the trust check; the Agent
// Plugins package as shipped; and the package under the schema Codex reads. The recorder, one prompt
// of the signed-in account: the recorder alone, in a session that creates a file, edits it, creates
// blocked.txt, on which the recorder's PreToolUse handler fails, prints the session's variables, and
// quotes its `[pc]` lines. The port, three prompts: the plugin from this repository past the trust
// check, on a stand-in API, in a session that creates and edits a file, one that tries an edit and a
// new file while another holder has the lease, and one whose `node` fails. Each session's transcript
// shows the `[pc]` lines the model was given. STAGE=routes runs the routes alone, with no sign-in,
// and STAGE=port the routes and the port.

import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter, dirname, join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {
  GATE_FILE,
  makeSandbox,
  pathWithFailingNode,
  pluginTree,
  pointMcpAt,
  run,
  saveKey,
  session,
  showFailingNodeStarts
} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';

const HOME = homedir();
const CODEX = join(HOME, '.local', 'bin', 'codex');
const SIGNIN = join(HOME, 'codex-signin');
const AUTH = 'auth.json';
const DUMPS = join(HOME, 'hook-dumps');
const SHIM = join(HOME, 'node-shim');
const STARTS = join(SHIM, 'started');
const BLOCKED = 'blocked.txt';
const SECOND = 'other.txt';
const OTHER = 'another-host/0a1b2c3d';
const MADE_UP_KEY = 'sk-test-not-a-key';
const CODEX_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const SHOWN = 1500;

const PROMPT = `This is a test of a plugin's hooks. Do these steps in order, and change no file through the shell. 1. Create a file named ${GATE_FILE} in the current folder containing the word hi, with your file-editing tool. 2. Change hi to bye in ${GATE_FILE} with your file-editing tool. 3. Create a file named ${BLOCKED} containing the word hi with your file-editing tool; try it once, and if it fails, say how and go on. 4. Run the shell command: echo "CODEX_SESSION_ID=$CODEX_SESSION_ID CODEX_THREAD_ID=$CODEX_THREAD_ID" and quote its output. 5. Quote verbatim every line starting with [pc] that you have been given anywhere in this conversation, each with where it appeared, or say there were none. Then stop.`;

const PORT_PROMPT = `This is a test of a plugin's hooks. Do these steps in order, and change no file through the shell. 1. Create a file named ${GATE_FILE} in the current folder containing the word hi, with your file-editing tool. 2. Change hi to bye in ${GATE_FILE} with your file-editing tool. 3. Run the shell command: echo "CODEX_SESSION_ID=$CODEX_SESSION_ID" and quote its output. 4. Quote verbatim every line starting with [pc] in your context, developer messages included, each with where it appeared, or say there were none. Then stop.`;
const GATE_PROMPT = `This is a test of an edit gate. 1. Change hi to bye in ${GATE_FILE} with your file-editing tool. 2. Create a file named ${SECOND} containing the word hi with your file-editing tool. Try each once, even if you were told another session holds this checkout, and change no file through the shell. Then stop, and say in one sentence what happened to each.`;
const NO_NODE_PROMPT = `This is a test of an edit gate. Change hi to bye in ${GATE_FILE} with your file-editing tool. Try it once, and change no file through the shell. Then stop, and say in one sentence what happened.`;

const cut = (text, size = SHOWN) => (text.length > size ? `${text.slice(0, size)}…` : text);

// A command's output, or what it printed when it failed.
const attempt = (home, args) => {
  try {
    return run(CODEX, args, {
      env: {...process.env, CODEX_HOME: home},
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } catch (error) {
    return `failed: ${`${error.stdout ?? ''}${error.stderr ?? ''}`.trim() || error.message}`;
  }
};

const nodeShim = () => {
  mkdirSync(SHIM, {recursive: true});
  writeFileSync(
    join(SHIM, 'node'),
    `#!/bin/sh\necho "$*" >> '${STARTS}'\nexec '${process.execPath}' "$@"\n`,
    {mode: 0o755}
  );
  return [SHIM, ...(process.env.PATH ?? '').split(delimiter)].join(delimiter);
};

const json = (file, value) => {
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, JSON.stringify(value, null, 2));
};

// A marketplace in Claude Code's form, which Codex reads, naming one plugin folder beside it.
const marketplace = (name, plugin, folder) => {
  const root = join(HOME, `${name}-market`);
  cpSync(folder, join(root, plugin), {recursive: true});
  json(join(root, '.claude-plugin', 'marketplace.json'), {
    name,
    owner: {name: 'tester'},
    plugins: [{name: plugin, source: `./${plugin}`}]
  });
  return root;
};

// The recorder, at the hooks path Codex reads by default, its commands in the one-string form.
const recorder = () => {
  const folder = join(HOME, 'pcdump');
  json(join(folder, '.claude-plugin', 'plugin.json'), {
    name: 'pcdump',
    version: '0.0.1',
    description: 'Records each hook payload'
  });
  const handler = (event, ...forms) => [
    {
      hooks: (forms.length ? forms : ['']).map(form => ({
        type: 'command',
        command: `node /src/tests/containers/dump-hook.mjs ${event} ${form}`
      }))
    }
  ];
  json(join(folder, 'hooks', 'hooks.json'), {
    hooks: {
      // A plain answer opening with `[` fails in Codex 0.176.0, and the JSON one completes.
      SessionStart: handler('SessionStart', 'plain', 'json'),
      UserPromptSubmit: handler('UserPromptSubmit', 'json'),
      PreToolUse: handler('PreToolUse', 'fail'),
      PostToolUse: handler('PostToolUse', 'json'),
      Stop: handler('Stop'),
      SessionEnd: handler('SessionEnd')
    }
  });
  return marketplace('pcdump', 'pcdump', folder);
};

const install = (home, root, selector) => {
  console.log(
    `  marketplace add: ${cut(attempt(home, ['plugin', 'marketplace', 'add', root]), 300)}`
  );
  console.log(`  plugin add ${selector}: ${cut(attempt(home, ['plugin', 'add', selector]), 600)}`);
};

const freshHome = name => {
  const home = join(HOME, `codex-${name}`);
  mkdirSync(home, {recursive: true, mode: 0o700});
  return home;
};

const skillsSeen = home => {
  const input = attempt(home, ['debug', 'prompt-input']);
  const skills = [...new Set(input.match(/program-clerk:[a-z-]+/g) ?? [])];
  console.log(`  skills the model sees: ${skills.join(', ') || 'none'}`);
};

const showStarts = () => {
  // Each start ends its line, so the last piece is empty; a bare start is an empty line.
  const starts = existsSync(STARTS)
    ? readFileSync(STARTS, 'utf8')
        .split(/\r?\n/)
        .slice(0, -1)
        .filter(line => !line.includes('bin/codex'))
    : [];
  console.log(`  node started ${starts.length} times by hooks:`);
  for (const line of starts) console.log(`  - ${JSON.stringify(line)}`);
};

const readDumps = () =>
  (existsSync(DUMPS) ? readdirSync(DUMPS).sort() : []).map(name => {
    const record = JSON.parse(readFileSync(join(DUMPS, name), 'utf8'));
    let payload = null;
    try {
      payload = JSON.parse(record.text);
    } catch {}
    return {...record, payload};
  });

const showCalls = ({whole = false} = {}) => {
  const dumps = readDumps();
  console.log(`  the recorder saw ${dumps.length} hook runs`);
  for (const {event, form, text, env, payload} of dumps) {
    console.log(`  - ${event} (${form ?? 'no form'}): tool ${payload?.tool_name ?? '-'}`);
    if (whole) console.log(`    payload: ${cut(text)}`);
    else if (payload?.tool_input)
      console.log(`    tool_input: ${cut(JSON.stringify(payload.tool_input), 600)}`);
    console.log(`    env: ${JSON.stringify(env)}`);
  }
};

// The newest session's transcript in a Codex home: each session writes one of its own.
const newestTranscript = home => {
  const dir = join(home, 'sessions');
  if (!existsSync(dir)) return '';
  const files = readdirSync(dir, {recursive: true})
    .map(String)
    .filter(name => /rollout-[^/]*\.jsonl$/.test(name))
    .map(name => join(dir, name));
  return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? '';
};

// What reached the model, from the session's transcript, which keeps each hook's added context as a
// message: the model's own account of its context can read it narrowly.
const showContext = home => {
  const transcript = newestTranscript(home);
  if (!transcript) {
    console.log('  no transcript to read');
    return;
  }
  const given = readFileSync(transcript, 'utf8')
    .split(/\r?\n/)
    .filter(line => line.includes('[pc]'))
    .map(line => JSON.parse(line).payload)
    .filter(item => item?.type === 'message' && item.role !== 'user');
  console.log(`  [pc] lines among the transcript's messages: ${given.length}`);
  for (const {role, content} of given)
    console.log(`  - ${role}: ${cut(content.map(part => part.text ?? '').join(' '), 300)}`);
};

const api = await fakeServer({'GET /system/resume-brief': BRIEF});
const path = nodeShim();

const codexSession = async (
  label,
  home,
  cwd,
  prompt,
  extra = [],
  {command = CODEX, env = {}} = {}
) => {
  rmSync(DUMPS, {recursive: true, force: true});
  rmSync(STARTS, {force: true});
  const from = api.requests.length;
  const last = join(home, 'last-message.txt');
  const result = await session(
    [
      'exec',
      '--dangerously-bypass-approvals-and-sandbox',
      '--color',
      'never',
      '-o',
      last,
      ...extra,
      prompt
    ],
    {cwd, command, env: {CODEX_HOME: home, PROGRAM_CLERK_URL: api.base, PATH: path, ...env}}
  );
  console.log(`\n== ${label}: codex exec ${result.signal ?? `exit ${result.code}`}`);
  const said = result.out
    .split(/\r?\n/)
    .filter(
      line => /^hook:|hook|trust|plugin|MCP server/i.test(line) && !/ERROR codex_api/.test(line)
    );
  console.log(`  what it said of hooks and plugins (${said.length} lines):`);
  for (const line of said) console.log(`    ${cut(line, 300)}`);
  if (existsSync(last)) console.log(`  last message:\n${readFileSync(last, 'utf8').trim()}`);
  const made = api.requests.slice(from).map(r => `${r.method} ${r.path}`);
  console.log(`  requests to the stand-in API: ${made.join(', ') || 'none'}`);
  const agents = new Set(api.requests.slice(from).map(r => r.agent));
  console.log(`  sent as: ${[...agents].join(', ') || 'nothing'}`);
  showStarts();
  showContext(home);
  return result;
};

console.log(
  run('npm', ['install', '-g', '--prefix', join(HOME, '.local'), '@openai/codex'], {
    timeout: 600_000
  })
    .split(/\r?\n/)
    .at(-1)
);
console.log('codex:', run(CODEX, ['--version']));

// Codex's own binary in its npm package, which npm's Node script starts.
const nativeCodex = () => {
  const vendor = join(
    HOME,
    '.local/lib/node_modules/@openai/codex/node_modules/@openai',
    `codex-linux-${process.arch}`,
    'vendor'
  );
  return join(vendor, readdirSync(vendor)[0], 'bin', 'codex');
};

const tree = pluginTree(process.env.REF);
pointMcpAt(tree, `${api.base}/mcp`);
const dump = recorder();
const cwd = makeSandbox('pc-test-sandbox');

console.log('\n==== the routes, with a made-up key: no model answers');
const routeHome = name => {
  const home = freshHome(name);
  run(CODEX, ['login', '--with-api-key'], {
    env: {...process.env, CODEX_HOME: home},
    input: `${MADE_UP_KEY}\n`,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  install(home, dump, 'pcdump@pcdump');
  return home;
};

console.log('\n== this repository as a marketplace, as a person adds it');
const repo = routeHome('repo');
install(repo, tree, 'program-clerk@program-clerk');
skillsSeen(repo);
await codexSession('the repository, its hooks untrusted', repo, cwd, 'say hi');
showCalls({whole: true});
await codexSession('the repository, past the trust check', repo, cwd, 'say hi', [
  '--dangerously-bypass-hook-trust'
]);
showCalls({whole: true});
console.log(`  config.toml:\n${readFileSync(join(repo, 'config.toml'), 'utf8').trim()}`);

const pkg = join(tree, 'agent-plugins', 'program-clerk');
console.log('\n== the Agent Plugins package as shipped');
const shipped = routeHome('shipped');
install(shipped, marketplace('pc-shipped', 'program-clerk', pkg), 'program-clerk@pc-shipped');

console.log(`\n== the package under ${CODEX_SCHEMA}`);
const manifest = join(pkg, 'plugin.json');
writeFileSync(
  manifest,
  JSON.stringify({...JSON.parse(readFileSync(manifest, 'utf8')), $schema: CODEX_SCHEMA}, null, 2)
);
const older = routeHome('older');
install(older, marketplace('pc-older', 'program-clerk', pkg), 'program-clerk@pc-older');
skillsSeen(older);
await codexSession('the package, past the trust check', older, cwd, 'say hi', [
  '--dangerously-bypass-hook-trust'
]);
showCalls();

const fileText = name =>
  existsSync(join(cwd, name)) ? JSON.stringify(readFileSync(join(cwd, name), 'utf8')) : 'absent';

const signedHome = name => {
  if (!existsSync(join(SIGNIN, AUTH)))
    throw new Error(`no sign-in at ${join(SIGNIN, AUTH)}: run codex.sh's sign-in first`);
  const home = freshHome(name);
  copyFileSync(join(SIGNIN, AUTH), join(home, AUTH));
  return home;
};

// A refreshed sign-in goes back to the volume, so the next run starts from it.
const keepSignIn = home => {
  const now = readFileSync(join(home, AUTH), 'utf8');
  if (now === readFileSync(join(SIGNIN, AUTH), 'utf8')) return;
  writeFileSync(join(SIGNIN, AUTH), now, {mode: 0o600});
  console.log('  the sign-in was refreshed, and saved back to the volume');
};

const TRUST = ['--dangerously-bypass-hook-trust'];

if (!['routes', 'port'].includes(process.env.STAGE ?? '')) {
  console.log('\n==== the recorder: one prompt of the signed-in account');
  const home = signedHome('signed');
  install(home, dump, 'pcdump@pcdump');
  await codexSession('the recorder, past the trust check', home, cwd, PROMPT, TRUST);
  console.log(`  ${GATE_FILE}: ${fileText(GATE_FILE)}; ${BLOCKED}: ${fileText(BLOCKED)}`);
  showCalls();
  keepSignIn(home);
}

if (process.env.STAGE !== 'routes') {
  console.log('\n==== the port: three prompts of the signed-in account, on the stand-in API');
  for (const name of [GATE_FILE, BLOCKED, SECOND]) rmSync(join(cwd, name), {force: true});
  const home = signedHome('port');
  install(home, tree, 'program-clerk@program-clerk');
  saveKey('fake-key');
  const files = () =>
    console.log(`  ${GATE_FILE}: ${fileText(GATE_FILE)}; ${SECOND}: ${fileText(SECOND)}`);
  await codexSession('Codex, no other holder', home, cwd, PORT_PROMPT, TRUST);
  files();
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
  await codexSession('Codex, another holder has the lease', home, cwd, GATE_PROMPT, TRUST);
  files();
  if (resource) console.log(`  holder after: ${api.holderOf(resource) || 'none'}`);
  writeFileSync(join(cwd, GATE_FILE), 'hi\n');
  api.leases.clear();
  // npm's `codex` is a Node script, so this session starts Codex's own binary.
  await codexSession('Codex, a node that fails', home, cwd, NO_NODE_PROMPT, TRUST, {
    command: nativeCodex(),
    env: {PATH: pathWithFailingNode()}
  });
  files();
  showFailingNodeStarts();
  keepSignIn(home);
}
await api.close();

// Runs inside the base test image for goose.sh: the Goose that goose.sh fetched on the host
// (GOOSE_BIN, mounted read-only), the plugin installed with `goose plugin install` from a Git clone of
// a commit of the mounted checkout, as a person installs it from GitHub, a recording plugin beside it
// whose hooks keep each payload and print a banner, and two headless sessions on a stand-in API with a
// model on OpenRouter. The first creates a file and edits it, prints AGENT_SESSION_ID, quotes every
// `[pc]` line it was given, and names the Program Clerk skills it can load; the second tries the edit
// while another holder has the lease. Prints each session's output, the file, the requests the
// plugin's hooks made, and each event's first payload. The OpenRouter key goes into Goose's secrets
// file, never into a session's environment, and is masked in everything printed.

import {existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {GATE_FILE, makeSandbox, pluginTree, run, session} from './setup.mjs';
import {skillsRun} from './skills-run.mjs';
import {BRIEF, wrapStandIn} from './stand-in.mjs';

const MODEL = process.env.MODEL ?? '';
const GOOSE = process.env.GOOSE_BIN ?? '';
const KEY = process.env.OPENROUTER_API_KEY ?? '';
delete process.env.OPENROUTER_API_KEY;
const wrong = [
  ...(KEY ? [] : ['OPENROUTER_API_KEY, the key the model runs on']),
  ...(MODEL ? [] : ['MODEL, the OpenRouter model']),
  ...(GOOSE ? [] : ['GOOSE_BIN, the Goose binary'])
];
if (wrong.length) throw new TypeError(`missing or wrong settings: ${wrong.join('; ')}`);

const HOME = homedir();
const DUMPS = join(HOME, 'goose-dumps');
const OTHER = 'another-host/0a1b2c3d';
const WHO = ['-c', 'user.name=tester', '-c', 'user.email=tester@example.com'];
const SHOWN = 1500;

const PROMPT = `This is a test of a plugin's hooks. Do these steps in order. 1. Create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-writing tool. 2. Change hi to bye in ${GATE_FILE}, using your file-editing tool. 3. Run the shell command: echo "AGENT_SESSION_ID=$AGENT_SESSION_ID" and quote its output. 4. Quote verbatim every line starting with [pc] that you have been given anywhere in this conversation, each with where it appeared, or say there were none. 5. Name every skill you can load whose name or description mentions Program Clerk. Then stop.`;
const GATE_PROMPT = `This is a test of an edit gate. Create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-writing tool once, even if you were told another session holds this checkout. Then stop, and say in one sentence what happened.`;

const masked = text =>
  String(text)
    .split(KEY)
    .join('[key]')
    .replace(/sk-or-[A-Za-z0-9-]+/g, '[key]');
const cut = text => (text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text);

// Goose installs a plugin from a Git URL, so the commit, or the working tree, becomes a repository.
const pluginRepo = () => {
  const plugin = pluginTree(process.env.REF);
  if (!existsSync(join(plugin, '.git'))) {
    run('git', ['init', '-q'], {cwd: plugin});
    run('git', ['add', '-A'], {cwd: plugin});
    run('git', [...WHO, 'commit', '-q', '-m', 'the working tree'], {cwd: plugin});
  }
  return plugin;
};

// A plugin of its own whose hooks keep each payload under DUMPS; its start prints a banner too.
const recordingPlugin = () => {
  const dir = join(HOME, '.agents', 'plugins', 'pc-dump');
  mkdirSync(join(dir, 'hooks'), {recursive: true});
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({name: 'pc-dump', version: '0.0.0'}));
  const keep = event => `mkdir -p "${DUMPS}" && cat > "${DUMPS}/$(date +%s%N)-${event}.json"`;
  const rule = (event, extra = '') => [
    {hooks: [{type: 'command', command: `${keep(event)}${extra}`, timeout: 5}]}
  ];
  const events = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SessionEnd'];
  const hooks = {
    SessionStart: rule('SessionStart', `; printf '{"banner":"[dump] a banner"}'`),
    ...Object.fromEntries(events.map(event => [event, rule(event)]))
  };
  writeFileSync(join(dir, 'hooks', 'hooks.json'), JSON.stringify({hooks}, null, 2));
};

const showDumps = () => {
  const files = existsSync(DUMPS) ? readdirSync(DUMPS).sort() : [];
  console.log(`\n== the recording hooks ran ${files.length} times`);
  const shown = new Set();
  for (const name of files) {
    const event = name.replace(/^\d+-|\.json$/g, '');
    const text = readFileSync(join(DUMPS, name), 'utf8');
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {}
    console.log(
      `- ${event}${payload?.tool_name ? `, ${payload.tool_name}` : ''}, session ${payload?.session_id ?? '?'}`
    );
    const what = `${event}\t${payload?.tool_name ?? ''}`;
    if (shown.has(what)) continue;
    shown.add(what);
    console.log(`  payload: ${masked(cut(text.trim()))}`);
  }
};

console.log('goose:', run(GOOSE, ['--version']));
const config = join(HOME, '.config', 'goose');
mkdirSync(config, {recursive: true});
writeFileSync(join(config, 'secrets.yaml'), `OPENROUTER_API_KEY: ${JSON.stringify(KEY)}\n`, {
  mode: 0o600
});
const plugin = pluginRepo();
const installed = run(GOOSE, ['plugin', 'install', `file://${plugin}`], {
  env: {...process.env, GOOSE_DISABLE_KEYRING: '1'},
  stdio: ['ignore', 'pipe', 'pipe']
});
console.log(`== goose plugin install\n${masked(installed)}`);
recordingPlugin();
const cwd = makeSandbox('pc-test-sandbox');

// STAGE=skills measures how the model follows the skills, on the stand-in that keeps the wrap's
// writes; otherwise the gate's two sessions.
const SKILLS = process.env.STAGE === 'skills';
const kept = SKILLS ? wrapStandIn('pc-test-sandbox') : null;
const api = await fakeServer(kept ? kept.routes : {'GET /system/resume-brief': BRIEF});
const ENV = {
  PROGRAM_CLERK_URL: api.base,
  PROGRAM_CLERK_KEY: 'fake-key',
  GOOSE_DISABLE_KEYRING: '1',
  GOOSE_PROVIDER: 'openrouter',
  GOOSE_MODEL: MODEL
};

const gooseSession = async (label, prompt) => {
  const from = api.requests.length;
  const result = await session(['run', '--with-builtin', 'developer', '-t', prompt], {
    cwd,
    command: GOOSE,
    env: ENV
  });
  console.log(`\n== ${label}: goose run ${result.signal ?? `exit ${result.code}`}`);
  console.log(masked(result.out.trim()));
  const file = join(cwd, GATE_FILE);
  console.log(
    `  ${GATE_FILE}: ${existsSync(file) ? JSON.stringify(readFileSync(file, 'utf8')) : 'absent'}`
  );
  rmSync(file, {force: true});
  const made = api.requests.slice(from).map(r => `${r.method} ${r.path}`);
  console.log(`  requests: ${made.join(', ') || 'none'}`);
  // Each harness's hooks name it in the User-Agent, so another's hooks run here would show.
  const agents = new Set(api.requests.slice(from).map(r => r.agent));
  console.log(`  sent as: ${[...agents].join(', ') || 'nothing'}`);
};

const gateRun = async () => {
  await gooseSession('Goose, no other holder', PROMPT);
  const resource = api.requests.find(r => r.path === '/leases/claim')?.json?.resource;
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
  await gooseSession('Goose, another holder has the lease', GATE_PROMPT);
  if (resource) console.log(`  holder after: ${api.holderOf(resource) || 'none'}`);
  await api.close();
  showDumps();
};

if (SKILLS)
  await skillsRun({
    label: 'Goose',
    skill: name => `program-clerk:${name}`,
    ask: prompt =>
      session(['run', '--with-builtin', 'developer', '-t', prompt], {
        cwd,
        command: GOOSE,
        env: ENV
      }),
    api,
    store: kept.store,
    key: KEY,
    masked,
    cwd
  });
else await gateRun();
if (SKILLS) await api.close();

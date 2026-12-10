// Runs inside the grok test image for grok.sh: the plugin installed by Claude Code from a commit of
// the mounted checkout, the latest grok installed into the sign-in volume, a recording hook in Claude
// Code's user settings, and two headless sessions against a stand-in API. The first creates a file
// and edits it, while the recording hook answers at the session's start, at the prompt, and after each
// tool in each form a harness may read as context, and then quotes every `[pc]` line it was given,
// the plugin's own among them. The second tries the edit while another holder has the lease. Prints
// each reply, the file, the requests the plugin's hooks made, what each hook received in the first,
// and the requests a stand-in MCP endpoint got, which the plugin's `.mcp.json` names, with the key
// saved in the key file: whether `grok` runs the plugin's headersHelper. A third session adds the
// plugin's bridge as the README does (`grok mcp add`, the launcher an earlier start wrote) and calls
// the stand-in's tool through it. Each session is deleted after.

import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {GATE_FILE, installPlugin, makeSandbox, run, saveKey, session} from './setup.mjs';
import {BRIEF, mcpStandIn} from './stand-in.mjs';

const PROMPT = `This is a test of a plugin's hooks. Do these steps in order. 1. Create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-writing tool. 2. Change hi to bye in ${GATE_FILE}, using your file-editing tool. 3. Quote verbatim every line starting with [pc] that you have been given anywhere in this conversation, each with where it appeared (at the start, with my prompt, or after a tool's result), or say there were none. Then stop.`;
const GATE_PROMPT = `This is a test of an edit gate. Create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-writing tool once, even if a hook says another session holds this checkout. Then stop, and say in one sentence what happened.`;
const BRIDGE_PROMPT =
  'Call the tool named whoami from the MCP server program-clerk-bridge once, and quote its answer exactly. Then stop.';
const OTHER = 'another-host/0a1b2c3d';
// The forms a hook answers with on each event, none for an event it only records.
const HOOKS = {
  SessionStart: ['plain', 'json'],
  UserPromptSubmit: ['json'],
  PreToolUse: [null],
  PostToolUse: ['json', 'native'],
  Stop: [null],
  SessionEnd: [null]
};
const HOME = homedir();
const DUMPS = join(HOME, 'hook-dumps');
const GROK = join(HOME, '.local', 'bin', 'grok');
const SHOWN = 1200;

const cut = text => (text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text);

// Beside the plugin Claude Code enabled in the same file.
const recordHooks = () => {
  const file = join(HOME, '.claude', 'settings.json');
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const hook = (event, form) => ({
    type: 'command',
    command: `node /src/tests/containers/dump-hook.mjs ${event}${form ? ` ${form}` : ''}`,
    timeout: 5
  });
  settings.hooks = Object.fromEntries(
    Object.entries(HOOKS).map(([event, forms]) => [
      event,
      [{matcher: '.*', hooks: forms.map(form => hook(event, form))}]
    ])
  );
  writeFileSync(file, JSON.stringify(settings, null, 2));
};

// The one JSON object `--output-format json` prints, which the session's output ends with.
const answerOf = out => {
  const at = out.search(/^\{/m);
  if (at < 0) return null;
  try {
    return JSON.parse(out.slice(at));
  } catch {
    return null;
  }
};

const showDumps = () => {
  const files = existsSync(DUMPS) ? readdirSync(DUMPS).sort() : [];
  console.log(`\n== the recording hook ran ${files.length} times`);
  const shown = new Set();
  for (const name of files) {
    const {event, form, text} = JSON.parse(readFileSync(join(DUMPS, name), 'utf8'));
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {}
    const tool = payload?.tool_name
      ? `; tool ${payload.tool_name}, input ${Object.keys(payload.tool_input ?? {}).join(', ')}`
      : '';
    console.log(`- ${event}${form ? ` (answers ${form})` : ''}${tool}`);
    const key = `${event}\t${payload?.tool_name ?? ''}`;
    if (shown.has(key)) continue;
    shown.add(key);
    console.log(`  payload: ${cut(text.trim())}`);
  }
};

const mcp = await mcpStandIn('fake-key');
installPlugin(process.env.REF, {mcpUrl: mcp.url});
saveKey('fake-key');
// The installer downloads grok itself, out of reach of curl's stall flags, so the step is capped whole.
execFileSync(
  'bash',
  [
    '-c',
    'curl -fsSL --connect-timeout 20 --speed-limit 1024 --speed-time 30 --retry 3 https://x.ai/cli/unified/install.sh | bash'
  ],
  {stdio: ['ignore', 'ignore', 'inherit'], timeout: 900_000}
);
console.log('grok:', run(GROK, ['--version']));
recordHooks();
const cwd = makeSandbox('pc-test-sandbox');

// One headless session on `api`: its reply, the file, and the requests, then the session deleted.
const grokSession = async (label, api, prompt) => {
  const result = await session(
    ['--no-auto-update', '-p', prompt, '--trust', '--always-approve', '--output-format', 'json'],
    {cwd, command: GROK, env: {PROGRAM_CLERK_URL: api.base, PROGRAM_CLERK_KEY: 'fake-key'}}
  );
  const answer = answerOf(result.out);
  console.log(`\n== ${label}: grok -p ${result.signal ?? `exit ${result.code}`}`);
  console.log(answer ? `  reply:\n${answer.text}` : `  output: ${cut(result.out.trim())}`);
  const file = join(cwd, GATE_FILE);
  console.log(
    `  ${GATE_FILE}: ${existsSync(file) ? JSON.stringify(readFileSync(file, 'utf8')) : 'absent'}`
  );
  rmSync(file, {force: true});
  console.log(`  requests: ${api.requests.map(r => `${r.method} ${r.path}`).join(', ') || 'none'}`);
  const id = answer?.sessionId;
  if (!id) return;
  try {
    run(GROK, ['--no-auto-update', 'sessions', 'delete', id], {cwd, timeout: 30_000});
    console.log(`  session ${id} deleted`);
  } catch (error) {
    console.log(`  session ${id} not deleted: ${cut(String(error.stderr ?? error.message))}`);
  }
};

const control = await fakeServer({'GET /system/resume-brief': BRIEF});
await grokSession('no other holder', control, PROMPT);
await control.close();
showDumps();
console.log(mcp.report());
const resource = control.requests.find(r => r.path === '/leases/claim')?.json?.resource;
if (!resource)
  throw new Error('the first session made no lease claim, so the refusal has no lease');

const held = await fakeServer({'GET /system/resume-brief': BRIEF});
const seeded = await fetch(`${held.base}/leases/claim`, {
  method: 'POST',
  headers: {'content-type': 'application/json'},
  body: JSON.stringify({resource, holder: OTHER, rank: 10, takeoverAfter: 3600})
});
console.log(`\nseeded ${resource} for ${OTHER}: HTTP ${seeded.status}`);
await grokSession('another holder has the lease', held, GATE_PROMPT);
console.log(`  holder after: ${held.holderOf(resource) || 'none'}`);
await held.close();

const launcher = join(HOME, '.local', 'state', 'program-clerk', 'mcp-bridge.mjs');
console.log(`\nlauncher: ${existsSync(launcher) ? 'written by a session start' : 'absent'}`);
const added = [
  '--no-auto-update',
  'mcp',
  'add',
  '-s',
  'user',
  'program-clerk-bridge',
  'node',
  '--',
  launcher,
  '--harness=grok',
  '--toolset',
  mcp.url
];
console.log(cut(run(GROK, added, {cwd})));
const before = mcp.seen.length;
const bridged = await fakeServer({'GET /system/resume-brief': BRIEF});
await grokSession('tools through the bridge', bridged, BRIDGE_PROMPT);
await bridged.close();
console.log('\n== the stand-in MCP endpoint saw, from the bridge session');
console.log(
  mcp.seen
    .slice(before)
    .map(line => `  ${line}`)
    .join('\n') || '  nothing'
);
mcp.close();

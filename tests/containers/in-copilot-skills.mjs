// Inside copilot.sh's container: a skill whole, in a signed-in Copilot CLI, typed in its terminal
// interface at its default approvals, on a stand-in API that keeps what it writes. The plugin is
// installed as a person does, and the working tree's package laid over it. Every question Copilot puts
// is counted and answered Yes. STAGE=reflect reads three made-up sessions, in the form Copilot writes,
// STAGE=sweep settles a small queue, and STAGE=wrap picks the project up, works, wraps, and picks it up
// again.

import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {sessions} from '../../plugins/program-clerk/scripts/lib/sessions/copilot.mjs';
import {fakeServer} from '../helpers.mjs';
import {cut, makeSandbox, pluginTree, run, saveKey} from './setup.mjs';
import {skillsRun} from './skills-run.mjs';
import {FILLER, PROJECT, TALKS, kept, routes, showFiled} from './skills-stand-in.mjs';
import {mcpStandIn} from './stand-in.mjs';
import {terminal} from './terminal.mjs';

const {STAGE} = process.env;
const PROMPTS = {reflect: '/program-clerk:pc reflect', sweep: '/program-clerk:sweep'};
const PROMPT = process.env.PROMPT || PROMPTS[STAGE];
const DAY = 864e5;
const CAP_MS = 1500_000;
const QUIET_MS = 20_000;

const HOME = homedir();
const COPILOT = join(HOME, '.local', 'bin', 'copilot');
const COPILOT_HOME = join(HOME, 'copilot-home');
const SIGNED_IN = join(HOME, '.copilot', 'config.json');
const INSTALLED = join(COPILOT_HOME, 'installed-plugins', 'program-clerk', 'program-clerk');
const SESSIONS = join(COPILOT_HOME, 'session-state');

run('npm', ['install', '-g', '--prefix', join(HOME, '.local'), '@github/copilot'], {
  timeout: 600_000
});
mkdirSync(COPILOT_HOME, {recursive: true, mode: 0o700});
copyFileSync(SIGNED_IN, join(COPILOT_HOME, 'config.json'));
const api = await fakeServer(routes);
const mcp = await mcpStandIn('fake-key');
const env = {COPILOT_HOME, PROGRAM_CLERK_URL: api.base, TERM: 'xterm-256color'};
const copilot = args => run(COPILOT, args, {env: {...process.env, ...env}});
console.log('copilot:', copilot(['--version']).split(/\r?\n/)[0]);
copilot(['plugin', 'marketplace', 'add', 'apodictum/program-clerk']);
console.log(copilot(['plugin', 'install', 'program-clerk@program-clerk']).split(/\r?\n/)[0]);
const pkg = join(pluginTree(process.env.REF), 'agent-plugins', 'program-clerk');
rmSync(INSTALLED, {recursive: true});
cpSync(pkg, INSTALLED, {recursive: true});
const mcpFile = join(INSTALLED, 'mcp.json');
writeFileSync(
  mcpFile,
  readFileSync(mcpFile, 'utf8').replace(/https:\/\/api\.programclerk\.dev[^"]*/, mcp.url)
);
saveKey('fake-key');
const cwd = makeSandbox(PROJECT);
const configFile = join(COPILOT_HOME, 'config.json');
const config = JSON.parse(readFileSync(configFile, 'utf8').replace(/^\s*\/\/.*$/gm, ''));
writeFileSync(configFile, JSON.stringify({...config, trustedFolders: [cwd]}));

for (const [i, [ago, turns]] of STAGE === 'sweep' ? [] : TALKS.entries()) {
  const id = `3fd71e17-0000-4000-8000-00000000000${i + 1}`;
  const began = Date.now() - ago * DAY;
  const row = (n, type, data) => ({
    type,
    data,
    id: `${id.slice(0, -4)}${String(n).padStart(4, '0')}`,
    timestamp: new Date(began + n * 5000).toISOString(),
    parentId: null
  });
  const rows = [
    row(0, 'session.start', {sessionId: id, version: 1, context: {cwd}}),
    ...[...FILLER, ...turns].flatMap(([agent, person], n) => [
      row(2 * n + 1, 'assistant.message', {content: agent}),
      row(2 * n + 2, 'user.message', {
        content: person,
        clientTurnId: `turn-${n}`,
        delivery: 'idle'
      })
    ])
  ];
  const folder = join(SESSIONS, id);
  mkdirSync(folder, {recursive: true});
  writeFileSync(
    join(folder, 'workspace.yaml'),
    `id: ${id}\ncwd: ${cwd}\nclient_name: github/cli\ncreated_at: ${rows[0].timestamp}\n`
  );
  const file = join(folder, 'events.jsonl');
  writeFileSync(file, rows.map(entry => JSON.stringify(entry)).join('\n') + '\n');
  utimesSync(file, new Date(began + 3600_000), new Date(began + 3600_000));
}

// ── a session, its questions answered ───────────────────────────────────

const past = new Set();

const logNow = () => {
  const logs = (existsSync(SESSIONS) ? readdirSync(SESSIONS) : [])
    .filter(id => !id.startsWith('3fd71e17-0000') && !past.has(id))
    .map(id => ({id, file: join(SESSIONS, id, 'events.jsonl')}))
    .filter(({file}) => existsSync(file))
    .map(log => ({...log, changed: statSync(log.file).mtimeMs}))
    .toSorted((a, b) => b.changed - a.changed);
  if (logs.length === 0) return {rows: [], id: '', changed: Date.now()};
  const rows = readFileSync(logs[0].file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap(line => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  return {...logs[0], rows};
};

const tui = terminal();
const QUESTION = /❯ 1\. Yes/;
const kindOf = screen => {
  if (/Program Clerk's scripts run/.test(screen)) return "the plugin's one question";
  if (/Allow path access/.test(screen)) return 'a path';
  if (/file operations/.test(screen)) return 'a file written';
  return /MCP|from "program-clerk"/.test(screen) ? 'a tool of the account' : 'something else';
};
const isMains = row => !row.agentId;
const STEP = /^(?:assistant\.turn_(?:start|end)|user\.message)$/;

/** Types `prompt` in a new session, answers each question Yes, and waits for the turn's end. */
const ask = async prompt => {
  tui.start([COPILOT, '--model', process.env.MODEL || 'auto'], {cwd, env});
  await sleep(10_000);
  await tui.enter(prompt);
  const started = Date.now();
  const asked = [];
  let done = false;
  while (!done && Date.now() - started < CAP_MS) {
    await sleep(1000);
    const screen = tui.screen();
    if (QUESTION.test(screen)) {
      asked.push(kindOf(screen));
      console.log(`  question ${asked.length}, ${asked.at(-1)}:`);
      console.log(screen.split(/\r?\n/).slice(-18).join('\n').replace(/^/gm, '    '));
      tui.press('Enter');
      await sleep(2000);
      continue;
    }
    const {rows, changed} = logNow();
    const last = rows.filter(isMains).findLast(row => STEP.test(row.type));
    done = last?.type === 'assistant.turn_end' && Date.now() - changed > QUIET_MS;
  }
  const {rows, id} = logNow();
  tui.stop();
  past.add(id);
  const said = rows
    .filter(isMains)
    .findLast(row => row.type === 'assistant.message' && row.data.content);
  console.log(`\n== ${asked.length} questions: ${asked.join(', ') || 'none'}`);
  report({rows, id, started});
  return {
    code: done ? 0 : 1,
    signal: done ? null : 'cut at the cap',
    out: said?.data.content ?? ''
  };
};

const report = ({rows, id, started}) => {
  console.log('== what each of its agents did');
  for (const start of rows.filter(row => row.type === 'subagent.started')) {
    const own = rows.filter(row => row.agentId === start.agentId);
    const calls = own.filter(row => row.type === 'session.usage_record').map(row => row.data.usage);
    const ran = [...new Set(calls.map(used => `${used.model} at ${used.reasoningEffort}`))];
    console.log(
      `  ${start.data.agentName}, ${start.data.model}, by ${start.data.modelSelectionSource}, on ${ran.join(', ')}`
    );
    for (const {data} of own.filter(row => row.type === 'tool.execution_start'))
      console.log(`    ${data.toolName} ${cut(JSON.stringify(data.arguments ?? ''), 260)}`);
  }
  const shell = {COPILOT_HOME, COPILOT_AGENT_SESSION_ID: id};
  console.log('== what it used, as the plugin reads it');
  console.log(`  the session's model: ${JSON.stringify(sessions.lastModelOf(shell))}`);
  for (const used of sessions.usageSince(new Date(started).toISOString(), shell) ?? [])
    console.log(`  ${JSON.stringify(used)}`);
  const {totalNanoAiu = null} =
    rows.findLast(row => row.type === 'session.usage_checkpoint')?.data ?? {};
  console.log(
    `  AI Credits: ${totalNanoAiu === null ? 'unread' : (totalNanoAiu / 1e9).toFixed(2)}`
  );
};

let failed = false;
if (kept)
  await skillsRun({
    label: 'Copilot',
    skill: name => `program-clerk:${name}`,
    ask,
    api,
    store: kept.store,
    masked: text => text,
    cwd
  });
else {
  console.log(`\n== ${PROMPT}`);
  const {signal, out} = await ask(PROMPT);
  failed = signal !== null;
  console.log(`\n== its answer${failed ? `, NOT OK: ${signal}` : ''}\n${out}`);
  showFiled();
}
mcp.close();
await api.close();
process.exit(failed ? 1 : 0);

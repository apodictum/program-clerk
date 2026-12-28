// Inside agy.sh's container, SIGNED=1: a skill whole in a signed-in Antigravity, typed in its terminal
// interface in the mode a personal account starts in, on a stand-in API that keeps what it writes.
// STAGE=reflect reads three made-up sessions, in the form Antigravity writes, STAGE=sweep settles a small
// queue, and STAGE=wrap picks the project up, works, wraps, and picks it up again. A question of the
// plugin's, about its scripts, or about the account's tools gets a Yes, and any other a No.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {sessions} from '../../plugins/program-clerk/scripts/lib/sessions/antigravity.mjs';
import {fakeServer} from '../fake-server.mjs';
import {cut, makeSandbox, pluginTree, refuseRenewal, run, saveKey} from './setup.mjs';
import {skillsRun} from './skills-run.mjs';
import {FILLER, PROJECT, TALKS, kept, routes, showFiled} from './skills-stand-in.mjs';
import {mcpStandIn} from './stand-in.mjs';
import {terminal} from './terminal.mjs';

const {STAGE} = process.env;
const PROMPTS = {reflect: '/program-clerk:pc reflect', sweep: '/program-clerk:sweep'};
const PROMPT = process.env.PROMPT || PROMPTS[STAGE];
const DAY = 864e5;
const CAP_MS = 1200_000;
const QUIET_MS = 30_000;

const CLI = join(homedir(), '.gemini', 'antigravity-cli');
const BRAIN = join(CLI, 'brain');
const MADE_UP = '154d393b-0000-4000-8000-00000000000';
const logOf = id => join(BRAIN, id, '.system_generated', 'logs', 'transcript_full.jsonl');
const linesOf = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
// The terminal and a lease name the account.
const masked = text => text.replace(/[^\s<>"'@]+@[^\s<>"'@]+/g, '[account]');

refuseRenewal();
const api = await fakeServer(routes);
const mcp = await mcpStandIn('fake-key');
const tree = join(pluginTree(process.env.REF), 'plugins', 'program-clerk');
writeFileSync(
  join(tree, 'mcp_config.json'),
  JSON.stringify({
    mcpServers: {
      'program-clerk': {serverUrl: mcp.url, headers: {Authorization: 'Bearer fake-key'}}
    }
  })
);
console.log('agy:', run('agy', ['--version']));
console.log(run('agy', ['plugin', 'install', tree]));
saveKey('fake-key');
const cwd = makeSandbox(PROJECT);

const history = [];
for (const [i, [ago, turns]] of STAGE === 'reflect' ? TALKS.entries() : []) {
  const id = `${MADE_UP}${i + 1}`;
  const began = Math.floor((Date.now() - ago * DAY) / 1000) * 1000;
  const at = n => new Date(began + n * 5000).toISOString().replace(/\.\d+Z$/, 'Z');
  const rows = [...FILLER, ...turns].flatMap(([agent, person], n) => {
    const [before, after] = [2 * n + 1, 2 * n + 2];
    const typed = {display: person, timestamp: began + after * 5000 + 96, workspace: cwd};
    history.push({...typed, conversationId: id});
    return [
      {
        step_index: before,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: at(before),
        content: agent
      },
      {
        step_index: after,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: at(after),
        content: `<USER_REQUEST>\n${person}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: ${at(after)}.\n</ADDITIONAL_METADATA>`
      }
    ];
  });
  mkdirSync(join(logOf(id), '..'), {recursive: true});
  writeFileSync(logOf(id), linesOf(rows));
  utimesSync(logOf(id), new Date(began + 3600_000), new Date(began + 3600_000));
}
if (history.length) writeFileSync(join(CLI, 'history.jsonl'), linesOf(history));

// ── a session, its questions answered ───────────────────────────────────

const past = new Set();
const ownLogs = () =>
  (existsSync(BRAIN) ? readdirSync(BRAIN) : [])
    .filter(id => !id.startsWith(MADE_UP) && !past.has(id) && existsSync(logOf(id)))
    .map(id => ({
      id,
      changed: statSync(logOf(id)).mtimeMs,
      rows: readFileSync(logOf(id), 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .flatMap(line => {
          try {
            return [JSON.parse(line)];
          } catch {
            return [];
          }
        })
    }));
const isPersons = ({rows}) => rows.some(row => row.source === 'USER_EXPLICIT');

const tui = terminal();
const QUESTION = /> 1\. /;
const IN_AGENT = /needs approval for/;
const OURS =
  /Let Program Clerk's scripts run|plugins\/program-clerk\/scripts\/|program-clerk_program-clerk\//;
const READY = /\? for shortcuts/;
const WORKING = /subagent\(s\)|task\(s\)/;
const SPENT = /quota (?:limit )?reached[^\n]*/i;

const open = async () => {
  tui.start(['agy', ...(process.env.MODEL ? ['--model', process.env.MODEL] : [])], {
    cwd,
    env: {PROGRAM_CLERK_URL: api.base, TERM: 'xterm-256color', LANG: 'C.UTF-8'}
  });
  for (let i = 0; i < 8; ++i) {
    await sleep(5000);
    const screen = tui.screen();
    if (READY.test(screen)) return;
    // Its settings are a file mounted for the run, which it can't replace.
    if (/Continue with defaults this session/.test(screen)) tui.press('Down');
    else if (!/Yes, I trust/.test(screen)) continue;
    await sleep(500);
    tui.press('Enter');
  }
  throw new Error(`Antigravity is not at its prompt:\n${masked(tui.screen())}`);
};

/** Types `prompt` in a new session, answers each question, and waits until all its agents are done. */
const ask = async prompt => {
  await open();
  await tui.enter(prompt);
  const started = Date.now();
  const asked = [];
  let done = false;
  let spent;
  while (!done && !spent && Date.now() - started < CAP_MS) {
    await sleep(1000);
    const screen = tui.screen();
    spent = SPENT.exec(screen)?.[0];
    const inAgent = IN_AGENT.test(screen);
    if (inAgent || QUESTION.test(screen)) {
      const ours = OURS.test(screen);
      asked.push(`${ours ? 'ours' : 'another, refused'}${inAgent ? ' in an agent' : ''}`);
      console.log(`  question ${asked.length}, ${asked.at(-1)}:`);
      console.log(masked(screen).split(/\r?\n/).slice(-18).join('\n').replace(/^/gm, '    '));
      if (ours) tui.press(inAgent ? 'C-k' : 'Enter');
      else tui.press('Escape');
      await sleep(2500);
      continue;
    }
    const logs = ownLogs();
    const last = logs.find(isPersons)?.rows.at(-1);
    const changed = Math.max(0, ...logs.map(log => log.changed));
    done =
      last?.type === 'PLANNER_RESPONSE' &&
      !last.tool_calls &&
      READY.test(screen) &&
      !WORKING.test(screen) &&
      Date.now() - changed > QUIET_MS;
  }
  const seen = tui.screen();
  tui.stop();
  const logs = ownLogs();
  console.log(`\n== ${asked.length} questions: ${asked.join(', ') || 'none'}`);
  report(logs, started);
  for (const {id} of logs) past.add(id);
  const said = logs.find(isPersons)?.rows.findLast(row => row.type === 'PLANNER_RESPONSE');
  return {
    code: done ? 0 : 1,
    signal: done ? null : (spent ?? 'cut at the cap'),
    out: masked(said?.content ?? seen)
  };
};

const report = (logs, started) => {
  console.log('== what each conversation did');
  for (const log of logs) {
    const calls = log.rows.filter(row => row.type === 'PLANNER_RESPONSE');
    const models = [...new Set(calls.map(row => row.model))].join(', ');
    console.log(
      `  ${isPersons(log) ? "the person's" : "an agent's"}: ${calls.length} answers, ${models}`
    );
    for (const {name, args} of calls.flatMap(row => row.tool_calls ?? []))
      console.log(`    ${name} ${cut(masked(JSON.stringify(args ?? '')), 300)}`);
  }
  const id = logs.find(isPersons)?.id;
  if (!id) return;
  const shell = {
    HOME: homedir(),
    ANTIGRAVITY_CONVERSATION_ID: id,
    ANTIGRAVITY_ROOT_CONVERSATION_ID: id
  };
  console.log('== what it used, as the plugin reads it');
  for (const used of sessions.usageSince(new Date(started).toISOString(), shell) ?? [])
    console.log(`  ${JSON.stringify(used)}`);
};

let failed = false;
try {
  if (kept)
    await skillsRun({
      label: 'Antigravity',
      skill: name => `program-clerk:${name}`,
      ask,
      api,
      store: kept.store,
      masked,
      cwd
    });
  else {
    console.log(`\n== ${PROMPT}`);
    const {signal, out} = await ask(PROMPT);
    failed = signal !== null;
    console.log(`\n== its answer${failed ? `, NOT OK: ${signal}` : ''}\n${out}`);
    showFiled();
  }
} finally {
  console.log(`\n${run('agy', ['plugin', 'uninstall', 'program-clerk'])}`);
  mcp.close();
  await api.close();
}
process.exit(failed ? 1 : 0);

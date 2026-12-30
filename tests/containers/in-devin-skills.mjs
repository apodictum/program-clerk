// Inside devin.sh's container: a skill whole, in a signed-in Devin CLI, typed in its terminal interface at
// its default permissions, on a stand-in API that keeps what it writes. Every question Devin puts is
// counted and answered Yes, or Allow, once. STAGE=reflect reads three made-up sessions, in the form Devin writes,
// and answers the list with `all`. STAGE=sweep settles a small queue, led by the session, and then has the
// agent that calls the account's tools call one. STAGE=wrap picks the project up, works, wraps, and picks it
// up again. The sessions are in a database of the container's own, so none stays on the sign-in's volume.

import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {sessions} from '../../plugins/program-clerk/scripts/lib/sessions/devin.mjs';
import {fakeServer} from '../fake-server.mjs';
import {cut, makeSandbox, pluginTree, run, saveKey} from './setup.mjs';
import {skillsRun} from './skills-run.mjs';
import {
  FILLER,
  PROJECT,
  TALKS,
  expected,
  kept,
  routes,
  sent,
  showFiled,
  summaries,
  unsettled
} from './skills-stand-in.mjs';
import {mcpStandIn} from './stand-in.mjs';
import {terminal} from './terminal.mjs';

const SWEEPS = process.env.STAGE === 'sweep';
const PROMPT =
  process.env.PROMPT || (SWEEPS ? '/program-clerk:sweep' : '/program-clerk:pc reflect');
const MODEL = process.env.MODEL || 'swe-2-flash-medium';
const DAY = 864e5;
const CAP_MS = 1500_000;
// An agent in the background can think for longer than the session's own last words take.
const QUIET_MS = SWEEPS ? 45_000 : 15_000;

const DEVIN = join(homedir(), '.local', 'bin', 'devin');
const SESSIONS_DIR = join(homedir(), 'devin-sessions');
const DB = join(SESSIONS_DIR, 'cli', 'sessions.db');

// The install ends with a sign-in, which fails with no terminal: the version afterward says it worked.
try {
  run('bash', ['-c', 'curl -fsSL https://cli.devin.ai/install.sh | bash'], {
    stdio: ['ignore', 'ignore', 'ignore'],
    timeout: 1_200_000
  });
} catch {}
mkdirSync(SESSIONS_DIR);
// One answer of a sweep's takes longer than Devin waits for a command that says nothing, or names no time.
const SLOW = 'POST /suggestions/resolve-batch';
const SLOW_MS = 35_000;
let isSlow = true;
const api = await fakeServer(
  SWEEPS
    ? {
        ...routes,
        [SLOW]: async request => {
          if (isSlow) {
            isSlow = false;
            await sleep(SLOW_MS);
          }
          return routes[SLOW](request);
        }
      }
    : routes
);
const mcp = await mcpStandIn('fake-key', {served: SWEEPS});
const env = {DEVIN_SESSIONS_DIR: SESSIONS_DIR, PROGRAM_CLERK_URL: api.base, TERM: 'xterm-256color'};
const devin = args => run(DEVIN, args, {env: {...process.env, ...env}});
console.log('devin:', devin(['--version']));
const plugin = join(pluginTree(process.env.REF), 'devin', 'program-clerk');
const manifest = join(plugin, '.devin-plugin', 'plugin.json');
writeFileSync(
  manifest,
  readFileSync(manifest, 'utf8').replace(/https:\/\/api\.programclerk\.dev[^"]*/, mcp.url)
);
const installed = devin(['plugins', 'install', '--local', '-y', plugin]);
console.log(installed.split(/\r?\n/).findLast(line => line.trim()));
saveKey('fake-key');
const cwd = makeSandbox(PROJECT);

const {DatabaseSync} = process.getBuiltinModule('node:sqlite');
const all = (sql, ...values) => {
  const db = new DatabaseSync(DB, {readOnly: true});
  try {
    return db.prepare(sql).all(...values);
  } finally {
    db.close();
  }
};

// ── a session, its questions answered ───────────────────────────────────

const tui = terminal();
// The mark before the choice that Enter takes: ❭ up to Devin 3000.18.2, and ┃ after.
const QUESTION = /[❭┃] (?:Allow\b|1 Yes)/;
const OURS = "the plugin's one question";
// An answered question stays on the screen above the next one.
const kindOf = screen => {
  if (/[❭┃] 1 Yes/.test(screen))
    return /Program Clerk's scripts run/.test(screen) ? OURS : 'a question';
  if (/mcp__|\bMCP\b/.test(screen)) return 'a tool of the account';
  if (/Exec\(/.test(screen))
    return /Exec\([^)]*\bnode\)/.test(screen) ? 'a script' : 'another command';
  return /Write\(|Editing|Creating/.test(screen) ? 'a file written' : 'something else';
};
const NODES = `SELECT node_id AS node, parent_node_id AS parent, created_at AS at,
    json_extract(chat_message, '$.role') AS role,
    json_extract(chat_message, '$.metadata.telemetry.source') AS source,
    json_extract(chat_message, '$.metadata.finish_reason') AS finish,
    json_extract(chat_message, '$.content') AS content
  FROM message_nodes WHERE session_id = ? ORDER BY node_id`;
const rowsOf = session => {
  const agents = new Set();
  return all(NODES, session).map(row => {
    const isAgents = row.source === 'subagent_task' || agents.has(row.parent);
    if (isAgents) agents.add(row.node);
    return {...row, isAgents};
  });
};
/** The last message of the session's own, and when it or an agent of its wrote last. */
const lastOf = session => {
  const rows = rowsOf(session);
  return {...rows.findLast(row => !row.isAgents), at: Math.max(...rows.map(({at}) => at))};
};
const newest = () =>
  all("SELECT id FROM sessions WHERE id NOT LIKE 'made-up-%' ORDER BY created_at DESC LIMIT 1")[0]
    ?.id;

/** Waits for the turn's end, and answers what Devin asks meanwhile. */
const turn = async (text, asked) => {
  const started = Date.now();
  await tui.enter(text);
  await sleep(5000);
  while (Date.now() - started < CAP_MS) {
    await sleep(1000);
    const screen = tui.screen();
    if (QUESTION.test(screen)) {
      asked.push(kindOf(screen.split(/\r?\n/).slice(-14).join('\n')));
      console.log(`  question ${asked.length}, ${asked.at(-1)}:`);
      console.log(screen.split(/\r?\n/).slice(-9).join('\n').replace(/^/gm, '    '));
      if (asked.at(-1) === OURS && process.env.ANSWER === 'No') tui.press('Down');
      tui.press('Enter');
      await sleep(2000);
      continue;
    }
    const last = newest() && lastOf(newest());
    const ended = last?.role === 'assistant' && last.finish === 'stop' && last.content;
    if (ended && Date.now() - last.at * 1000 > QUIET_MS) return last.content;
  }
  return null;
};

// The stand-in answers every tool with the same words.
const TOOL_PROMPT =
  "Call run_subagent once, with the profile program-clerk:sweep-tools and is_background false. Its task: call the tool suggestions_summary of the program-clerk MCP server, with no arguments, and reply with its answer word for word. Then give me that agent's reply word for word, and do nothing else.";
// What Devin puts in an output that it cut, or stopped waiting for.
const CUT = /truncated|overflow/i;
const LEFT = /Command running in background/;

const CALLS = `SELECT json_extract(chat_message, '$.tool_calls') AS calls,
    json_extract(chat_message, '$.metadata.generation_model') AS model
  FROM message_nodes WHERE session_id = ? AND json_extract(chat_message, '$.role') = 'assistant'
  GROUP BY json_extract(chat_message, '$.message_id') ORDER BY min(node_id)`;

const report = started => {
  const id = newest();
  console.log('== what it and its agents did');
  for (const {calls, model} of all(CALLS, id))
    for (const call of JSON.parse(calls ?? '[]'))
      console.log(`  ${model}: ${call.name} ${cut(JSON.stringify(call.arguments), 260)}`);
  console.log('== what it used, as the plugin reads it');
  const shell = {CHISEL_SESSION_DB: DB, DEVIN_SESSION_ID: id};
  for (const used of sessions.usageSince(new Date(started).toISOString(), shell) ?? [])
    console.log(`  ${JSON.stringify(used)}`);
};

/** Types each prompt in one new session. */
const ask = async (...prompts) => {
  tui.start([DEVIN, `--model=${MODEL}`, '--respect-workspace-trust=false'], {cwd, env});
  await sleep(12_000);
  const started = Date.now();
  const asked = [];
  let out = '';
  for (const prompt of prompts) {
    out = await turn(prompt, asked);
    console.log(`\n== after ${JSON.stringify(cut(prompt, 60))}:\n${out ?? tui.screen()}`);
    if (out === null) break;
  }
  await tui.enter('/exit');
  await sleep(4000);
  tui.stop();
  console.log(`\n== ${asked.length} questions: ${asked.join(', ') || 'none'}`);
  report(started);
  return {
    code: out === null ? 1 : 0,
    signal: out === null ? 'cut at the cap' : null,
    out: out ?? '',
    asked
  };
};

// ── the sessions it reads ───────────────────────────────────────────────

/** Devin makes its tables at its first session; each made-up one is a copy of that one's row. */
const makeUp = () => {
  devin([`--model=${MODEL}`, '--respect-workspace-trust=false', '-p', 'Answer with the word hi.']);
  const db = new DatabaseSync(DB);
  const first = db.prepare('SELECT * FROM sessions').get();
  const insert = (table, row) =>
    db
      .prepare(
        `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?')})`
      )
      .run(...Object.values(row));
  for (const [i, [ago, turns]] of TALKS.entries()) {
    const id = `made-up-${'abc'[i]}`;
    const began = Math.floor((Date.now() - ago * DAY) / 1000);
    insert('sessions', {
      ...{...first, id, working_directory: cwd, title: id, main_chain_id: null},
      ...{created_at: began, last_activity_at: began + 3600}
    });
    [...FILLER, ...turns].flat().forEach((content, n) => {
      const person = n % 2 === 1;
      const metadata = {
        created_at: new Date((began + n * 5) * 1000).toISOString(),
        telemetry: {source: person ? 'user' : 'assistant', operation: 'unknown'},
        ...(person ? {extensions: {'chisel/client-message-id': `${id}-${n}`}} : {})
      };
      const message = {
        ...{message_id: `${id}-${n}`, role: person ? 'user' : 'assistant', content},
        metadata
      };
      insert('message_nodes', {
        ...{session_id: id, node_id: n, parent_node_id: n ? n - 1 : null},
        ...{chat_message: JSON.stringify(message), created_at: began + n * 5}
      });
    });
  }
  db.close();
};

let failed = false;
if (kept)
  await skillsRun({
    label: 'Devin',
    skill: name => `program-clerk:${name}`,
    ask,
    api,
    store: kept.store,
    masked: text => text,
    cwd
  });
else if (SWEEPS) {
  const {signal, asked} = await ask(PROMPT);
  showFiled();
  const wrong = [];
  const check = (ok, what) => ok || wrong.push(what);
  check(signal === null, `the sweep ended: ${signal}`);
  const ours = asked.filter(kind => kind === OURS).length;
  check(ours === 1, `the plugin's question came ${ours} times`);
  // A PROMPT of one pass leaves the others' work.
  const unread = [...expected.keys()].filter(path => !summaries.has(path));
  check(unread.length === 0 || process.env.PROMPT, `no summary for ${unread.join(', ')}`);
  const given = rowsOf(newest()).filter(({role, isAgents}) => role === 'tool' && isAgents);
  const pages = given.filter(({content}) => /--- page \d+ of \d+/.test(content));
  const cuts = pages.filter(({content}) => CUT.test(content));
  check(pages.length > 0 && cuts.length === 0, `${cuts.length} of ${pages.length} pages came cut`);
  const left = given.filter(({content}) => LEFT.test(content));
  check(!isSlow && left.length === 0, `${left.length} commands of its agents' lost their output`);
  if (unsettled().length) console.log(`\n== left pending: ${unsettled().join(', ')}`);
  if (!process.env.PROMPT) {
    const tool = await ask(TOOL_PROMPT);
    check(tool.out.includes('the call came with the key'), "no answer from the account's tool");
    console.log(
      `\n== the tools the bridge asked for: ${new Set(mcp.seen.map(line => line.split(' ')[1])).size} address(es)`
    );
    check(
      mcp.seen.length > 0 && mcp.seen.every(line => /[=,]split\b/.test(line)),
      "the bridge left out the sweep's tools"
    );
  }
  for (const what of wrong) console.log(`\nNOT OK: ${what}`);
  failed = wrong.length > 0;
} else {
  makeUp();
  const {signal, asked} = await ask(PROMPT, ...(process.env.PROMPT ? [] : ['all']));
  showFiled();
  // The pick counts only when the reader sees that a person typed it.
  const filed = sent.some(({path}) => path);
  if (!filed) console.log('\nNOT OK: nothing was filed');
  const ours = asked.filter(kind => kind === OURS).length;
  if (ours !== 1) console.log(`\nNOT OK: the plugin's question came ${ours} times`);
  failed = signal !== null || ours !== 1 || !(filed || process.env.PROMPT);
}
devin(['plugins', 'remove', plugin]);
mcp.close();
await api.close();
process.exit(failed ? 1 : 0);

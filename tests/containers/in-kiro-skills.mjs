// Inside kiro.sh's container: a skill whole, in a signed-in Kiro CLI, typed in its terminal interface at
// its default permissions, on a stand-in API that keeps what it writes. Every question Kiro puts is
// counted and answered with its first choice, which allows that call alone. STAGE=reflect first checks
// what the plugin reads of a session typed there, one message while Kiro works, and of a headless run,
// and then runs `/pc reflect` over three made-up sessions, in the form Kiro keeps. STAGE=wrap picks the
// project up, works, wraps, and picks it up again. STAGE=sweep settles a small queue, led by an agent.

import {mkdirSync, utimesSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {sessions} from '../../plugins/program-clerk/scripts/lib/sessions/kiro.mjs';
import {
  KIRO,
  MODEL,
  OURS,
  ROOT,
  askedIn,
  kiroSessions,
  kiroStage,
  nestedIn,
  newest
} from './kiro-stage.mjs';
import {cut, session} from './setup.mjs';
import {skillsRun} from './skills-run.mjs';
import {
  FILLER,
  PROJECT,
  TALKS,
  expected,
  kept,
  pickOwn,
  routes,
  sent,
  showFiled,
  summaries,
  unsettled
} from './skills-stand-in.mjs';

const SWEEPS = process.env.STAGE === 'sweep';
const PROMPT = process.env.PROMPT || (SWEEPS ? '/sweep' : '/pc reflect');
const DAY = 864e5;
// The stand-in answers every tool of the account's with the same words.
const TOOL_PROMPT =
  'Start one agent with invoke_sub_agent, name "general-task-execution", and this task: call the tool suggestions_summary of the program-clerk power\'s program-clerk MCP server once, with no arguments, and reply with its answer word for word. Then end your turn, and give me its reply word for word when it comes.';

const {cwd, api, env, mcp, tui, check, open, turn, finish} = await kiroStage(PROJECT, routes);

/** The person's session, its agents, and theirs, in the order they began, each `{who, rows}`. */
const workersOf = own =>
  [
    own,
    ...kiroSessions()
      .filter(({parentSessionId}) => parentSessionId === own.id)
      .toReversed()
  ]
    .flatMap(found => [
      {who: found === own ? "the person's" : 'an agent', rows: found.rows},
      ...nestedIn(found).map(rows => ({who: "an agent's agent", rows}))
    ])
    .toSorted((a, b) => (a.rows[0]?.timestamp < b.rows[0]?.timestamp ? -1 : 1));

const report = () => {
  console.log('== what each session did');
  const own = newest();
  for (const {who, rows} of workersOf(own)) {
    console.log(`  ${who}, on ${own.modelId}:`);
    for (const {payload} of rows)
      if (payload.type === 'agent_note')
        for (const [line] of String(payload.content).matchAll(
          /\[pc\] (?:That is|The person|For that)[^\n]*/g
        ))
          console.log(`    told: ${cut(line, 200)}`);
    const results = new Map(
      rows
        .filter(({payload}) => payload.type === 'tool_result')
        .map(({payload}) => [payload.toolCallId, payload])
    );
    for (const {timestamp, payload} of rows.filter(({payload}) => payload.type === 'tool_call')) {
      const result = results.get(payload.toolCallId);
      const text = String(result?.content ?? 'no result');
      const wrong = result?.success === false || /Exit Code: [^0]/.test(text);
      console.log(
        `    ${timestamp.slice(11, 19)} ${payload.toolName} ${cut(JSON.stringify(payload.args), 300)}${wrong ? ` FAILED: ${cut(text, 400)}` : ''}`
      );
    }
    for (const asked of askedIn(rows)) console.log(`    asked: ${cut(asked, 200)}`);
    const split = rows.findLast(({payload}) => payload.key === 'creditSplit')?.payload.value;
    if (split) console.log(`    credits: ${JSON.stringify(split)}`);
  }
};

/** Types each prompt in one new session, each once the turn before it ended. */
const ask = async (...prompts) => {
  await open();
  const asked = [];
  let out = '';
  for (const prompt of prompts) {
    const text = typeof prompt === 'function' ? prompt() : prompt;
    out = await turn(text, asked);
    if (OURS.test(out ?? '')) {
      console.log(`\n== the plugin asks, after ${asked.length} of Kiro's questions:\n${out}`);
      asked.push("the plugin's own");
      out = await turn('yes', asked);
    }
    console.log(`\n== after ${JSON.stringify(cut(text, 60))}:\n${out ?? tui.screen()}`);
    if (out === null) break;
  }
  await tui.enter('/usage');
  await sleep(6000);
  const bill = tui.screen().match(/This session: .*|Credits \(.*/g) ?? [];
  console.log(`\n== ${bill.join('; ') || 'no bill'}`);
  tui.stop();
  const kinds = Map.groupBy(asked, kind => kind);
  console.log(
    `\n== ${asked.length} questions: ${[...kinds].map(([kind, all]) => `${all.length} of ${kind}`).join(', ') || 'none'}`
  );
  report();
  return {
    code: out === null ? 1 : 0,
    signal: out === null ? 'cut at the cap' : null,
    out: out ?? ''
  };
};

// ── what the plugin reads of Kiro's own sessions ────────────────────────

const wordsIn = () =>
  sessions
    .sessionsFor([cwd], process.env)
    .flatMap(found => sessions.read(found, [cwd], process.env) ?? [])
    .flatMap(({said}) => (said === undefined ? [] : [said]))
    .toSorted();

const readsTyped = async () => {
  const typed = [
    'in C:\\new\\table, reply with the word ok',
    'typed while it works: reply with the word yes',
    'Write a story of 900 words about a kettle in your answer, with no tool.'
  ];
  await open();
  await turn(typed[0], []);
  await tui.enter(typed[2]);
  await sleep(4000);
  await turn(typed[1], []);
  tui.stop();
  await session(
    [
      'chat',
      '--v3',
      '--no-interactive',
      '--trust-workspace',
      '--model',
      MODEL,
      'Reply with the word no.'
    ],
    {cwd, env, command: KIRO, cap: 90_000}
  );
  const words = wordsIn();
  check(
    words.join('|') === typed.toSorted().join('|'),
    'it reads what was typed, and no more',
    words.join('|')
  );
  check(kiroSessions().length === 2, 'of the two sessions there', String(kiroSessions().length));
};

/** The made-up sessions, as Kiro keeps them. */
const makeTalks = () => {
  mkdirSync(join(ROOT, 'cli'), {recursive: true});
  for (const [i, [ago, turns]] of TALKS.entries()) {
    const began = Date.now() - ago * DAY;
    const id = `sess_00000000-0000-4000-8000-00000000000${i}`;
    const folder = join(ROOT, 'made-up', id);
    mkdirSync(folder, {recursive: true});
    const texts = [...FILLER, ...turns].flat();
    const rows = texts.map((content, n) => ({
      id: `made-up-${n}`,
      timestamp: new Date(began + n * 5000).toISOString(),
      payload: {type: n % 2 ? 'user' : 'assistant', content}
    }));
    const file = join(folder, 'messages.jsonl');
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    utimesSync(file, new Date(began + 3600_000), new Date(began + 3600_000));
    writeFileSync(join(folder, 'session.json'), JSON.stringify({id, workspacePaths: [cwd]}));
    const entries = texts.filter((_, n) => n % 2).map(text => text.replaceAll('\n', '\\n'));
    writeFileSync(join(ROOT, 'cli', `${id}.history`), entries.join('\n'));
  }
};

if (kept)
  await skillsRun({
    label: 'Kiro',
    skill: name => `program-clerk:${name}`,
    ...{ask, api, store: kept.store, masked: text => text, cwd}
  });
else if (SWEEPS) {
  const {signal} = await ask(PROMPT);
  showFiled();
  check(signal === null, 'the sweep ended', signal ?? '');
  // A PROMPT of one pass leaves the others' work.
  const unread = [...expected.keys()].filter(path => !summaries.has(path));
  check(unread.length === 0 || Boolean(process.env.PROMPT), 'a summary for each', unread.join());
  if (unsettled().length) console.log(`\n== left pending: ${unsettled().join(', ')}`);
  if (!process.env.PROMPT) {
    const {out} = await ask(TOOL_PROMPT);
    check(out.includes('the call came with the key'), "an agent calls the account's tool", out);
    check(
      mcp.seen.length > 0 && mcp.seen.every(line => /[=,]split\b/.test(line)),
      "and the bridge asked for the sweep's"
    );
  }
} else {
  console.log('\n== a session typed in Kiro, and a headless run');
  await readsTyped();
  makeTalks();
  console.log(`\n== ${PROMPT}`);
  const {signal} = await ask(
    PROMPT,
    'Wait, does any of these come from the email I pasted?',
    pickOwn
  );
  check(signal === null, 'it ran to its end', signal ?? '');
  const own = newest().id;
  const called = kiroSessions()
    .filter(({parentSessionId}) => parentSessionId === own)
    .flatMap(({rows}) => rows)
    .map(({payload}) => (payload.type === 'tool_call' ? JSON.stringify(payload.args) : ''))
    .filter(args => /::program-clerk::/.test(args));
  check(called.length === 0, "no reader goes to the account's tools", called.join('\n'));
  showFiled();
  check(
    sent.some(({path}) => path),
    "the person's pick was filed"
  );
}
await finish();

// Inside kiro.sh's container: a skill whole, in a signed-in Kiro CLI, typed in its terminal interface at
// its default permissions, on a stand-in API that keeps what it writes. Every question Kiro puts is
// counted and answered with its first choice, which allows that call alone. STAGE=reflect first checks
// what the plugin reads of a session typed there, one message while Kiro works, and of a headless run,
// and then runs `/pc reflect` over three made-up sessions, in the form Kiro keeps. STAGE=wrap picks the
// project up, works, wraps, and picks it up again.

import {mkdirSync, utimesSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {sessions} from '../../plugins/program-clerk/scripts/lib/sessions/kiro.mjs';
import {KIRO, MODEL, OURS, ROOT, kiroSessions, kiroStage, newest} from './kiro-stage.mjs';
import {cut, session} from './setup.mjs';
import {skillsRun} from './skills-run.mjs';
import {
  FILLER,
  PROJECT,
  TALKS,
  kept,
  pickOwn,
  routes,
  sent,
  showFiled
} from './skills-stand-in.mjs';

const PROMPT = process.env.PROMPT || '/pc reflect';
const DAY = 864e5;

const {cwd, api, env, tui, check, open, turn, finish} = await kiroStage(PROJECT, routes);

const report = () => {
  const own = newest();
  console.log('== what each session did');
  for (const {id, parentSessionId, rows, modelId} of kiroSessions().toReversed()) {
    if (id !== own.id && parentSessionId !== own.id) continue;
    console.log(`  ${parentSessionId ? 'an agent' : "the person's"}, on ${modelId}:`);
    for (const {payload} of rows)
      if (payload.type === 'agent_note')
        for (const [line] of String(payload.content).matchAll(
          /\[pc\] (?:That is|The person)[^\n]*/g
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
    const split = rows.findLast(({payload}) => payload.key === 'creditSplit')?.payload.value;
    if (!parentSessionId) console.log(`    credits: ${JSON.stringify(split)}`);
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
else {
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

// Inside opencode.sh's container, STAGE=reflect: what `/pc reflect` reads of the sessions typed in this
// version of OpenCode, and what it asks the person on the way, at its default permissions. A stand-in model
// makes the calls the skill names, so this shows no model following it.

import {existsSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {BIN, FIRST, helper, opencodeStage, reads, shell, writes} from './opencode-stage.mjs';
import {session} from './setup.mjs';
import {PROJECT, forged, routes, sent} from './skills-stand-in.mjs';

// Past it, `reflect.mjs` takes a session for one that has ended.
const OPEN_MS = 120_000;

const {plugin, cwd, env, model, tui, scriptAt, check, open, go, finish} = await opencodeStage(
  PROJECT,
  routes,
  // What the README tells a person to set for the readers.
  {
    own: {'program-clerk:reflect': {model: 'openai/stand-in-reader'}},
    commands: {hello: {description: 'Greets', template: 'Say hello before any edit. $ARGUMENTS'}}
  }
);
const say = async (text, ms = 4000) => {
  await tui.enter(text);
  await sleep(ms);
};

console.log('\n== two sessions typed, and runs with no one there');
model.steps.set('slow', shell('sleep 5'));
await open();
await say('see what others do before you ask', 6000);
await tui.enter('go slow');
await sleep(1500);
await say('and name the account', 9000);
await tui.enter('!echo from-the-shell');
await sleep(3000);
tui.press('Escape');
await sleep(500);
await say('/hello with the port you use', 6000);
await say('/new', 2500);
await say('ask me with the comparison in hand', 6000);
tui.stop();
await sleep(1500);
for (const args of [
  ['said by a program'],
  ['--continue', 'said by a program that goes on'],
  // Version 1 marks no fork as a run's.
  ...(FIRST ? [] : [['--continue', '--fork', 'said by a program in a fork']])
]) {
  const {code, out} = await session(['run', ...args], {cwd, env, command: BIN, cap: 60_000});
  if (code !== 0) console.log(`  opencode run ended with ${code}: ${out.slice(-400)}`);
}

console.log(`\n== /pc reflect, once the sessions are ${OPEN_MS / 1000} s old`);
await sleep(OPEN_MS + 2000);
await open();
model.steps.set('start', shell(`${scriptAt('reflect')} start`));
let r = await go('start');
check(r.questions === 0, 'it starts unasked', r.seen);
const plan = JSON.parse(/\{[\s\S]*\}/.exec(r.out)?.[0] ?? '{}');
console.log(`  ${plan.said}`);
const [{folder, findings: into} = {}] = plan.readers ?? [];
const found = into && dirname(into);
check(Boolean(folder && found), 'it wrote pages', r.out + r.seen);
const words = folder
  ? [...readFileSync(join(folder, 'page-1.md'), 'utf8').matchAll(/^PERSON: (.*)$/gm)].map(
      ([, text]) => text
    )
  : [];
check(
  words.join('|') ===
    'see what others do before you ask|go slow|and name the account|with the port you use|ask me with the comparison in hand',
  'they hold what was typed, and no more',
  words.join('|')
);

const quote = 'see what others do before you ask';
const findings = [
  {
    kind: 'new',
    turns: ['S1.1', 'S2.1'],
    quote,
    scope: 'this project',
    title: 'Compare before asking',
    rule: 'Read what others do, and put it beside your pick.',
    why: 'The person asked for it in two sessions.',
    about: 'you asked for a comparison twice'
  }
];
const reference = join(plugin, 'skills', 'pc', 'references', 'reflect-read.md');
if (folder) {
  const file = into;
  for (const [step, calls] of Object.entries({
    reading: [
      reads(reference),
      reads(join(folder, 'page-1.md')),
      writes(file, JSON.stringify({findings}))
    ],
    rest: [reads(join(folder, 'rules.md')), reads(reference)],
    readers: [helper('reflect', 'go reading'), helper('reflect', 'go rest')],
    merge: reads(file),
    // The second call comes with no word of the person's between.
    file: [
      shell(`${scriptAt('reflect')} file ${plan.run}`),
      shell(`${scriptAt('reflect')} file ${plan.run}`)
    ],
    wait: shell(`${scriptAt('reflect')} file ${plan.run}`),
    1: shell(`${scriptAt('reflect')} file ${plan.run}`)
  }))
    model.steps.set(step, calls);
  r = await go('readers', {until: ['readers', 'reading', 'rest']});
  check(r.questions === 0, 'its readers read and write unasked', r.seen);
  check(existsSync(file), 'the findings are there', r.seen);
  const asAgent = model.requests.find(({input}) => JSON.stringify(input).includes('go reading'));
  check(
    JSON.stringify(asAgent?.instructions ?? asAgent?.input ?? '').includes('a reader of'),
    "each with the plugin's own text as its prompt"
  );
  r = await go('merge');
  check(r.questions === 0 && r.out.includes('Compare before'), 'the session reads them', r.seen);
  r = await go('file');
  const told = JSON.stringify(model.requests.at(-1));
  check(
    told.includes('Which do you keep') && told.includes(quote),
    'the list names what a team would read, with their words behind it',
    r.out
  );
  check(sent.length === 0, 'and an agent that answers for them files nothing');
  check(r.out.includes('has no message of theirs since'), 'and is told to wait', r.out);
  // In version 2 the program would wait for the turn that runs it.
  if (FIRST) {
    const {landed, out} = await forged({
      ...{model, tui, cwd, shell},
      program: `${BIN} run --continue all`,
      command: `${scriptAt('reflect')} file ${plan.run}`
    });
    check(
      landed && sent.length === 0 && out.includes('is not all, none, or numbers'),
      'nor does one whose program answers in the session',
      out
    );
  }
  r = await go('wait');
  check(
    sent.length === 0 && r.out.includes('is not all, none, or numbers'),
    'nor does a message that picks nothing',
    r.out
  );
  r = await go('1', {typed: '1'});
  console.log(r.out.replace(/^/gm, '    '));
  check(r.questions === 0, 'what they keep is filed unasked', r.seen);
  check(
    sent.length === 1 && !JSON.stringify(sent).includes(quote),
    'with none of their words',
    r.out
  );
  check(
    r.out.includes('2 readers on openai/stand-in-reader: '),
    'and what its readers used, on the model the person set for them',
    r.out
  );
  check(![plan.run, folder, found].some(existsSync), 'and no page stays');
}
await finish();

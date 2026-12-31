// Inside goose.sh's container, STAGE=reflect: what `/pc reflect` reads of the sessions typed in Goose's
// terminal, and that it asks the person nothing on the way, at Goose's default settings. A stand-in model
// makes the calls the skill names, so this shows no model following it.

import {existsSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {GOOSE, ends, gooseStage, helper, reads, shell, writes} from './goose-stage.mjs';
import {session} from './setup.mjs';
import {PROJECT, forged, routes, sent} from './skills-stand-in.mjs';
import {scripted} from './stand-in-model.mjs';

// Past it, `reflect.mjs` takes a session for one that has ended.
const OPEN_MS = 120_000;

const {plugin, cwd, env, model, tui, scriptAt, check, open, go, finish} = await gooseStage(
  PROJECT,
  routes,
  // What the README tells a person to set for the readers.
  {config: ['GOOSE_SUBAGENT_MODEL: stand-in-reader']}
);
const say = async (text, ms = 4000) => {
  await tui.enter(text);
  await sleep(ms);
};

console.log('\n== two sessions typed, and runs with no one there');
await open();
await say('see what others do before you ask');
await say('!echo from-the-shell');
await say('and name the account');
// Goose writes nothing in the next session to say that a person opened it.
await say('/new', 6000);
await say('ask me with the comparison in hand');
await say('/exit', 3000);
tui.stop();
for (const args of [
  ['run', '-t', 'said by a program'],
  ['run', '--resume', '-t', 'said by a program that goes on']
]) {
  const {code, out} = await session(args, {cwd, env, command: GOOSE, cap: 60_000});
  if (code !== 0) console.log(`  goose run ended with ${code}: ${out.slice(-400)}`);
}

console.log(`\n== /pc reflect, once the sessions are ${OPEN_MS / 1000} s old`);
await sleep(OPEN_MS + 2000);
await open();
model.steps.set('start', shell(`${scriptAt('reflect')} start`));
let r = await go('start');
check(!r.asked, 'it starts unasked', r.seen);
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
    'see what others do before you ask|and name the account|ask me with the comparison in hand',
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
  const filed = shell(`${scriptAt('reflect')} file ${plan.run}`);
  for (const [step, calls] of Object.entries({
    reading: [
      reads(reference),
      reads(join(folder, 'page-1.md')),
      writes(file, JSON.stringify({findings})),
      ends('one new')
    ],
    rest: [reads(join(folder, 'rules.md')), reads(reference), ends('none')],
    readers: scripted(function* () {
      yield [helper('go reading'), helper('go rest')];
      return 'both read';
    }),
    filing: [
      shell(`${scriptAt('queue')} file ${PROJECT} --title Words --section inbox --body x`),
      ends('tried')
    ],
    filer: scripted(function* () {
      yield helper('go filing');
      return 'tried';
    }),
    merge: reads(file),
    // The second call comes with no word of the person's between.
    file: [filed, filed],
    wait: filed,
    1: filed
  }))
    model.steps.set(step, calls);
  r = await go('filer');
  check(
    JSON.stringify(model.requests.at(-2)).includes('wrote nothing') && sent.length === 0,
    "no script in a reader's shell writes to the account",
    r.seen
  );
  r = await go('readers');
  check(r.out === 'both read' && !r.asked, 'its readers read and write unasked', r.seen);
  check(existsSync(file), 'the findings are there', r.seen);
  const asked = model.requests.filter(({model: name}) => name === 'stand-in-reader');
  check(asked.length > 0, 'on the model the person set for them');
  const tools = asked[0]?.tools.map(({name}) => name).toSorted() ?? [];
  console.log(`  a reader's tools: ${tools.join(', ')}`);
  check(
    ['shell', 'write'].every(name => tools.includes(name)),
    'with the tools they need'
  );
  r = await go('merge');
  check(!r.asked && r.out.includes('Compare before'), 'the session reads them', r.seen);
  r = await go('file');
  const told = JSON.stringify(model.requests.at(-1));
  check(
    told.includes('Which do you keep') && told.includes(quote),
    'the list names what a team would read, with their words behind it',
    r.out
  );
  check(sent.length === 0, 'and an agent that answers for them files nothing');
  check(r.out.includes('has no message of theirs since'), 'and is told to wait', r.out);
  const {landed, out} = await forged({
    ...{model, tui, cwd, shell},
    program: `${GOOSE} run --resume -t all`,
    command: `${scriptAt('reflect')} file ${plan.run}`
  });
  check(
    landed && sent.length === 0 && out.includes('is not all, none, or numbers'),
    'nor does one whose program answers in the session',
    out
  );
  r = await go('wait');
  check(
    sent.length === 0 && r.out.includes('is not all, none, or numbers'),
    'nor does a message that picks nothing',
    r.out
  );
  r = await go('1', {typed: '1'});
  console.log(r.out.replace(/^/gm, '    '));
  check(!r.asked, 'what they keep is filed unasked', r.seen);
  check(
    sent.length === 1 && !JSON.stringify(sent).includes(quote),
    'with none of their words',
    r.out
  );
  check(r.out.includes('3 readers on stand-in-reader: '), 'and what its readers used', r.out);
  check(![plan.run, folder, found].some(existsSync), 'and no page stays');
}
await finish();

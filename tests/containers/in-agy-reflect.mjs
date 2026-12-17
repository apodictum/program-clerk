// Inside agy.sh's container, STAGE=reflect: what `/pc reflect` reads of the sessions typed in
// Antigravity's terminal, and what it asks the person on the way. A stand-in model makes the calls the
// skill names, so this shows no model following it; it needs no sign-in, no network, and no cost.

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {accountTool, agyStage, helper, scriptAt, shell} from './agy-stage.mjs';
import {PROJECT, routes, sent} from './skills-stand-in.mjs';
import {mcpStandIn} from './stand-in.mjs';

const BRAIN = join(homedir(), '.gemini', 'antigravity-cli', 'brain');
const logOf = id => join(BRAIN, id, '.system_generated', 'logs', 'transcript_full.jsonl');
const HOUR = 3600_000;

const mcp = await mcpStandIn(null, {tools: ['write_file', 'read_file', 'propose_rule']});
const {model, tui, check, open, go, headless, finish} = await agyStage(PROJECT, routes, {
  // One tool the person has it load up front, which goes by a name of its own.
  server: {serverUrl: mcp.url, tools: {propose_rule: {eager: true}}}
});
const say = async (text, ms = 4000) => {
  await tui.enter(text);
  await sleep(ms);
};

console.log('\n== two sessions typed, and two runs with no one there');
model.steps.set('slow', shell('sleep 5'));
await open();
await say('see what others do before you ask');
await say('go slow', 1500);
await say('and name the account', 700);
await say('each time', 9000);
await say('!echo from-the-shell');
tui.press('Escape');
await sleep(500);
await say('/clear');
await say('ask me with the comparison in hand');
tui.stop();
await headless('said by a program that goes on with it', {flags: ['--continue']});
await headless('said by a program');
const past = readdirSync(BRAIN).filter(id => existsSync(logOf(id)));
check(past.length === 3, 'three conversations', past.join());
const hourAgo = new Date(Date.now() - HOUR);
for (const id of past) utimesSync(logOf(id), hourAgo, hourAgo);

console.log('\n== /pc reflect');
await open();
model.steps.set('start', shell(`${scriptAt('reflect')} start`));
let r = await go('start');
check(r.questions.join() === 'ours', 'one question, ours', r.questions.join() + r.seen);
const plan = JSON.parse(/\{[\s\S]*\}/.exec(r.out)?.[0] ?? '{}');
console.log(`  ${plan.said}`);
const [{folder, findings: into} = {}] = plan.readers ?? [];
const found = into && dirname(into);
check(Boolean(folder && found), 'it wrote pages', r.out);
if (!folder) await finish();
const page = join(folder, 'page-1.md');
const words = [...readFileSync(page, 'utf8').matchAll(/^PERSON: (.*)$/gm)].map(([, text]) => text);
check(
  words.join('|') ===
    'see what others do before you ask|go slow|and name the account each time|ask me with the comparison in hand',
  'they hold what was typed, and no more',
  words.join('|')
);

for (const [step, calls] of Object.entries({
  leak: accountTool('write_file'),
  leaker: helper('go leak'),
  upfront: {
    name: 'mcp_program-clerk_program-clerk_propose_rule',
    args: {toolSummary: 'Stage step'}
  },
  reads: accountTool('read_file'),
  filing: shell(`${scriptAt('queue')} file ${PROJECT} --title Words --section inbox --body x`),
  filer: helper('go filing')
}))
  model.steps.set(step, calls);
for (const [step, until, what] of [
  ['leaker', 'leak', "a reader's write to the account is refused"],
  ['leak', 'leak', "and the session's own"],
  ['upfront', 'upfront', 'and by a tool loaded up front']
]) {
  r = await go(step, {until});
  check(/did not run/.test(r.out) && r.questions.length === 0, what, r.questions.join() + r.out);
}
r = await go('filer', {until: 'filing'});
check(
  r.out.includes('wrote nothing') && r.questions.length === 0,
  "nor does a script in a reader's shell",
  r.questions.join() + r.out
);
r = await go('reads');
check(mcp.calls.join() === 'read_file', 'a read goes through', mcp.calls.join() + r.out + r.seen);

const readsThenWrites = (path, file, text, pause = []) => [
  {name: 'read_file', args: {Path: path}},
  ...pause,
  {name: 'write_file', args: {Path: file, Content: text}}
];
const pause = [shell('sleep 5')];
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
const rules = join(folder, 'rules.md');
for (const [step, calls] of Object.entries({
  first: readsThenWrites(page, into, JSON.stringify({findings}), pause),
  second: readsThenWrites(rules, join(found, 'second.txt'), 'read', pause),
  third: readsThenWrites(rules, join(found, 'third.txt'), 'read', pause),
  readers: ['first', 'second', 'third'].map(step => helper(`go ${step}`)),
  // The second call comes with no word of the person's between.
  file: [
    shell(`${scriptAt('reflect')} file ${plan.run}`),
    shell(`${scriptAt('reflect')} file ${plan.run}`)
  ],
  wait: shell(`${scriptAt('reflect')} file ${plan.run}`),
  1: shell(`${scriptAt('reflect')} file ${plan.run}`)
}))
  model.steps.set(step, calls);
r = await go('readers', {until: ['readers', 'first', 'second', 'third']});
check(r.questions.length === 0, 'its readers read and write unasked', r.questions.join() + r.seen);
check(existsSync(into), 'the findings are there', r.seen);
const times = readdirSync(BRAIN)
  .filter(id => existsSync(logOf(id)))
  .map(id => readFileSync(logOf(id), 'utf8'))
  .filter(log => /go (?:first|second|third)\b/.test(log) && !log.includes('USER_EXPLICIT'))
  .map(log => [...log.matchAll(/"created_at":"([^"]+)"/g)].map(([, at]) => at));
check(
  times.length === 3 &&
    times.map(([first]) => first).toSorted()[2] < times.map(own => own.at(-1)).toSorted()[0],
  'three at once',
  JSON.stringify(times)
);
r = await go('file');
const told = JSON.stringify(model.requests.at(-1));
check(
  told.includes('Which do you keep') && told.includes(quote),
  'the list names what a team would read, with their words behind it',
  r.out
);
check(sent.length === 0, 'and an agent that answers for them files nothing');
check(r.out.includes('has no message of theirs since'), 'and is told to wait', r.out);
r = await go('leak');
check(mcp.calls.at(-1) === 'write_file', 'from the list on, a write goes through', r.out + r.seen);
r = await go('wait');
check(
  sent.length === 0 && r.out.includes('is not all, none, or numbers'),
  'nor does a message that picks nothing',
  r.out
);
r = await go('1', {typed: '1'});
console.log(r.out.replace(/^/gm, '    '));
check(r.questions.length === 0, 'what they keep is filed unasked', r.questions.join());
check(
  sent.length === 1 && !JSON.stringify(sent).includes(quote),
  'with none of their words',
  r.out
);
check(/5 readers on stand-in: /.test(r.out), 'and what its readers used, the refused ones too');
check(![plan.run, folder, found].some(existsSync), 'and no page stays');
tui.stop();

console.log('\n== with its own sandbox off');
const made = mkdtempSync(join(tmpdir(), 'program-clerk-agent-'));
writeFileSync(join(made, 'page.md'), 'a page\n');
model.steps.set('plain', readsThenWrites(join(made, 'page.md'), join(made, 'x.txt'), 'read'));
model.steps.set('lone', helper('go plain'));
await open({});
r = await go('lone', {until: 'plain'});
check(
  r.questions.length === 0 && existsSync(join(made, 'x.txt')),
  'a reader still reads and writes unasked',
  r.questions.join() + r.seen
);
tui.stop();

mcp.close();
await finish();

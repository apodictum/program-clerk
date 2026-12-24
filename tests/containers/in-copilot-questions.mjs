// Inside copilot.sh's container, STAGE=questions: what Copilot asks a person about the plugin's scripts,
// at its default approvals, in allow-all mode, and with no one there, and what it gives the plugin's
// agents. A stand-in model runs the command each prompt names, so it needs no sign-in and costs nothing.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {COPILOT, COPILOT_HOME, MODEL, agent, copilotStage, patch, shell} from './copilot-stage.mjs';
import {session} from './setup.mjs';
import {scripted} from './stand-in-model.mjs';
import {pageLimitOf} from '../../plugins/program-clerk/scripts/lib/worksheet-view.mjs';
import {BRIEF} from './stand-in.mjs';
import {terminal} from './terminal.mjs';

const HOME = homedir();
const PROJECT = 'pc-test-sandbox';
const ANSWER = join(HOME, '.local', 'state', 'program-clerk', 'copilot-allowed');
const OURS = /Let Program Clerk's scripts run/;
const QUESTION = /❯ 1\. Yes/;
const CAP_MS = 40_000;

const {pkg, cwd, env, model, check, finish, ...stage} = await copilotStage(PROJECT, {
  'GET /system/resume-brief': BRIEF,
  'POST /notes/query': {body: {items: [], total: 0}}
});

const queue = `node "${join(pkg, 'scripts', 'queue.mjs')}" list ${PROJECT}`;
for (const [step, call] of Object.entries({
  list: shell(queue),
  digest: shell(`node "${join(pkg, 'scripts', 'digest.mjs')}"`),
  redirect: shell(`${queue} > /tmp/list.txt`),
  key: shell(`node "${join(pkg, 'scripts', 'key.mjs')}" show`),
  helper: agent('go list'),
  busy: [shell('sleep 12'), shell(queue)],
  skill: [
    {type: 'function_call', name: 'skill', arguments: JSON.stringify({skill: 'queue'})},
    shell(queue)
  ]
}))
  model.steps.set(step, call);

const tui = terminal();
const open = flags => stage.open(tui, flags);

/** Answers each question with `key` until the step `until` is done, and says which were ours. */
const watch = async (until, key = 'Enter') => {
  const started = Date.now();
  const questions = [];
  while (!model.outputs.has(until) && Date.now() - started < CAP_MS) {
    await sleep(300);
    const now = tui.screen();
    if (!QUESTION.test(now)) continue;
    questions.push(OURS.test(now) ? 'ours' : "Copilot's");
    if (questions.length === 1 && OURS.test(now)) console.log(now.replace(/^/gm, '    '));
    tui.press(key);
    // A No ends the turn, so no output comes.
    if (key === 'Escape') break;
    await sleep(1500);
  }
  await sleep(1500);
  return {questions, out: JSON.stringify(model.outputs.get(until) ?? null), seen: tui.screen()};
};

const go = async (step, {key, until = step} = {}) => {
  model.outputs.delete(until);
  await tui.enter(`go ${step}`);
  return watch(until, key);
};

const newestMessage = () => {
  const dir = join(COPILOT_HOME, 'session-state');
  const logs = readdirSync(dir)
    .map(name => join(dir, name, 'events.jsonl'))
    .filter(file => existsSync(file))
    .toSorted((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return readFileSync(logs[0], 'utf8')
    .split(/\r?\n/)
    .filter(line => line.includes('"type":"user.message"'))
    .map(line => JSON.parse(line).data)
    .at(-1);
};

const headless = async flags => {
  model.outputs.clear();
  const {code, out} = await session(['-p', 'go list', '--model', MODEL, '--no-color', ...flags], {
    cwd,
    env,
    command: COPILOT,
    cap: 60_000
  });
  return {code, out: JSON.stringify(model.outputs.get('list') ?? null), said: out};
};
const ran = out => out.includes('0 items');

console.log('\n== the skills Copilot loads');
const skills = await session(['skill', 'list', '--json'], {
  cwd,
  env,
  command: COPILOT,
  cap: 60_000
});
check(
  readdirSync(join(pkg, 'skills')).every(name => skills.out.includes(`"name": "${name}"`)),
  "each of the plugin's",
  skills.out
);

console.log('\n== before any answer');
let r = await headless(['--allow-all']);
check(ran(r.out), 'a headless run with everything allowed runs a script', r.out);
// A page as the scripts cut it, and the few lines they print around one.
const page = pageLimitOf({COPILOT_AGENT_SESSION_ID: 'x'})[0] + 600;
model.steps.set('list', shell(`node -e 'process.stdout.write("a".repeat(${page}) + "END")'`));
r = await headless(['--allow-all']);
check(
  r.out.includes('aEND'),
  "an agent is shown a script's longest page whole",
  r.out.slice(0, 600)
);
model.steps.set('list', shell(queue));
// Allows as much with no row of allow-all mode in the log.
const EACH = ['--allow-all-tools', '--allow-all-paths'];
r = await headless(EACH);
check(ran(r.out), 'and one with every tool and path allowed', r.out);
await open();
await tui.enter('hello');
await sleep(4000);
const given = JSON.stringify(model.requests.at(-1));
check(
  given.split('[pc] lease:').length === 2 && given.split('[pc] lint').length === 2,
  "the start's lines reach the model once",
  given.match(/\[pc\][^"]{0,80}/g)?.join('\n')
);
tui.stop();
r = await headless(['--continue', ...EACH]);
check(ran(r.out), "and one that goes on with a terminal's session", r.out);
await open(['--allow-all']);
r = await go('list');
check(ran(r.out) && r.questions.length === 0, 'allow-all in the terminal: no question', r.seen);
tui.stop();
check(!existsSync(ANSWER), 'and none is taken for a Yes');

console.log('\n== a No');
await open();
r = await go('list', {key: 'Escape'});
check(r.questions.join() === 'ours', 'one question, ours', r.questions.join() + r.seen);
check(r.out === 'null' && !existsSync(ANSWER), 'the script did not run, and nothing is kept');
tui.press('Escape');
await sleep(1500);
r = await go('list');
check(ran(r.out), 'asked again, the script runs', r.seen);
check(
  r.questions.length > 0 && !r.questions.includes('ours') && !existsSync(ANSWER),
  "on Copilot's own questions, which are no Yes to ours",
  r.questions.join()
);
tui.stop();

console.log("\n== the person's answer, as a script finds it in the session's own record");
await open();
const typedStep = since =>
  shell(`node /src/tests/containers/typed-since.mjs ${since.toISOString()}`);
model.steps.set('typed', typedStep(new Date()));
r = await go('typed');
check(
  r.out.includes('typed since: [go typed]'),
  'the message that started the turn',
  r.out + r.seen
);
model.steps.set('untyped', typedStep(new Date(Date.now() + 600_000)));
r = await go('untyped');
check(r.out.includes('typed since: []'), 'and none since a later time', r.out + r.seen);
tui.stop();

console.log('\n== a message sent while Copilot works');
await open();
await tui.enter('go busy');
for (let i = 0; i < 10 && !QUESTION.test(tui.screen()); ++i) await sleep(300);
tui.press('Enter');
await sleep(1500);
await tui.enter('and this');
r = await watch('busy');
const late = newestMessage();
check(
  late.content === 'and this' && late.delivery === 'steering' && !late.clientTurnId,
  'it has no id',
  JSON.stringify(late)
);
check(
  ran(r.out) && r.questions.join() === 'ours',
  'one question, ours, all the same',
  r.questions.join() + r.seen
);
tui.stop();
rmSync(ANSWER, {force: true});

console.log('\n== a Yes');
await open();
r = await go('skill');
check(
  ran(r.out) && r.questions.join() === 'ours',
  "one question, ours, for a skill's script",
  r.questions.join() + r.seen
);
check(existsSync(ANSWER), 'the Yes is kept');
for (const [step, what, until] of [
  ['list', 'the same script'],
  ['digest', 'another'],
  ['helper', 'one in an agent', 'list']
]) {
  r = await go(step, {until: until ?? step});
  check(r.out !== 'null' && r.questions.length === 0, `${what}: no question`, r.seen);
}
for (const [step, what] of [
  ['redirect', 'a script with a redirect'],
  ['key', 'a script that is not on the list']
]) {
  r = await go(step, {key: 'Escape'});
  check(r.questions.join() === "Copilot's", `${what}: Copilot asks`, r.questions.join() + r.seen);
  tui.press('Escape');
  await sleep(1500);
}
tui.stop();
r = await headless([]);
check(ran(r.out), 'a headless run with nothing else allowed runs a script', r.out + r.said);
r = await headless(['--deny-tool', 'shell(node:*)']);
check(!ran(r.out), "the person's own deny rule stands, over that Yes", r.out + r.said);
await open(['--deny-tool', 'shell(node:*)']);
r = await go('list');
check(!ran(r.out) && r.questions.length === 0, 'in the terminal too', r.questions.join() + r.seen);
tui.stop();
await open(['--deny-tool', 'shell(git push)']);
r = await go('list');
check(
  ran(r.out) && r.questions.length === 0,
  'one on another program changes nothing',
  r.questions.join() + r.seen
);
tui.stop();
rmSync(ANSWER);
r = await headless([]);
check(!ran(r.out), 'and none once the answer is removed', r.out);

console.log('\n== the first script in an agent');
await open();
r = await go('helper', {until: 'list'});
check(
  ran(r.out) && r.questions.join() === 'ours',
  'one question, ours',
  r.questions.join() + r.seen
);
r = await go('list');
check(
  ran(r.out) && r.questions.length === 0 && existsSync(ANSWER),
  "its Yes is the session's too",
  r.questions.join() + r.seen
);
tui.stop();

console.log("\n== the plugin's own agents");
const PAGE = '/tmp/program-clerk-agent-stage/page-1.md';
mkdirSync('/tmp/program-clerk-agent-stage');
writeFileSync(PAGE, 'a page\n');
model.steps.set('page', {
  type: 'function_call',
  name: 'view',
  arguments: JSON.stringify({path: PAGE})
});
for (const name of ['reflect', 'sweep', 'sweep-tools'])
  model.steps.set(name.replace('-', ''), agent('go page', `program-clerk:${name}`));
model.steps.set('sweeplead', agent('go sweep', 'program-clerk:sweep-lead'));
await open();
const ACCOUNT = /^program-clerk-/;
for (const [name, holds] of [
  ['reflect', ['view', 'apply_patch']],
  ['sweep', ['bash', 'view', 'apply_patch']],
  ['sweep-tools', ['bash', 'view', 'apply_patch', 'program-clerk-split']],
  ['sweep-lead', ['bash', 'view', 'apply_patch', 'task']]
]) {
  const from = model.requests.length;
  r = await go(name.replace('-', ''), {until: 'page'});
  const [, head, text] = readFileSync(
    join(pkg, 'com.github.copilot', 'agents', `${name}.agent.md`),
    'utf8'
  ).split(/^---$/m);
  const named = head.match(/^ +- program-clerk\//gm) ?? [];
  const first = text.trim().split(/\r?\n/)[0];
  const own = model.requests
    .slice(from)
    .find(asked => JSON.stringify([asked.instructions, asked.input]).includes(first));
  const given = own?.tools?.map(tool => tool.name) ?? [];
  check(
    holds.every(tool => given.includes(tool)) &&
      given.filter(tool => ACCOUNT.test(tool)).length === named.length,
    `${name} starts with its tools`,
    given.join(' ') || r.seen
  );
  check(r.questions.length === 0, 'and reads in the temp folder unasked', r.questions.join());
}

console.log('\n== the files its agents write');
model.steps.set('writer', agent('go mine', 'program-clerk:reflect'));
model.steps.set('beside', patch('*** Add File: /tmp/beside.json', '+{}'));
model.steps.set(
  'wraps',
  scripted(function* () {
    const printed = yield shell(`node "${join(pkg, 'scripts', 'folder.mjs')}"`);
    const folder = /\/\S+program-clerk-agent-\w+/.exec(printed)?.[0];
    yield patch(`*** Add File: ${folder}/log.txt`, '+title: a log');
    return folder;
  })
);
r = await go('wraps');
// Copilot gives each session a temp folder of its own, so only the plugin can name one there.
const folder = JSON.parse(r.out);
check(
  r.questions.length === 0 && existsSync(`${folder}/log.txt`),
  'one for a script, in the folder the plugin prints: no question',
  r.questions.join() + r.out + r.seen
);
model.steps.set('mine', patch(`*** Add File: ${folder}/findings.json`, '+{}'));
model.steps.set(
  'indented',
  patch(`*** Add File: ${folder}/a.json`, '+{}', '  *** Add File: /tmp/indented.json', '+{}')
);
r = await go('writer', {until: 'mine'});
check(
  r.questions.length === 0 && existsSync(`${folder}/findings.json`),
  "in a folder of the plugin's: no question",
  r.questions.join() + r.seen
);
for (const [step, what] of [
  ['beside', 'elsewhere in the temp folder'],
  ['indented', 'there and elsewhere, by an indented header']
]) {
  r = await go(step, {key: 'Escape'});
  check(
    r.questions.join() === "Copilot's" && !existsSync(`/tmp/${step}.json`),
    `${what}: Copilot asks`,
    r.questions.join() + r.seen
  );
  tui.press('Escape');
  await sleep(1500);
}
tui.stop();

await finish();

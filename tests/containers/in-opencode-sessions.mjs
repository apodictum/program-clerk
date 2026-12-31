// Inside opencode.sh's container, STAGE=sessions: what a person meets who works in one checkout in several
// sessions of this version's terminal interface, with `/new` between them. A stand-in model makes the edits,
// so this shows whose the lease is, at no cost.

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {BIN, FIRST, helper, opencodeStage, shell, writes} from './opencode-stage.mjs';
import {ownFiles, session} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';
import {scripted} from './stand-in-model.mjs';

const WORK_S = 40;

const {cwd, env, model, tui, api, check, open, go, traced, finish} = await opencodeStage(
  'pc-test-sandbox',
  {
    'GET /system/resume-brief': BRIEF
  }
);

let files = 0;
/** Has the session on screen write a file; its tool's answer, and whether the file is there. */
const edits = async ({path, file} = {}) => {
  const name = `file${++files}`;
  const at = file ?? join(cwd, `${name}.txt`);
  model.steps.set(name, writes(path ?? at, name));
  const {out} = await go(name);
  return {out, done: existsSync(at)};
};
const holders = () => [...api.leases.values()].map(({holder}) => holder).join(', ');
const another = async () => {
  await tui.enter('/new');
  await sleep(3000);
};
const isRunning = step => !model.outputs.has(step);

await open();
console.log('\n== one session after another');
let r = await edits();
check(r.done, 'the first session edits', r.out);
for (const own of ownFiles('own')) {
  r = await edits(own);
  check(!r.done && r.out, `not in the plugin's own folder, by ${own.path}`, r.out);
  if (own.path === own.file) check(/Edit blocked: .* keeps/.test(r.out), 'and is told why', r.out);
}
const first = holders();
await another();
r = await edits();
check(r.done, 'after /new, the second one edits at once', r.out);
check(holders() !== first && holders() !== '', `the lease went from ${first} to ${holders()}`);

console.log('\n== beside a session at work');
model.steps.set('slow', shell(`sleep ${WORK_S}`));
model.outputs.delete('slow');
await tui.enter('go slow');
await sleep(5000);
const atWork = holders();
await another();
r = await edits();
check(isRunning('slow'), 'the other one still works');
check(!r.done && /at work now/.test(r.out), 'the edit is refused, and says why', r.out);
console.log(r.out.replace(/^/gm, '    '));
check(holders() === atWork, 'and the one at work keeps the lease', holders());
const ended = Date.now() + 2 * WORK_S * 1000;
while (isRunning('slow') && Date.now() < ended) await sleep(500);
await sleep(3000);
r = await edits();
check(r.done, 'once its turn ends, the next edit goes through', r.out);

console.log('\n== beside a session whose agent works');
// In version 2 the session's own turn ends while its agent goes on.
model.steps.set('agentwork', shell(`sleep ${WORK_S}`));
model.steps.set(
  'lead',
  scripted(function* () {
    yield helper('sweep', 'go agentwork');
    if (!FIRST) yield {idle: 1};
    return 'led';
  })
);
for (const step of ['lead', 'agentwork']) model.outputs.delete(step);
await tui.enter('go lead');
await sleep(12_000);
await another();
r = await edits();
check(isRunning('agentwork'), 'the agent still works');
check(!r.done && /at work now/.test(r.out), 'the edit is refused', r.out);
const until = Date.now() + 2 * WORK_S * 1000;
while (isRunning('lead') && Date.now() < until) await sleep(500);
await sleep(3000);
r = await edits();
check(r.done, 'and goes through once the agent is done', r.out);

console.log('\n== after the person stops a turn');
model.outputs.delete('slow');
await tui.enter('go slow');
await sleep(5000);
for (let i = 0; i < 2; ++i) {
  tui.press('Escape');
  await sleep(700);
}
await sleep(2000);
await another();
r = await edits();
check(isRunning('slow'), 'the stopped turn gave no answer');
check(r.done, 'a new session edits at once', r.out);

console.log('\n== after quitting');
tui.stop();
await sleep(4000);
await open();
r = await edits();
check(r.done, 'a session of the next start edits at once', r.out);

console.log('\n== after the person deletes the session that holds the checkout');
const deletes = async () => {
  const {session: id} = traced().findLast(({what}) => what === 'start');
  await another();
  const {code, out} = await session(['session', 'delete', id], {
    ...{cwd, env, command: BIN},
    cap: 30_000
  });
  check(code === 0, `${id} is deleted`, out);
  await sleep(3000);
};
await deletes();
// Version 1's command is a process of its own, which tells the one on screen nothing.
if (!FIRST) check(holders() === '', 'its lease is let go', holders());
r = await edits();
check(r.done, 'the next session edits at once', r.out);
if (!FIRST) {
  model.outputs.delete('slow');
  await tui.enter('go slow');
  await sleep(5000);
  await deletes();
  check(holders() === '', "so is one's that was at work", holders());
  r = await edits();
  check(r.done, 'and the next session edits', r.out);
  check(isRunning('slow'), 'with its work stopped');
}

// Version 2 gives each session's parent by itself.
if (FIRST) {
  console.log('\n== an agent of an earlier start, which goes on after a restart');
  model.steps.set('look', shell('true'));
  model.steps.set('early', helper('sweep', 'go look'));
  const {out} = await go('early');
  const agent = /ses_\w+/.exec(out)?.[0];
  check(agent, 'an agent works, and its session is named', out);
  tui.stop();
  await sleep(4000);
  await open(['--continue']);
  const from = traced().length;
  const at = join(cwd, 'resumed.txt');
  model.steps.set('resumed', writes(at, 'resumed'));
  model.steps.set('again', helper('sweep', 'go resumed', {task_id: agent}));
  const again = await go('again');
  check(existsSync(at), 'the resumed agent edits', again.out);
  const rows = traced().slice(from);
  const gates = rows.filter(({what}) => what === 'gate');
  check(
    gates.length > 0 && gates.every(row => row.agent === agent && row.session !== agent),
    "its edit is its session's",
    JSON.stringify(gates)
  );
  check(
    !rows.some(({what, session}) => what === 'start' && session === agent),
    'and it is no session of its own',
    JSON.stringify(rows.filter(({what}) => what === 'start'))
  );
}
await finish();

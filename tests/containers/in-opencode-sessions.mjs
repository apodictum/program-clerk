// Inside opencode.sh's container, STAGE=sessions: what a person meets who works in one checkout in several
// sessions of this version's terminal interface, with `/new` between them. A stand-in model makes the edits,
// so this shows whose the lease is, at no cost.

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {FIRST, helper, opencodeStage, shell, writes} from './opencode-stage.mjs';
import {BRIEF} from './stand-in.mjs';
import {scripted} from './stand-in-model.mjs';

const WORK_S = 40;

const {cwd, model, tui, api, check, open, go, finish} = await opencodeStage('pc-test-sandbox', {
  'GET /system/resume-brief': BRIEF
});

let files = 0;
/** Has the session on screen write a file; its tool's answer, and whether the file is there. */
const edits = async () => {
  const name = `file${++files}`;
  const path = join(cwd, `${name}.txt`);
  model.steps.set(name, writes(path, name));
  const {out} = await go(name);
  return {out, done: existsSync(path)};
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
await finish();

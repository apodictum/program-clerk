// Inside opencode.sh's container, STAGE=screen: what this version's terminal interface shows a person whose
// session lacks something until they act. A stand-in model answers, at no cost.

import {setTimeout as sleep} from 'node:timers/promises';
import {opencodeStage, shell} from './opencode-stage.mjs';
import {BRIEF} from './stand-in.mjs';
import {saveKey} from './setup.mjs';

const WATCH_MS = 30_000;

const {model, tui, check, open, finish} = await opencodeStage(
  'pc-test-sandbox',
  {'GET /system/resume-brief': BRIEF},
  {hasKey: false, fromGit: true}
);

/** Types `text`, and gives the screen that first shows `wanted`, or the last one. */
const watch = async (text, wanted) => {
  await tui.enter(text);
  const until = Date.now() + WATCH_MS;
  let seen = '';
  while (Date.now() < until) {
    seen = tui.screen();
    if (wanted.test(seen.replace(/[^\w.,']+/g, ' '))) return {shown: true, seen};
    await sleep(300);
  }
  return {shown: false, seen};
};
model.steps.set('hello', shell('echo hello'));

await open();
console.log('\n== with no key');
let r = await watch('go hello', /isn't paired with your account/);
check(r.shown, 'the screen says that the machine has no key');
console.log(r.seen.replace(/^/gm, '    '));

console.log('\n== with a key, and nothing to do');
saveKey('fake-key');
await sleep(25_000);
await tui.enter('/new');
await sleep(3000);
r = await watch('go hello', /Program Clerk (?:This|Your|Another|Node|Git)/);
check(!r.shown, 'the screen stays as it is', r.seen);

console.log('\n== beside a session at work');
model.steps.set('slow', shell('sleep 60'));
await tui.enter('go slow');
await sleep(5000);
await tui.enter('/new');
await sleep(3000);
r = await watch('go hello', /is at work in this checkout/);
check(r.shown, 'the screen says that another session is at work');
console.log(r.seen.replace(/^/gm, '    '));

await finish();

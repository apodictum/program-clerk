import test from 'tape-six';
import {sayAtWork} from '../plugins/program-clerk/scripts/lib/at-work.mjs';

// The Devin CLI 3000.17.20 stops waiting for a command ten seconds after its last output.
const DEVIN_WAITS = 10_000;

test('a script that waits says so in time in Devin, and nowhere else', t => {
  const {setInterval} = globalThis;
  const {write} = process.stderr;
  const timers = [];
  const said = [];
  globalThis.setInterval = (tick, ms) => {
    const timer = {tick, ms, isHeld: true, unref: () => (timer.isHeld = false)};
    timers.push(timer);
    return timer;
  };
  process.stderr.write = text => said.push(text);
  try {
    for (const env of [{}, {CLAUDE_CODE_SESSION_ID: 'c'}, {COPILOT_AGENT_SESSION_ID: 'c'}])
      sayAtWork(env);
    const elsewhere = timers.length;
    sayAtWork({DEVIN_SESSION_ID: 'noon-ladybug'});
    sayAtWork({DEVIN_SESSION_ID: 'noon-ladybug'});
    for (const {tick} of timers) tick();
    process.stderr.write = write;
    t.equal(elsewhere, 0);
    t.equal(timers.length, 1, 'once, however many requests it makes');
    t.ok(timers[0].ms < DEVIN_WAITS);
    t.notOk(timers[0].isHeld, 'and the script ends when its work does');
    t.deepEqual(said, ['[pc] still at work\n']);
  } finally {
    globalThis.setInterval = setInterval;
    process.stderr.write = write;
  }
});

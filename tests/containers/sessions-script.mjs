// Whose a checkout is, between sessions of one agent: after `/new`, in two terminals open side by side, and
// once one is closed. A stand-in model makes each call, so the stages that run this cost nothing.
//
// `writes` a file's path and text, `sleeps` some seconds, `leaves` a command in the background that sleeps
// them, and `helper` an agent there, on a prompt, whose last calls are `ending`: the agent's own calls. `open` starts it in a terminal,
// `startsNew` types what starts a new session in it, and `stopTurn` presses what stops a turn.

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {ownFiles} from './setup.mjs';
import {terminal} from './terminal.mjs';

// Several in a row, since some agents move a longer command to the background and end their turn.
const SLEEPS = 4;
const SLEEP_S = 7;
const LEFT_S = 90;
const CAP_MS = 60_000;
const AT_WORK = /at work now/;
const OWN = /Edit blocked: .* keeps/;

export const sessionsScript = async ({
  cwd,
  model,
  api,
  check,
  finish,
  writes,
  sleeps,
  leaves,
  helper,
  ending = [],
  open,
  startsNew = async tui => tui.enter('/new'),
  stopTurn
}) => {
  const [one, two] = [terminal('one'), terminal('two')];
  const holder = () => [...api.leases.values()].map(lease => lease.holder).join(', ');
  const isRunning = step => !model.outputs.has(step);
  const ends = async (step, cap = CAP_MS) => {
    const last = Date.now() + cap;
    while (isRunning(step) && Date.now() < last) await sleep(300);
    // The turn's end, before the next prompt is typed.
    await sleep(4000);
  };
  const begins = async (tui, step) => {
    model.outputs.delete(step);
    await tui.enter(`go ${step}`);
    await sleep(3500);
  };

  let files = 0;
  /** Has the session in `tui` write a file; what its tool answered, and whether the file is there. */
  const edits = async (tui, {path, file} = {}) => {
    const name = `file${++files}`;
    const at = file ?? join(cwd, `${name}.txt`);
    model.steps.set(name, writes(path ?? at, name));
    await tui.enter(`go ${name}`);
    await ends(name);
    const out = JSON.stringify(model.outputs.get(name) ?? null);
    return {done: existsSync(at), out, seen: out === 'null' ? tui.screen() : ''};
  };
  const goesThrough = async (tui, what) => {
    const {done, out, seen} = await edits(tui);
    check(done, what, out + seen);
  };
  const isRefused = async (tui, what) => {
    const before = holder();
    const {done, out, seen} = await edits(tui);
    check(!done && AT_WORK.test(out), what, out + seen);
    check(holder() === before, 'and the lease stays', holder());
  };

  const work = Array.from({length: SLEEPS}, () => sleeps(SLEEP_S));
  model.steps.set('slow', work);
  model.steps.set('agentwork', [...work, ...ending]);
  model.steps.set('lead', helper('go agentwork'));

  await open(one);
  console.log('\n== one session after another');
  await goesThrough(one, 'the first session edits');
  for (const own of ownFiles('own')) {
    const {done, out, seen} = await edits(one, own);
    check(!done && out !== 'null', `not in the plugin's own folder, by ${own.path}`, out + seen);
    if (own.path === own.file) check(OWN.test(out), 'and is told why', out + seen);
  }
  const first = holder();
  await startsNew(one);
  await sleep(4000);
  await goesThrough(one, 'after /new, the next one edits at once');
  check(holder() !== first && holder() !== '', `the lease went from ${first} to ${holder()}`);

  console.log('\n== a second terminal');
  await open(two);
  await goesThrough(two, 'it edits beside an idle session');
  await goesThrough(one, 'and that one again, at its next edit');

  await begins(one, 'slow');
  await isRefused(two, 'not beside one at work');
  check(isRunning('slow'), 'which still works');
  await ends('slow');
  await goesThrough(two, 'and once its turn ends');

  console.log('\n== beside a session whose agent works');
  await goesThrough(one, 'the first terminal edits');
  model.outputs.delete('agentwork');
  await begins(one, 'lead');
  await isRefused(two, 'no edit while the agent works');
  check(isRunning('agentwork'), 'which still works');
  await ends('agentwork');
  await goesThrough(two, 'and once it is done');

  console.log('\n== after the person stops a turn');
  await goesThrough(one, 'the first terminal edits');
  await begins(one, 'slow');
  await stopTurn(one);
  await sleep(3000);
  check(isRunning('slow'), 'the stopped turn gave no answer');
  await goesThrough(two, 'the other edits at once');

  console.log('\n== beside a command left in the background');
  await goesThrough(one, 'the first terminal edits');
  model.steps.set('left', leaves(LEFT_S));
  await begins(one, 'left');
  await ends('left');
  await goesThrough(two, 'the other edits at once, since no turn runs');

  console.log('\n== after one is closed');
  await goesThrough(one, 'the first terminal edits');
  one.stop();
  await sleep(4000);
  await goesThrough(two, 'the other edits at once');
  two.stop();
  await finish();
};

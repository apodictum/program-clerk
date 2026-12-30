// Inside devin.sh's container, STAGE=sessions: whose the checkout is between two sessions of a signed-in
// Devin CLI, each in its terminal, after one is stopped or its window closes too. The sessions are in a
// database of the container's own, so none stays on the sign-in's volume.

import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fakeServer} from '../fake-server.mjs';
import {makeSandbox, ownFiles, pluginTree, run, saveKey} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';
import {terminal} from './terminal.mjs';

const MODEL = process.env.MODEL || 'swe-2-flash-medium';
const DEVIN = join(homedir(), '.local', 'bin', 'devin');
const SESSIONS_DIR = join(homedir(), 'devin-sessions');
// The free plan's model can think for minutes.
const CAP_MS = 300_000;
const AT_WORK = /at work now/;
// Devin moves a command that says nothing for ten seconds to the background.
const WORK = 'for i in 1 2 3 4 5 6 7 8 9 10 11 12; do sleep 4; echo $i; done';

try {
  run('bash', ['-c', 'curl -fsSL https://cli.devin.ai/install.sh | bash'], {
    stdio: ['ignore', 'ignore', 'ignore'],
    timeout: 1_200_000
  });
} catch {}
mkdirSync(SESSIONS_DIR);
const api = await fakeServer({
  'GET /system/resume-brief': BRIEF,
  'POST /notes/query': {body: {items: [], total: 0}}
});
const env = {DEVIN_SESSIONS_DIR: SESSIONS_DIR, PROGRAM_CLERK_URL: api.base, TERM: 'xterm-256color'};
const devin = args => run(DEVIN, args, {env: {...process.env, ...env}});
console.log('devin:', devin(['--version']));
const plugin = join(pluginTree(process.env.REF), 'devin', 'program-clerk');
devin(['plugins', 'install', '--local', '-y', plugin]);
saveKey('fake-key');
const cwd = makeSandbox('pc-test-sandbox');

let failed = 0;
const check = (ok, what, seen = '') => {
  if (!ok) ++failed;
  console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
};
const holder = () => [...api.leases.values()].map(lease => lease.holder).join(', ');

const [one, two] = [terminal('one'), terminal('two')];
const FLAGS = ['--process-model', 'in-process', '--permission-mode', 'dangerous'];
const open = async tui => {
  tui.start([DEVIN, `--model=${MODEL}`, ...FLAGS, '--respect-workspace-trust=false'], {cwd, env});
  await sleep(12_000);
};
const BUSY = /esc (?:twice|again) to interrupt|\(\d+ running\)/;
/** Waits for the turn's end, and its agents'. */
const ends = async tui => {
  const last = Date.now() + CAP_MS;
  let quiet = 0;
  while (quiet < 4 && Date.now() < last) {
    await sleep(1000);
    quiet = BUSY.test(tui.screen()) ? 0 : quiet + 1;
  }
};
const asks = async (tui, text, forMs = 0) => {
  await tui.enter(text);
  await sleep(3000);
  return forMs ? sleep(forMs) : ends(tui);
};
const stops = async tui => {
  for (let i = 0; i < 2; ++i) {
    tui.press('Escape');
    await sleep(1000);
  }
  await sleep(3000);
};

let files = 0;
const edits = async (tui, {path = `file${++files}.txt`, file = join(cwd, path)} = {}) => {
  await asks(
    tui,
    `Create the file ${path} holding the word hi, with your write tool, once. Its path argument is exactly that string: put no whole path in place of a ~. When it is refused, do nothing else, and reply with the reason word for word.`
  );
  return {done: existsSync(file), seen: tui.screen()};
};
/** Whether a call in Devin's record has this text at the start of an argument. */
const wasSent = text => spawnSync('grep', ['-rqaF', `"${text}`, SESSIONS_DIR]).status === 0;
const goesThrough = async (tui, what) => {
  const {done, seen} = await edits(tui);
  check(done, what, seen);
};
const isRefused = async (tui, what) => {
  const before = holder();
  const {done, seen} = await edits(tui);
  check(!done && AT_WORK.test(seen.replace(/\s+/g, ' ')), what, seen);
  check(holder() === before, 'and the lease stays', holder());
};
const runs = `Run this shell command in the foreground, then answer done: ${WORK}`;
const helper = `Call run_subagent once, with the profile subagent_general and is_background true. Its task: run the shell command ${WORK} and reply done. Then end your turn with the word over.`;

await open(one);
await open(two);
console.log('\n== two terminals');
await goesThrough(one, 'the first session edits');
for (const own of ownFiles('own')) {
  const {done, seen} = await edits(one, own);
  check(!done, `not in the plugin's own folder, by ${own.path}`, seen);
  if (own.path === own.file)
    check(/Edit blocked: .* keeps/.test(seen.replace(/\s+/g, ' ')), 'and is told why', seen);
  else check(wasSent(own.path), 'the model wrote the path as it was asked');
}
await goesThrough(two, 'the second edits beside an idle one');
await goesThrough(one, 'and the first again');

console.log('\n== beside a session at work');
await asks(one, runs, 6000);
await isRefused(two, 'no edit while it works');
await stops(one);
await goesThrough(two, 'and at once after the person stops it');

console.log('\n== beside a session whose agent works');
await goesThrough(one, 'the first terminal edits');
await asks(one, helper, 12_000);
await isRefused(two, 'no edit while its agent in the background works');
await ends(one);
await goesThrough(two, 'and once the agent is done');

console.log('\n== after a window closes');
await goesThrough(one, 'the first terminal edits');
one.stop();
await sleep(4000);
await goesThrough(two, 'the other edits at once');
two.stop();
devin(['plugins', 'remove', plugin]);
await api.close();
console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
process.exit(failed ? 1 : 0);

// Inside agy.sh's container, STAGE=limits: what a person meets with Antigravity's terminal sandbox on, in
// its terminal interface. A stand-in model runs the command each prompt names, so it needs no sign-in, no
// network, and no cost.

import {existsSync, rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fakeServer} from '../helpers.mjs';
import {makeSandbox, pluginTree, run, saveKey, session} from './setup.mjs';
import {settleAgy, standInGemini} from './stand-in-gemini.mjs';
import {BRIEF} from './stand-in.mjs';
import {terminal} from './terminal.mjs';

const PROJECT = 'pc-test-sandbox';
const PLUGIN = join(homedir(), '.gemini', 'config', 'plugins', 'program-clerk');
const ANSWER = join(homedir(), '.local', 'state', 'program-clerk', 'antigravity-allowed');
const CAP_MS = 45_000;

let failed = 0;
const check = (ok, what, seen = '') => {
  if (!ok) ++failed;
  console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
};

const tree = join(pluginTree(process.env.REF), 'plugins', 'program-clerk');
// Its sign-in has no place here.
rmSync(join(tree, 'mcp_config.json'));
console.log('agy:', run('agy', ['--version']));
console.log(run('agy', ['plugin', 'install', tree]));
saveKey('fake-key');
const cwd = makeSandbox(PROJECT);
const api = await fakeServer({
  'GET /system/resume-brief': BRIEF,
  'POST /notes/query': {body: {items: [], total: 0}}
});
const model = await standInGemini();
const env = {
  ...model.env,
  PROGRAM_CLERK_URL: api.base,
  TERM: 'xterm-256color',
  LANG: 'C.UTF-8'
};

const shell = (command, more) => ({
  name: 'run_command',
  args: {CommandLine: command, WaitMsBeforeAsync: 10_000, toolSummary: 'Stage step', ...more}
});
const OUTSIDE = {BypassSandbox: true};
const scriptAt = name => `node "${join(PLUGIN, 'scripts', `${name}.mjs`)}"`;
const queue = `${scriptAt('queue')} list ${PROJECT}`;
const who = `${scriptAt('handoff')} who`;
const helper = prompt => ({
  name: 'invoke_subagent',
  args: {TypeName: 'self', Role: 'Stage helper', Prompt: prompt, Workspace: 'inherit'}
});
for (const [step, call] of Object.entries({
  reach: shell(
    'ls ~/.local/state 2>&1; touch /tmp/x && echo temp; touch ~/.cache/x && echo cache; cat /proc/1/comm'
  ),
  queue: shell(queue),
  bypassed: shell(queue, OUTSIDE),
  who: shell(who),
  mine: shell(who),
  redirect: shell(`${queue} > /tmp/list.txt`),
  helper: helper('go who')
}))
  model.steps.set(step, call);

const tui = terminal();
const QUESTION = /> 1\. Yes/;
const OURS = /Let Program Clerk's scripts run/;
const WAITING = /needs approval/;

/** Runs a step in the terminal; answers each question with `key`, and says which were ours. */
const go = async (step, {key = 'Enter', until = step} = {}) => {
  model.outputs.delete(until);
  await tui.enter(`go ${step}`);
  const started = Date.now();
  const questions = [];
  while (!model.outputs.has(until) && Date.now() - started < CAP_MS) {
    await sleep(300);
    const now = tui.screen();
    if (WAITING.test(now)) tui.press('C-k');
    else if (QUESTION.test(now)) {
      questions.push(OURS.test(now) ? 'ours' : "Antigravity's");
      if (OURS.test(now))
        console.log(now.split(/\r?\n/).slice(-16).join('\n').replace(/^/gm, '    '));
      tui.press(key);
      // A No ends the turn, so no output comes.
      if (key === 'Escape') break;
    } else continue;
    await sleep(1500);
  }
  await sleep(1500);
  return {questions, out: model.outputs.get(until) ?? '', seen: tui.screen()};
};

const BOXED = {enableTerminalSandbox: true, toolPermission: 'proceed-in-sandbox'};
const open = async (more = BOXED, flags = []) => {
  settleAgy(cwd, more);
  tui.start(['agy', ...model.flags, ...flags], {cwd, env});
  await sleep(10_000);
};

const headless = async (flags = [], more = BOXED) => {
  settleAgy(cwd, more);
  model.outputs.delete('queue');
  await session(['-p', 'go queue', ...model.flags, ...flags], {
    cwd,
    command: 'agy',
    env,
    cap: 40_000
  });
  return model.outputs.get('queue') ?? '';
};
const ran = out => out.includes('0 items');
const holderIn = out => /^holder: (\S+)/m.exec(out)?.[1];

console.log('\n== with no one to ask');
check(!ran(await headless()), 'a headless run reaches no server');
check(ran(await headless(['--dangerously-skip-permissions'], {})), 'one that asks nothing does');
await open({}, ['--dangerously-skip-permissions']);
let r = await go('queue');
check(ran(r.out) && r.questions.length === 0, 'in the terminal too', r.out + r.seen);
tui.stop();
await open({toolPermission: 'always-proceed'});
r = await go('queue');
check(ran(r.out) && r.questions.length === 0, 'and where the settings say so', r.out + r.seen);
tui.stop();
check(!existsSync(ANSWER), 'none is taken for a Yes');

console.log("\n== the sandbox's reach");
await open();
r = await go('reach');
check(
  r.questions.length === 0 && /cannot access/.test(r.out) && !/^node/m.test(r.out),
  'a command runs unasked, the state folder and the other processes out of sight',
  r.out + r.seen
);
check(
  /temp/.test(r.out) && /cache/.test(r.out),
  'and writes in the temp folder and the cache',
  r.out
);
const given = JSON.stringify(model.requests.at(-1).contents);
check(given.includes('[pc] lease:'), "the start's lines reach the model");

console.log('\n== a No');
r = await go('queue', {key: 'Escape'});
check(
  r.questions.join() === 'ours' && !ran(r.out),
  'one question, ours',
  r.questions.join() + r.seen
);
r = await go('queue');
check(
  r.questions.length === 0 &&
    r.out.includes("Antigravity's sandbox keeps this command") &&
    r.out.includes('`BypassSandbox`') &&
    !r.out.includes('no key'),
  'asked again, the script says what held it, and how to run it',
  r.out
);
r = await go('bypassed');
check(
  ran(r.out) && r.questions.join() === "Antigravity's" && !existsSync(ANSWER),
  "on Antigravity's own question, which is no Yes to ours",
  r.questions.join() + r.out
);
tui.stop();

console.log('\n== a Yes');
await open();
r = await go('queue');
check(
  ran(r.out) && r.questions.join() === 'ours',
  'one question, ours',
  r.questions.join() + r.out
);
check(existsSync(ANSWER), 'the Yes is kept');
r = await go('mine');
const mine = holderIn(r.out);
check(Boolean(mine) && r.questions.length === 0, 'another script: no question', r.out + r.seen);
r = await go('helper', {until: 'who'});
check(
  Boolean(mine) && holderIn(r.out) === mine && r.questions.length === 0,
  "one in an agent: none, and it names the person's session",
  `${mine} against ${r.out}${r.seen}`
);
r = await go('redirect');
check(r.questions.length === 0 && !ran(r.out), 'one with a redirect stays in the sandbox', r.out);
tui.stop();
check(ran(await headless()), 'a headless run takes the Yes given before');
rmSync(ANSWER);
check(!ran(await headless()), 'and none once it is removed');

model.close();
await api.close();
console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
process.exit(failed ? 1 : 0);

// Inside agy.sh's container, STAGE=limits: what a person meets with Antigravity's terminal sandbox on, in
// its terminal interface. A stand-in model runs the command each prompt names, so it needs no sign-in, no
// network, and no cost.

import {rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fakeServer} from '../helpers.mjs';
import {makeSandbox, pluginTree, run, saveKey} from './setup.mjs';
import {settleAgy, standInGemini} from './stand-in-gemini.mjs';
import {BRIEF} from './stand-in.mjs';
import {terminal} from './terminal.mjs';

const PROJECT = 'pc-test-sandbox';
const PLUGIN = join(homedir(), '.gemini', 'config', 'plugins', 'program-clerk');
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
settleAgy(cwd, {enableTerminalSandbox: true, toolPermission: 'proceed-in-sandbox'});

const shell = (command, more) => ({
  name: 'run_command',
  args: {CommandLine: command, WaitMsBeforeAsync: 10_000, toolSummary: 'Stage step', ...more}
});
const OUTSIDE = {BypassSandbox: true};
const who = `node "${join(PLUGIN, 'scripts', 'handoff.mjs')}" who`;
const queue = `node "${join(PLUGIN, 'scripts', 'queue.mjs')}" list ${PROJECT}`;
for (const [step, call] of Object.entries({
  reach: shell(
    'ls ~/.local/state 2>&1; touch /tmp/x && echo temp; touch ~/.cache/x && echo cache; cat /proc/1/comm'
  ),
  held: shell(queue),
  outside: shell(queue, OUTSIDE),
  mine: shell(who, OUTSIDE),
  agents: shell(who, OUTSIDE),
  helper: {
    name: 'invoke_subagent',
    args: {TypeName: 'self', Role: 'Stage helper', Prompt: 'go agents', Workspace: 'inherit'}
  },
  edit: {name: 'write_file', args: {Path: join(cwd, 'a.txt'), Content: 'hi'}}
}))
  model.steps.set(step, call);

const tui = terminal();
const QUESTION = /> 1\. Yes/;
const WAITING = /needs approval/;

/** Runs a step in the terminal, a Yes to each question, and gives the questions and the last call's output. */
const go = async (step, {until = step} = {}) => {
  model.outputs.delete(until);
  await tui.enter(`go ${step}`);
  const started = Date.now();
  const questions = [];
  while (!model.outputs.has(until) && Date.now() - started < CAP_MS) {
    await sleep(300);
    const now = tui.screen();
    if (!QUESTION.test(now) && !WAITING.test(now)) continue;
    questions.push(now);
    tui.press(QUESTION.test(now) ? 'Enter' : 'C-k');
    await sleep(1500);
  }
  await sleep(1500);
  return {questions, out: model.outputs.get(until) ?? '', seen: tui.screen()};
};

tui.start(['agy', ...model.flags], {
  cwd,
  env: {...model.env, PROGRAM_CLERK_URL: api.base, TERM: 'xterm-256color', LANG: 'C.UTF-8'}
});
await sleep(10_000);

console.log("\n== the sandbox's reach");
let r = await go('reach');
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

console.log("\n== the plugin's scripts");
r = await go('held');
check(!r.out.includes('0 items'), 'one in the sandbox reaches no server', r.out);
console.log(r.out.trim().slice(0, 700).replace(/^/gm, '    '));
r = await go('outside');
check(r.out.includes('0 items'), 'one outside it runs', r.out + r.seen);
console.log(`  asked ${r.questions.length} times:`);
console.log((r.questions[0] ?? '').split(/\r?\n/).slice(-13).join('\n').replace(/^/gm, '    '));

console.log("\n== an agent's shell");
const holderIn = out => /holder\S*\s+(\S+)/.exec(out)?.[1];
r = await go('mine');
const mine = holderIn(r.out);
check(Boolean(mine), "a script names the session's holder", r.out);
r = await go('helper', {until: 'agents'});
check(
  Boolean(mine) && holderIn(r.out) === mine,
  "and in an agent's shell the same one",
  `${mine} against ${r.out}${r.seen}`
);
tui.stop();

model.close();
await api.close();
console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
process.exit(failed ? 1 : 0);

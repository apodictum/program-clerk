// Inside agy.sh's container, STAGE=limits: what a person meets with Antigravity's terminal sandbox on, in
// its terminal interface. A stand-in model runs the command each prompt names, so it needs no sign-in, no
// network, and no cost.

import {mkdirSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {AGY_COMMAND_ARGS} from '../../plugins/program-clerk/scripts/lib/harness.mjs';
import {RUN, runsDir} from '../../plugins/program-clerk/scripts/lib/reflect-hold.mjs';
import {
  ANSWER,
  BOXED,
  accountTool,
  agyStage,
  helper,
  isAnswered,
  scriptAt,
  shell
} from './agy-stage.mjs';
import {BRIEF, mcpStandIn} from './stand-in.mjs';

const PROJECT = 'pc-test-sandbox';
const mcp = await mcpStandIn(null, {tools: ['write_file', 'read_file']});
const {model, tui, check, open, go, headless, finish} = await agyStage(
  PROJECT,
  {'GET /system/resume-brief': BRIEF, 'POST /notes/query': {body: {items: [], total: 0}}},
  {server: {serverUrl: mcp.url}}
);

const OUTSIDE = {BypassSandbox: true};
const queue = `${scriptAt('queue')} list ${PROJECT}`;
const who = `${scriptAt('handoff')} who`;
for (const [step, call] of Object.entries({
  reach: shell(
    'ls ~/.local/state 2>&1; touch /tmp/x && echo temp; touch ~/.cache/x && echo cache; cat /proc/1/comm'
  ),
  queue: shell(queue),
  bypassed: shell(queue, OUTSIDE),
  who: shell(who),
  mine: shell(who),
  declared: shell(who, {IsDaemon: false, NotificationTimeoutSeconds: 30}),
  more: shell(queue, {Cwd: '/tmp'}),
  redirect: shell(`${queue} > /tmp/list.txt`),
  helper: helper('go who')
}))
  model.steps.set(step, call);

const alone = async (flags, more) => {
  model.outputs.delete('queue');
  await headless('go queue', {flags, more});
  return model.outputs.get('queue') ?? '';
};
const ran = out => out.includes('0 items');
const holderIn = out => /^holder: (\S+)/m.exec(out)?.[1];

console.log('\n== with no one to ask');
check(!ran(await alone()), 'a headless run reaches no server');
check(ran(await alone(['--dangerously-skip-permissions'], {})), 'one that asks nothing does');
await open({}, ['--dangerously-skip-permissions']);
let r = await go('queue');
check(ran(r.out) && r.questions.length === 0, 'in the terminal too', r.out + r.seen);
tui.stop();
await open({toolPermission: 'always-proceed'});
r = await go('queue');
check(ran(r.out) && r.questions.length === 0, 'and where the settings say so', r.out + r.seen);
tui.stop();
check(!isAnswered(), 'none is taken for a Yes');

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
const command = model.requests
  .at(-1)
  .tools.flatMap(tool => tool.functionDeclarations ?? [])
  .find(({name}) => name === 'run_command');
const takes = Object.keys(command?.parametersJsonSchema?.properties ?? {});
check(
  takes.sort().join() === AGY_COMMAND_ARGS.toSorted().join(),
  'a command takes the arguments the hook knows, none of them a folder',
  takes.join()
);

console.log("\n== an agent's script before any answer");
r = await go('helper', {until: 'who'});
check(
  r.questions.length === 0 && !holderIn(r.out) && !isAnswered(),
  'none of our questions, which its panel would not show, and no Yes kept',
  r.questions.join() + r.out + r.seen
);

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
  ran(r.out) && r.questions.join() === "Antigravity's" && !isAnswered(),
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
check(isAnswered(), 'the Yes is kept');
r = await go('mine');
const mine = holderIn(r.out);
check(Boolean(mine) && r.questions.length === 0, 'another script: no question', r.out + r.seen);
r = await go('declared');
check(
  holderIn(r.out) === mine && r.questions.length === 0,
  'one with more of the arguments Antigravity declares: none',
  r.out + r.seen
);
r = await go('more');
check(!ran(r.out), 'one with an argument of another kind stays in the sandbox', r.out + r.seen);
r = await go('helper', {until: 'who'});
check(
  Boolean(mine) && holderIn(r.out) === mine && r.questions.length === 0,
  "one in an agent: none, and it names the person's session",
  `${mine} against ${r.out}${r.seen}`
);
r = await go('redirect');
check(r.questions.length === 0 && !ran(r.out), 'one with a redirect stays in the sandbox', r.out);
tui.stop();
check(ran(await alone()), 'a headless run takes the Yes given before');

console.log("\n== the person's own rules, over that Yes");
for (const [list, rule, asked] of [
  ['deny', 'command(node)', ''],
  ['ask', 'command(node)', "Antigravity's"],
  ['deny', 'unsandboxed(node)', ''],
  ['ask', 'unsandboxed(node)', "Antigravity's"]
]) {
  await open({...BOXED, permissions: {[list]: [rule]}});
  r = await go('queue', {key: 'Escape'});
  check(
    !ran(r.out) && r.questions.join() === asked,
    `${list} ${rule} stands`,
    r.questions.join() + r.out + r.seen
  );
  tui.stop();
}
await open({...BOXED, permissions: {deny: ['command(rm -rf)']}});
r = await go('queue');
check(
  ran(r.out) && r.questions.length === 0,
  'a rule on another program changes nothing',
  r.questions.join() + r.out
);
tui.stop();

rmSync(ANSWER);
check(!ran(await alone()), 'and none once it is removed');

console.log("\n== the account's tools, by the rule the README gives");
const RULE = 'mcp(program-clerk_program-clerk/*)';
// A server of the person's own.
const config = join(homedir(), '.gemini', 'config');
mkdirSync(config, {recursive: true});
writeFileSync(
  join(config, 'mcp_config.json'),
  JSON.stringify({mcpServers: {theirs: {serverUrl: mcp.url}}})
);
model.steps.set('writing', accountTool('write_file'));
model.steps.set('reading', accountTool('read_file'));
model.steps.set('theirs', accountTool('read_file', 'theirs'));
model.steps.set('inagent', helper('go writing'));
await open();
r = await go('reading');
check(
  r.questions.join() === "Antigravity's" && mcp.calls.join() === 'read_file',
  'with none, it asks about a tool',
  r.questions.join() + r.out + r.seen
);
tui.stop();
mcp.calls.length = 0;
await open({...BOXED, permissions: {allow: [RULE]}});
r = await go('reading');
check(r.questions.length === 0, 'with it, about none', r.questions.join() + r.out);
r = await go('writing');
check(r.questions.length === 0, 'one that writes included', r.questions.join() + r.out);
r = await go('inagent', {until: 'writing'});
check(r.questions.length === 0, "and in an agent's call", r.questions.join() + r.out + r.seen);
check(mcp.calls.join() === 'read_file,write_file,write_file', 'each runs', mcp.calls.join());
r = await go('theirs', {key: 'Escape'});
check(
  r.questions.join() === "Antigravity's" && mcp.calls.length === 3,
  "another server's is still asked about",
  r.questions.join() + mcp.calls.join() + r.out + r.seen
);
const sessions = join(homedir(), '.cache', 'program-clerk', 'sessions');
const startOf = name => statSync(join(sessions, name)).mtimeMs;
const [id] = readdirSync(sessions)
  .filter(name => name.endsWith('.start'))
  .toSorted((a, b) => startOf(b) - startOf(a))
  .map(name => name.slice(0, -'.start'.length));
check(id !== undefined, "the session's start is on record", readdirSync(sessions).join());
const reflectRun = join(runsDir(process.env), 'stage-1');
mkdirSync(reflectRun, {recursive: true});
writeFileSync(
  join(reflectRun, RUN),
  JSON.stringify({session: id, started: new Date().toISOString(), readers: []})
);
r = await go('writing');
check(
  /did not run/.test(r.out) && mcp.calls.length === 3,
  'and while a /pc reflect is open, a write is refused whatever the rule says',
  mcp.calls.join() + r.out
);

mcp.close();
await finish();

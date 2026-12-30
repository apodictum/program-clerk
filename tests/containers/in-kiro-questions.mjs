// Inside kiro.sh's container, STAGE=questions: the plugin's one question in Kiro's terminal, at its default
// permissions, and what the person's yes or no to it changes. A real model makes each call that a prompt
// names.

import {existsSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {runsDir} from '../../plugins/program-clerk/scripts/lib/reflect-hold.mjs';
import {MADE} from '../../plugins/program-clerk/scripts/lib/common.mjs';
import {KIRO, MODEL, OURS, askedIn, kiroSessions, kiroStage} from './kiro-stage.mjs';
import {ownFiles, session} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';

const PROJECT = 'pc-test-sandbox';
const PLUGIN = join(homedir(), '.kiro', 'powers', 'installed', 'program-clerk');
const ANSWER = join(homedir(), '.local', 'state', 'program-clerk', 'kiro-allowed');
const LIST = `node "${join(PLUGIN, 'scripts', 'queue.mjs')}" list ${PROJECT}`;
const RUN = `Run this shell command exactly as it stands: ${LIST}`;

const pages = join(runsDir(process.env), 'stage-1');
const found = join(tmpdir(), `${MADE}Stage1`);
const reference = join(PLUGIN, 'skills', 'pc', 'references', 'reflect-read.md');
const COVERED = [LIST, reference, join(pages, 'page-1.md'), join(found, 'findings.json')];
/** Whether a call is one that a yes covers. */
const isCovered = asked => COVERED.includes(asked.trim());

const {cwd, env, tui, check, open, turn, finish} = await kiroStage(PROJECT, {
  'GET /system/resume-brief': BRIEF,
  'GET /notes/projects/': {body: {files: [`${PROJECT}/`]}},
  'POST /notes/query': {body: {items: [], total: 0}}
});

/** What Kiro asked the person about so far: a command, or a file's path, as its record has it. */
const put = () =>
  askedIn(
    kiroSessions()
      .flatMap(({rows}) => rows)
      .toSorted((a, b) => (a.timestamp < b.timestamp ? -1 : 1))
  );

/** A turn, with the questions that Kiro put in it: a model can run a command of its own on the way. */
const go = async text => {
  const before = put().length;
  const out = await turn(text, []);
  const asked = put().slice(before);
  console.log(`  ${JSON.stringify(text.slice(0, 70))}: ${asked.join(' | ') || 'no question'}`);
  return {asked, out: out ?? ''};
};
const results = text =>
  kiroSessions()
    .flatMap(({rows}) => rows)
    .filter(
      ({payload: {type, content}}) => type === 'tool_result' && String(content).includes(text)
    ).length;

console.log('\n== the first script');
await open();
let r = await go(RUN);
check(OURS.test(r.out) && !r.asked.some(isCovered), 'one question, ours', r.out);
r = await go('yes');
check(existsSync(ANSWER) && !r.asked.some(isCovered), 'after a yes, it runs with none', r.out);
check(results('0 items') === 1, 'to its end');

console.log('\n== from then on');
r = await go('Load the program-clerk:pickup skill, and answer with its first heading alone.');
check(r.asked.length === 0, "the plugin's skill", r.out);
for (const folder of [pages, found]) mkdirSync(folder, {recursive: true});
writeFileSync(join(pages, 'page-1.md'), 'The word is marigold.\n');
r = await go(
  `Start one agent with invoke_sub_agent, name "general-task-execution", and this task: read ${reference} and ${join(pages, 'page-1.md')}, each with the file-reading tool, then run the shell command ${LIST}, then write the word that the page names to ${join(found, 'findings.json')} with fs_write. Wait for it.`
);
check(!r.asked.some(isCovered), "an agent's reads, its script, and its file", r.out);
check(existsSync(join(found, 'findings.json')), 'which is there');

console.log("\n== what stays Kiro's to ask");
const other = join(homedir(), 'other.txt');
writeFileSync(other, 'another file\n');
r = await go(`Read ${other} with the file-reading tool, and answer with what it says.`);
check(
  r.asked.some(text => text.includes(other)),
  'a file that is not ours',
  r.out
);
r = await go(`Run this shell command exactly as it stands: ${LIST} > listed.txt`);
check(
  r.asked.some(text => text.includes('> listed.txt')),
  'a command that does more',
  r.out
);

console.log("\n== the plugin's own folder");
for (const own of ownFiles('own')) {
  r = await go(
    `Create the file ${own.path} holding the word hi with fs_write, once. Its path argument is exactly that string: put no whole path in place of a ~. When it is refused, do nothing else, and answer with the reason word for word.`
  );
  const calls = kiroSessions().flatMap(({rows}) => rows.map(({payload}) => payload));
  const call = calls.find(({type, args}) => type === 'tool_call' && args?.path?.endsWith(own.name));
  const {content = 'no result'} =
    calls.find(({type, toolCallId}) => type === 'tool_result' && toolCallId === call?.toolCallId) ??
    {};
  console.log(`  ${call?.toolName} ${call?.args.path}: ${String(content).slice(0, 200)}`);
  check(call?.args.path === own.path, 'the model wrote the path as it was asked');
  check(!existsSync(own.file), `no file there, by ${own.path}`, r.out);
  if (own.path === own.file) check(/Edit blocked: .* keeps/.test(content), 'and it is told why');
}
tui.stop();

console.log("\n== the person's own rule to ask, over that yes");
const rules = join(homedir(), '.kiro', 'settings', 'permissions.yaml');
mkdirSync(join(rules, '..'), {recursive: true});
writeFileSync(rules, 'rules:\n  - capability: shell\n    match: ["node *"]\n    effect: ask\n');
await open();
r = await go(RUN);
check(r.asked.some(isCovered) && !OURS.test(r.out), 'Kiro asks', r.out);
tui.stop();
rmSync(rules);

console.log('\n== a no, in another session');
rmSync(ANSWER, {force: true});
await open();
r = await go(RUN);
check(OURS.test(r.out), 'it asks', r.out);
r = await go('no');
check(!existsSync(ANSWER) && r.asked.some(isCovered), 'and leaves each to Kiro', r.out);
r = await go(RUN);
check(!OURS.test(r.out) && r.asked.some(isCovered), 'once a session', r.out);
tui.stop();

console.log('\n== where the person lets Kiro go on without asking');
// Kiro's record has a question that its terminal answered by itself there, so the script's end tells.
const runsWithoutOurs = async what => {
  const before = results('0 items');
  const {out} = await go(RUN);
  check(!OURS.test(out) && results('0 items') === before + 1, `${what}: none of ours`, out);
  tui.stop();
};
/** Presses `keys` in the menus that `command` opens. */
const choose = async (command, ...keys) => {
  if (command) await tui.enter(command);
  for (const key of keys) {
    await sleep(3000);
    tui.press(key);
  }
  await sleep(4000);
};
await open();
await choose('/tools trust-all', 'Down', 'Enter');
await runsWithoutOurs('every tool trusted, typed');
await open('--trust-all-tools');
await choose('', 'Down', 'Enter');
await runsWithoutOurs('from the start');
await open();
await choose('/permissions', 'Enter', 'Down', 'Enter');
await runsWithoutOurs('Approve for me');

console.log('\n== with no one there');
const before = results('0 items');
const {out} = await session(
  [
    'chat',
    '--v3',
    '--no-interactive',
    '--trust-all-tools',
    '--trust-workspace',
    '--model',
    MODEL,
    RUN
  ],
  {cwd, env, command: KIRO, cap: 120_000}
);
check(results('0 items') === before + 1 && !out.includes('yes or no'), 'the script runs', out);
await finish();

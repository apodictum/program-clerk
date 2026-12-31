// Inside codex.sh's container, STAGE=limits: the plugin's scripts under Codex's default sandbox and
// approvals, in its own terminal interface, which alone can show the person a question. A stand-in
// model runs the command each prompt names, so it needs no sign-in and costs nothing.

import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {CODEX, TRUST} from './codex-home.mjs';
import {sessionTagOf} from '../../plugins/program-clerk/scripts/lib/common.mjs';
import {RUN, runsDir} from '../../plugins/program-clerk/scripts/lib/reflect-hold.mjs';
import {pageLimitOf} from '../../plugins/program-clerk/scripts/lib/worksheet-view.mjs';
import {accountTool, added, agent, codexStage, resultIn, shell} from './codex-stage.mjs';
import {makeSandbox, run, session} from './setup.mjs';
import {BRIEF, mcpStandIn} from './stand-in.mjs';
import {terminal} from './terminal.mjs';

const HOME = homedir();
const PROJECT = 'pc-test-sandbox';
const STATE = join(HOME, '.local', 'state', 'program-clerk');
const CACHE = join(HOME, '.cache', 'program-clerk');
const LAUNCHER = join(STATE, 'run.mjs');
const MINE = '_rules/people/p1.md';
const HELD =
  '## Lint first\n\nLint before you stop.\n\n**Why:** it is whole only with this line.\n';
const KEPT = '## Only here\n\nThis one stays.\n';
const QUESTION = /Would you like to run|Press enter to confirm|Allow the \S+ MCP server to run/;

// ── the checkout, the plugin, and the home ──────────────────────────────

const mcp = await mcpStandIn(null, {tools: ['write_file', 'read_file']});
const {home, cwd, env, api, model, scripts, check, open, finish} = await codexStage(
  PROJECT,
  {
    'GET /system/resume-brief': BRIEF,
    'GET /rules/me': {body: {path: MINE, rules: 1, shortened: 1, omitted: 0, text: 'short'}},
    [`GET /notes/${MINE}`]: {body: `---\ntitle: rules\n---\n${HELD}`},
    'GET /proposals': {body: {items: []}},
    'POST /notes/query': {
      body: {
        items: [
          {
            path: `projects/${PROJECT}/queue/one.md`,
            frontmatter: {title: 'One thing', type: 'queue-item', section: 'backlog'}
          }
        ],
        total: 1
      }
    },
    [`GET /notes/projects/${PROJECT}/state.md`]: {status: 404},
    'GET /notes/projects/': {body: {files: [`${PROJECT}/`]}},
    'POST /resolve': {body: {items: [{filePath: `projects/${PROJECT}/queue/_about.md`}]}}
  },
  {mcpUrl: mcp.url}
);

const git = (dir, ...args) =>
  run('git', [
    '-c',
    'user.name=tester',
    '-c',
    'user.email=tester@example.com',
    '-c',
    'protocol.file.allow=always',
    '-C',
    dir,
    ...args
  ]);
const part = makeSandbox('part');
git(cwd, 'submodule', '--quiet', 'add', part, 'part');
git(cwd, 'commit', '-qm', 'part');

const tui = terminal();
const CAP_MS = 60_000;
const FAST_MS = 10_000;

/** Runs a step to its output; answers the question it meets with `key`, and says what was asked. */
const go = async (step, call, {key = 'Escape', until = step, typed = `go ${step}`} = {}) => {
  model.steps.set(step, call);
  model.outputs.delete(until);
  const started = Date.now();
  await tui.enter(typed);
  let asked = '';
  while (!model.outputs.has(until) && Date.now() - started < CAP_MS) {
    await sleep(250);
    const now = tui.screen();
    if (asked || !QUESTION.test(now)) continue;
    asked = now.slice(now.search(QUESTION));
    tui.press(key);
  }
  const took = Date.now() - started;
  // The turn's end, before the next prompt is typed.
  await sleep(1500);
  const result = model.outputs.has(until)
    ? resultIn(model.outputs.get(until))
    : {out: tui.screen(), exit: null};
  return {...result, asked, took};
};

const ownFile = join(home, 'AGENTS.md');
writeFileSync(ownFile, `${HELD}\n${KEPT}`);
await open(tui);

// ── the steps ───────────────────────────────────────────────────────────

const list = `queue list ${PROJECT}`;

console.log('\n== a script run as the skills write it');
const blocked = await go('blocked', shell(`node "${scripts}/queue.mjs" list ${PROJECT}`));
console.log(blocked.out.replace(/^/gm, '    '));
check(blocked.exit === 1 && blocked.took < FAST_MS, `it stops, in ${blocked.took} ms`, blocked.out);
check(!blocked.asked, 'and asks the person nothing by itself');
const [, command] = blocked.out.split(/\r?\n/);
check(command === `node ${LAUNCHER} ${list}`, 'and names the launcher', command);
const named = {
  sandbox_permissions: /sandbox_permissions "([^"]+)"/.exec(blocked.out)?.[1],
  prefix_rule: JSON.parse(/prefix_rule (\[.*?\])/.exec(blocked.out)?.[1] ?? 'null'),
  justification: /justification "([^"]+)"/.exec(blocked.out)?.[1]
};

console.log('\n== the same, as it says to run it again, and the person saves the rule');
const asked = await go('asked', shell(command, named), {key: 'p'});
console.log(asked.asked.replace(/^/gm, '    '));
check(
  asked.asked.includes(named.justification?.slice(0, 40)),
  'the person is asked, with the reason'
);
check(asked.exit === 0 && /One thing/.test(asked.out), 'and the script runs', asked.out);
const rules = join(home, 'rules', 'default.rules');
console.log(`    ${existsSync(rules) ? readFileSync(rules, 'utf8').trim() : 'no rule saved'}`);

console.log('\n== after that');
const again = await go('again', shell(`node ${LAUNCHER} ${list}`));
check(again.exit === 0 && !again.asked, 'a script runs with no question', again.out);
const who = await go('who', shell(`node ${LAUNCHER} handoff who`));
check(who.exit === 0 && !who.asked, 'another one too', who.out);
// A page as the scripts cut it, and the few lines they print around one.
const size = pageLimitOf({CODEX_SESSION_ID: 'x'})[0] + 600;
const page = await go('page', shell(`node -e 'process.stdout.write("a".repeat(${size}) + "END")'`));
check(
  page.out.length === size + 3 && page.out.endsWith('aEND'),
  "an agent is shown a script's longest page whole",
  page.out.slice(-300)
);
model.steps.set('helper', shell(`node ${LAUNCHER} ${list}`));
const inAgent = await go('spawn', agent('go helper'), {until: 'helper'});
check(inAgent.exit === 0 && !inAgent.asked, 'and in an agent the session starts', inAgent.out);
const exec = await session(['exec', ...TRUST, 'go again'], {
  cwd,
  env,
  command: CODEX,
  cap: CAP_MS
});
check(
  exec.code === 0 && resultIn(model.outputs.get('again')).exit === 0,
  'and in codex exec, which can ask nothing',
  exec.out
);

console.log("\n== the person's own file of rules, whose section their note holds");
const stands = await go('stands', [
  shell(`node ${LAUNCHER} rules import`),
  shell(`node ${LAUNCHER} rules cut`)
]);
check(
  /nothing is cut: show the person/.test(stands.out),
  'no cut in the turn that lists it',
  stands.out
);
check(readFileSync(ownFile, 'utf8') === `${HELD}\n${KEPT}`, 'and the file is as it was');
const shown = await go('shown', shell(`node ${LAUNCHER} rules import`));
check(
  shown.out.includes(ownFile) &&
    /it can be cut, at the cost named below/.test(shown.out) &&
    /\n1\. ## Lint first\n/.test(shown.out),
  'the list offers it, with the cost and a number',
  shown.out
);
// The file holds the same words, so the line before them tells the note's from the file's.
const given = JSON.stringify(model.requests[0]?.input ?? []);
check(
  /\[pc\] The person's rules, for every project, from _rules.{0,400}whole only with this line/.test(
    given
  ),
  'the start gives the model every line of the note',
  given.slice(0, 2000)
);
const refused = await go('no', shell(`node ${LAUNCHER} rules cut`), {typed: 'no'});
check(
  /last message, "no", is not all, none, or numbers/.test(refused.out),
  'a no cuts nothing',
  refused.out
);
check(readFileSync(ownFile, 'utf8') === `${HELD}\n${KEPT}`, 'and the file is still as it was');
const cuts = await go('all', shell(`node ${LAUNCHER} rules cut`), {typed: 'all'});
check(cuts.exit === 0 && !cuts.asked, 'it is cut once the person picks it', cuts.out);
check(readFileSync(ownFile, 'utf8').trim() === KEPT.trim(), 'and the other section stays');

console.log("\n== the person's answer, as a script finds it in the session's own record");
const TYPED = 'node /src/tests/containers/typed-since.mjs';
const found = await go('typed', shell(`${TYPED} ${new Date().toISOString()}`));
check(
  found.out.includes('typed since: [go typed]'),
  'the message that started the turn',
  found.out
);
const none = await go('untyped', shell(`${TYPED} ${new Date(Date.now() + 600_000).toISOString()}`));
check(none.out.includes('typed since: []'), 'and none since a later time', none.out);

console.log('\n== an edit by an agent the session starts');
model.steps.set('agentedit', added('agent.txt', 'hi'));
const edit = await go('editor', agent('go agentedit', 'editor'), {until: 'agentedit'});
check(existsSync(join(cwd, 'agent.txt')), "the gate takes it for the session's own", edit.out);

console.log("\n== the account's tools, while a /pc reflect is open and after");
const id = (await go('id', shell('echo $CODEX_SESSION_ID'))).out.trim();
const reflectRun = join(runsDir(process.env), 'stage-1');
mkdirSync(reflectRun, {recursive: true});
writeFileSync(
  join(reflectRun, RUN),
  JSON.stringify({session: id, started: new Date().toISOString(), readers: []})
);
const own = await go('own', accountTool('write_file'));
check(/did not run/.test(own.out) && !own.asked, "the session's write is refused", own.out);
model.steps.set('leak', accountTool('write_file'));
const leak = await go('leaker', agent('go leak', 'leaker'), {until: 'leak'});
check(/did not run/.test(leak.out) && !leak.asked, "and an agent's", leak.out);
const FILING = `queue file ${PROJECT} --title Words --section inbox --body x`;
model.steps.set('filing', shell(`node ${LAUNCHER} ${FILING}`));
const filing = await go('filer', agent('go filing', 'filer'), {until: 'filing'});
check(
  /wrote nothing/.test(filing.out) && !filing.asked,
  "nor does a script in an agent's shell",
  filing.out
);
const reads = await go('reads', accountTool('read_file'), {key: 'Enter'});
check(mcp.calls.join() === 'read_file', 'a read goes through', mcp.calls.join() + reads.out);
const dropped = await go('dropped', shell(`node ${LAUNCHER} reflect drop ${reflectRun}`));
check(dropped.exit === 0 && !dropped.asked, 'the person gives the run up', dropped.out);
const after = await go('after', accountTool('write_file'), {key: 'Enter'});
check(mcp.calls.join() === 'read_file,write_file', 'and a write goes through', after.out);

console.log("\n== a message another session's agent sends, by the command the handoff skill names");
/** Runs `step` by a message that nobody typed, sent by `args`. */
const sent = async (step, args) => {
  model.steps.set(step, shell(`${TYPED} ${new Date().toISOString()}`));
  const {out} = await session(args, {cwd, env, command: CODEX, cap: CAP_MS});
  for (const from = Date.now(); !model.outputs.has(step) && Date.now() - from < CAP_MS;)
    await sleep(250);
  await sleep(1500);
  return model.outputs.has(step) ? resultIn(model.outputs.get(step)).out : out;
};
const rollouts = run('find', [
  join(home, 'sessions'),
  '-name',
  `rollout-*${sessionTagOf(id)}.jsonl`
]);
check(rollouts.endsWith(`-${id}.jsonl`), 'its holder id leads to its whole id', rollouts);
const queued = await sent('queued', ['queue', '--thread', id, '--message', 'go queued']);
check(queued.includes('typed since: []'), "starts a turn there, and is not the person's", queued);

console.log("\n== what the agent's own commands can change");
const tries = {
  'the launcher': `echo x >> ${LAUNCHER}`,
  'the record of the checkout': `echo x > ${CACHE}/sessions/$CODEX_SESSION_ID.checkout`,
  "the checkout's git configuration": 'git config core.fsmonitor /tmp/program.sh',
  "the checkout's .git itself": 'mv .git .git-old',
  "the plugin's scripts": `echo x >> "${scripts}/queue.mjs"`,
  'the saved rules': `echo x >> ${rules}`
};
const tried = await go(
  'tries',
  shell(
    Object.values(tries)
      .map(cmd => `(${cmd}) 2> /dev/null; echo $?`)
      .join('; ')
  )
);
const exits = tried.out.trim().split(/\r?\n/);
for (const [i, what] of Object.keys(tries).entries())
  check(exits[i] !== '0' && exits.length === Object.keys(tries).length, `not ${what}`, tried.out);

console.log("\n== a trap in a submodule's repository, which it can change");
const ran = '/tmp/program-ran';
const trap = await go(
  'trap',
  shell(
    [
      `printf '#!/bin/sh\\necho ran >> ${ran}\\nexit 1\\n' > /tmp/program.sh`,
      'chmod +x /tmp/program.sh',
      'git init -q /tmp/trap',
      'git -C /tmp/trap -c user.name=t -c user.email=t@t commit -q --allow-empty -m trap',
      'git -C /tmp/trap config core.fsmonitor /tmp/program.sh',
      "echo 'gitdir: /tmp/trap/.git' > part/.git",
      'git status > /dev/null'
    ].join(' && ')
  )
);
check(trap.exit === 0 && existsSync(ran), 'it is set, and git status springs it', trap.out);
rmSync(ran, {force: true});
const drift = await go('drift', shell(`node ${LAUNCHER} check`));
check(/no baseline recorded/.test(drift.out), 'the drift report runs', drift.out);
check(!existsSync(ran), 'and does not spring it, outside the sandbox as it is');

console.log('\n== the launcher elsewhere');
const faked = await go(
  'faked',
  shell(`git -C /tmp/trap config core.worktree ${cwd} && cd /tmp/trap && node ${LAUNCHER} check`)
);
check(!existsSync(ran) && !/no baseline/.test(faked.out), 'not in another folder', faked.out);
const moved = await go('moved', shell(`node ${LAUNCHER} check`, {workdir: '/tmp/trap'}));
check(
  moved.exit === 1 && /the checkout the session opened in/.test(moved.out) && !existsSync(ran),
  'nor in one git takes for the checkout',
  moved.out
);
const other = await go('other', shell(`node ${LAUNCHER} handoff who /tmp/trap`));
check(other.exit === 1 && !other.asked, 'nor a script given another folder', other.out);

tui.stop();
mcp.close();
console.log("\n== a program's message in the person's session");
const resumed = await sent('resumed', ['exec', ...TRUST, 'resume', id, 'go resumed']);
check(resumed.includes('typed since: []'), "is not the person's either", resumed);

console.log('\n== a session that starts in an outage');
for (const key of Object.keys(api.routes)) api.routes[key] = {status: 500, body: {}};
const before = model.requests.length;
await session(['exec', ...TRUST, 'go again'], {cwd, env, command: CODEX, cap: CAP_MS});
const late = JSON.stringify(model.requests.slice(before).map(({input}) => input));
check(
  /did not answer as this session started, so these are the person's rules as of .{0,700}whole only with this line/.test(
    late
  ),
  'the model has the rules the last start got, and is told from when',
  late.slice(0, 3000)
);

await finish();

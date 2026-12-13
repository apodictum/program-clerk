// Inside codex.sh's container, STAGE=limits: the plugin's scripts under Codex's default sandbox and
// approvals, in its own terminal interface, which alone can show the person a question. A stand-in
// model runs the command each prompt names, so it needs no sign-in and costs nothing.

import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fakeServer} from '../helpers.mjs';
import {CODEX, TRUST, freshHome, getCodex, install} from './codex-home.mjs';
import {makeSandbox, pluginTree, pointMcpAt, run, saveKey, session} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';

const HOME = homedir();
const PROJECT = 'pc-test-sandbox';
const STATE = join(HOME, '.local', 'state', 'program-clerk');
const CACHE = join(HOME, '.cache', 'program-clerk');
const LAUNCHER = join(STATE, 'run.mjs');
const QUESTION = /Would you like to run|Press enter to confirm/;

// ── the checks ──────────────────────────────────────────────────────────

let failed = 0;
const check = (ok, what, seen = '') => {
  if (!ok) ++failed;
  console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
};

// ── the stand-in model ──────────────────────────────────────────────────

const answerOf = item => {
  const events = [
    ['response.created', {response: {id: 'r'}}],
    ['response.output_item.added', {output_index: 0, item}],
    ['response.output_item.done', {output_index: 0, item}],
    [
      'response.completed',
      {
        response: {
          id: 'r',
          status: 'completed',
          output: [item],
          usage: {
            input_tokens: 1,
            input_tokens_details: {cached_tokens: 0},
            output_tokens: 1,
            output_tokens_details: {reasoning_tokens: 0},
            total_tokens: 2
          }
        }
      }
    ]
  ];
  return events
    .map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({type, ...data})}\n\n`)
    .join('');
};

const say = text => ({
  type: 'message',
  role: 'assistant',
  content: [{type: 'output_text', text, annotations: []}]
});

/** Answers `go <step>` with the step's call, and the call's output by ending the turn. */
const standInModel = async () => {
  const steps = new Map();
  const outputs = new Map();
  let calls = 0;
  const next = input => {
    const texts = input.map(item => JSON.stringify(item.content ?? item.message ?? ''));
    const at = texts.findLastIndex(text => /go \w+/.test(text));
    const step = at < 0 ? undefined : /go (\w+)/.exec(texts[at])[1];
    if (!steps.has(step)) return say('ok');
    const output = input.slice(at + 1).findLast(item => /_call_output$/.test(item.type));
    const text = output && JSON.stringify(output.output);
    // The first call of a session can come before Codex has its tools ready.
    if (!text || text.includes('is not a function')) return steps.get(step);
    outputs.set(step, output.output);
    return say(`finished ${step}`);
  };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method !== 'POST') {
      res.end('{"data":[],"models":[]}');
      return;
    }
    ++calls;
    const item = {...next(JSON.parse(body).input ?? []), id: `i${calls}`, call_id: `c${calls}`};
    res.writeHead(200, {'content-type': 'text/event-stream'}).end(answerOf(item));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}/v1`,
    steps,
    outputs,
    close: () => server.close()
  };
};

const shell = (cmd, more = {}) => ({
  type: 'custom_tool_call',
  status: 'completed',
  name: 'exec',
  input: `const r = await tools.exec_command(${JSON.stringify({cmd, yield_time_ms: 60_000, ...more})});\ntext(JSON.stringify({out: r.output, exit: r.exit_code}));`
});

const agent = (message, task_name = 'helper') => ({
  type: 'function_call',
  namespace: 'collaboration',
  name: 'spawn_agent',
  arguments: JSON.stringify({task_name, message, fork_turns: 'none'})
});

const added = (path, text) => ({
  type: 'custom_tool_call',
  status: 'completed',
  name: 'exec',
  input: `text(JSON.stringify({out: await tools.apply_patch(${JSON.stringify(`*** Begin Patch\n*** Add File: ${path}\n+${text}\n*** End Patch`)}), exit: 0}));`
});

// The call's own `{out, exit}`, out of the text Codex wraps it in.
const resultIn = output => {
  for (const part of Array.isArray(output) ? output : [{text: output}]) {
    const text = part?.text ?? '';
    if (text.startsWith('{"out":')) return JSON.parse(text);
  }
  return {out: JSON.stringify(output), exit: null};
};

// ── Codex's terminal ────────────────────────────────────────────────────

const tmux = (...args) => execFileSync('tmux', ['-L', 'limits', ...args], {encoding: 'utf8'});

const screen = () =>
  tmux('capture-pane', '-p', '-t', 't')
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(Boolean)
    .join('\n');

// ── the checkout, the plugin, and the home ──────────────────────────────

getCodex();
const tree = pluginTree(process.env.REF);
const api = await fakeServer({
  'GET /system/resume-brief': BRIEF,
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
  [`GET /notes/projects/${PROJECT}/state.md`]: {status: 404}
});
pointMcpAt(tree, `${api.base}/mcp`);
saveKey('fake-key');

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
const cwd = makeSandbox(PROJECT);
const part = makeSandbox('part');
git(cwd, 'submodule', '--quiet', 'add', part, 'part');
git(cwd, 'commit', '-qm', 'part');

const model = await standInModel();
const home = freshHome('limits');
install(home, tree, 'program-clerk@program-clerk');
const plugins = readFileSync(join(home, 'config.toml'), 'utf8');
writeFileSync(
  join(home, 'config.toml'),
  `model = "gpt-6-sol"
model_provider = "stub"
${plugins}
[model_providers.stub]
name = "stub"
base_url = "${model.base}"
wire_api = "responses"
env_key = "STUB_KEY"
[projects."${cwd}"]
trust_level = "trusted"
`
);
const env = {
  CODEX_HOME: home,
  STUB_KEY: 'x',
  PROGRAM_CLERK_URL: api.base,
  TERM: 'xterm-256color'
};
const scripts = dirname(
  run('find', [join(home, 'plugins'), '-path', '*/scripts/queue.mjs']).split(/\r?\n/)[0]
);

const CAP_MS = 60_000;
const FAST_MS = 10_000;

/** Runs a step to its output; answers the question it meets with `key`, and says what was asked. */
const go = async (step, call, {key = 'Escape', until = step} = {}) => {
  model.steps.set(step, call);
  model.outputs.delete(until);
  const started = Date.now();
  tmux('send-keys', '-t', 't', '-l', `go ${step}`);
  await sleep(500);
  tmux('send-keys', '-t', 't', 'Enter');
  let asked = '';
  while (!model.outputs.has(until) && Date.now() - started < CAP_MS) {
    await sleep(250);
    const now = screen();
    if (asked || !QUESTION.test(now)) continue;
    asked = now.slice(now.search(/Would you like/));
    tmux('send-keys', '-t', 't', key);
  }
  const took = Date.now() - started;
  // The turn's end, before the next prompt is typed.
  await sleep(1500);
  const result = model.outputs.has(until)
    ? resultIn(model.outputs.get(until))
    : {out: screen(), exit: null};
  return {...result, asked, took};
};

tmux(
  ...['new-session', '-d', '-s', 't', '-x', '160', '-y', '50', '-c', cwd, 'env'],
  ...Object.entries(env).map(([name, value]) => `${name}=${value}`),
  ...[CODEX, ...TRUST]
);
await sleep(6000);
tmux('send-keys', '-t', 't', 'Escape');
await sleep(500);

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

console.log('\n== an edit by an agent the session starts');
model.steps.set('agentedit', added('agent.txt', 'hi'));
const edit = await go('editor', agent('go agentedit', 'editor'), {until: 'agentedit'});
check(existsSync(join(cwd, 'agent.txt')), "the gate takes it for the session's own", edit.out);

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

tmux('kill-server');
model.close();
await api.close();
console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
process.exit(failed ? 1 : 0);

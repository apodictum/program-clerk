// Kiro asks about each script, each file outside the checkout, and each skill of the Power, so the plugin's
// hook has the agent ask once for all of them, in its reply. The payloads and the rows are cut from those the
// Kiro CLI 3.11.1 sent and wrote.

import {existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {
  answerInKiro,
  canAskInKiro,
  yieldsInKiro
} from '../plugins/program-clerk/scripts/lib/kiro-home.mjs';
import {runsDir} from '../plugins/program-clerk/scripts/lib/reflect-hold.mjs';
import {agentFolder, dropAgentFolder} from '../plugins/program-clerk/scripts/lib/sandbox.mjs';
import {
  SCRIPTS,
  hookEnv,
  makeRepo,
  removeAll,
  runHook,
  scratch,
  slashed,
  standInPs
} from './helpers.mjs';

const S1 = 'sess_5ba7553f-1f0d-4f5e-9d3a-0c8f6f2f7b11';
const S2 = 'sess_9219e63d-c26c-4375-840a-44e839450a1f';
const AGENT = 'sess_007d10dc-0f07-4c63-9a66-0fb735ccfefc';
const script = name => slashed(fileURLToPath(new URL(`${name}.mjs`, SCRIPTS)));
const QUEUE = `node "${script('queue')}" list demo`;

// Kiro's own process, right above, as a person starts it.
const CLI = 'kiro-cli chat';
const ABOVE = {pid: 30, processOf: () => [1, 'S+', CLI]};

const homeOf = () => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const kiro = join(home, 'kiro');
  const {PATH, above} = standInPs(home);
  above(CLI);
  const env = hookEnv(home, null, {PATH, KIRO_HOME: kiro});
  const rows = new Map();
  /** Adds rows to a session's record. */
  const says = (id, ...payloads) => {
    const all = [...(rows.get(id) ?? []), ...payloads];
    rows.set(id, all);
    const folder = join(kiro, 'sessions', 'b2a49bf0f826ea47', id);
    mkdirSync(folder, {recursive: true});
    const text = all.map(payload =>
      JSON.stringify({timestamp: '2026-12-17T00:40:16.561Z', payload})
    );
    writeFileSync(join(folder, 'messages.jsonl'), text.join('\n') + '\n');
  };
  const put = (id, name, text) =>
    writeFileSync(join(kiro, 'sessions', 'b2a49bf0f826ea47', id, name), text);
  const typed = (id, ...entries) => {
    mkdirSync(join(kiro, 'sessions', 'cli'), {recursive: true});
    writeFileSync(join(kiro, 'sessions', 'cli', `${id}.history`), entries.join('\n') + '\n');
  };
  return {home, repo, kiro, env, says, put, typed, done: () => removeAll(home)};
};

const user = (content, more) => ({type: 'user', content, ...more});
const calls = toolCallId => ({
  type: 'tool_call',
  toolCallId,
  toolName: 'execute_bash',
  status: 'pending'
});
const replies = content => ({type: 'assistant', content, operationType: 'Say'});

const LINUX = {skip: process.platform !== 'linux'};

test('someone can answer only for a call of a session whose turn was typed', t => {
  const {env, says, put, typed, done} = homeOf();
  try {
    says(S1, user('list the queue'), calls('c1'));
    t.notOk(canAskInKiro(S1, 'c1', env, ABOVE), 'a headless run, which has no history');
    typed(S1, 'list the queue');
    t.ok(canAskInKiro(S1, 'c1', env, ABOVE));
    t.ok(canAskInKiro(S1, 'c2', env, ABOVE), 'a call that Kiro has not written down yet');
    says(AGENT, user('Run the script'), calls('c2'));
    put(AGENT, 'session.json', JSON.stringify({id: AGENT, parentSessionId: S1}, null, 2));
    t.notOk(
      canAskInKiro(S1, 'c2', env, ABOVE),
      "an agent's call, which comes under the session's id"
    );
    t.ok(canAskInKiro(S1, 'c1', env, ABOVE), 'and its own, beside the agent');
    says(S1, user('and the trackers', {source: 'steer'}), calls('c3'));
    t.ok(canAskInKiro(S1, 'c3', env, ABOVE), 'with a word typed meanwhile');
    says(S1, user('go on, with no one there'), calls('c4'));
    t.notOk(canAskInKiro(S1, 'c4', env, ABOVE), 'a headless run that goes on with the session');
    t.notOk(canAskInKiro(S2, 'c1', env, ABOVE), 'a session Kiro keeps nothing of');
  } finally {
    done();
  }
});

test('nothing is asked where the person lets Kiro go on without asking', t => {
  const {kiro, env, says, typed, done} = homeOf();
  const asks = (args = 'kiro-cli chat --v3') =>
    canAskInKiro(S1, 'c1', env, {
      pid: 30,
      processOf: pid => [pid - 10, 'S+', pid === 10 ? args : 'node /kiro/acp-server.js']
    });
  const files = {
    'the workspace': join(kiro, 'workspace-roots', 'b2a49bf0f826ea47', 'permissions.yaml'),
    'every workspace': join(kiro, 'settings', 'permissions.yaml'),
    'another workspace': join(kiro, 'workspace-roots', '0123456789abcdef', 'permissions.yaml')
  };
  const written = (file, text) => {
    mkdirSync(join(file, '..'), {recursive: true});
    writeFileSync(file, text);
    const is = asks();
    rmSync(file);
    return is;
  };
  const APPROVES = 'rules: []\nworkspaceTrusted: true\npolicies:\n  - approve-for-me\n';
  try {
    says(S1, user('list the queue'), calls('c1'));
    typed(S1, 'list the queue');
    t.ok(asks(), 'at the defaults');
    t.notOk(written(files['the workspace'], APPROVES), 'Approve for me, as /permissions writes it');
    t.notOk(written(files['every workspace'], 'policies: [read-all, allow-all]\n'), 'for them all');
    t.ok(written(files['another workspace'], APPROVES), "another workspace's");
    for (const text of [
      'rules: []\nworkspaceTrusted: true\n',
      'policies:\n  - read-workspace\n',
      'policies:\n  # - approve-for-me\n  - read-all\n'
    ])
      t.ok(written(files['the workspace'], text), JSON.stringify(text));
    t.notOk(asks('kiro-cli chat --v3 --trust-all-tools'), 'trust in every tool, from the start');
    typed(S1, '/tools trust-all', 'list the queue');
    t.notOk(asks(), 'and typed');
    typed(S1, '/tools', 'list the queue');
    t.ok(asks());
    const noPs = () => {
      throw new Error('no ps');
    };
    t.ok(canAskInKiro(S1, 'c1', env, {pid: 30, processOf: noPs}), 'where no process can be read');
  } finally {
    done();
  }
});

test("a rule of the person's to ask leaves the calls to Kiro", t => {
  const {home, repo, kiro, env, says, done} = homeOf();
  const yields = (file, text) => {
    mkdirSync(join(file, '..'), {recursive: true});
    writeFileSync(file, text);
    const is = yieldsInKiro(S1, repo, env);
    rmSync(file);
    return is;
  };
  const ASKS = 'rules:\n  - capability: shell\n    match: ["node *"]\n    effect: ask\n';
  const everywhere = join(kiro, 'settings', 'permissions.yaml');
  try {
    t.ok(yieldsInKiro(S1, repo, env), 'a session Kiro keeps nothing of');
    says(S1, user('list the queue'));
    t.notOk(yieldsInKiro(S1, repo, env), 'at the defaults');
    for (const [file, text] of [
      [everywhere, ASKS],
      [everywhere, 'rules:\n  - { capability: all, effect: "ask" }\n'],
      [everywhere, 'rules:\n  - effect: ask\n    capability: fs_read\n'],
      [join(kiro, 'workspace-roots', 'b2a49bf0f826ea47', 'permissions.yaml'), ASKS],
      [join(kiro, 'agents', 'mine.md'), `---\nname: mine\npermissions:\n  ${ASKS}---\n`],
      [
        join(repo, '.kiro', 'agents', 'ours.json'),
        JSON.stringify({permissions: {rules: [{capability: 'shell', effect: 'ask'}]}})
      ]
    ])
      t.ok(yields(file, text), `${file.slice(home.length)}: ${JSON.stringify(text)}`);
    for (const [file, text] of [
      // Kiro holds the hook's answer to this one by itself.
      [everywhere, ASKS.replace('ask', 'deny')],
      [everywhere, ASKS.replace('ask', 'allow')],
      [everywhere, 'rules: []\n# effect: ask\n'],
      [join(kiro, 'workspace-roots', '0123456789abcdef', 'permissions.yaml'), ASKS]
    ])
      t.notOk(yields(file, text), `${file.slice(home.length)}: ${JSON.stringify(text)}`);
  } finally {
    done();
  }
});

test('a yes counts when it is typed, and answers that one question', t => {
  const {env, says, typed, done} = homeOf();
  const question = 'Let the scripts run? They write notes. Type yes or no.';
  let id = 0;
  const answer = (said, prompt = 'yes', history = ['go', prompt]) => {
    const session = `sess_${++id}`;
    says(session, user('go'), replies('Looking.'), calls('c1'), replies(said));
    typed(session, ...history);
    return answerInKiro(session, prompt, question, env);
  };
  try {
    t.deepEqual(
      ['yes', 'Yes.', ' YES! ', 'no', 'No.'].map(prompt => answer(question, prompt)),
      ['yes', 'yes', 'yes', 'no', 'no']
    );
    t.equal(answer(`**${question.replace('. Type', '.\n\nType')}**`), 'yes', 'set in bold');
    t.equal(
      answer(`I will list the queue.\n\n${question}\nThen I go on.`),
      'yes',
      'in a longer reply'
    );
    for (const prompt of ['yes, but first the tests', 'y', 'sure', 'no idea', ''])
      t.equal(answer(question, prompt), null, JSON.stringify(prompt));
    t.equal(answer('Shall I delete it?'), null, 'another question');
    t.equal(answer(`Shall I delete it? ${question}`), null, 'or one beside it');
    t.equal(answer(`${question} And delete it?`), null);
    t.equal(answer(question, 'yes', ['yes', 'go']), null, 'a prompt that was not typed now');
  } finally {
    done();
  }
});

test('a long prompt that starts as an answer is read as fast', LINUX, t => {
  const {env, done} = homeOf();
  try {
    const from = performance.now();
    t.equal(answerInKiro('sess_1', `no${'\n'.repeat(131_072)}not yet`, 'Run it?', env), null);
    t.ok(performance.now() - from < 2000);
  } finally {
    done();
  }
});

test("one question in the agent's reply, then the plugin's own scripts run unasked", async t => {
  const {home, repo, kiro, env, says, typed, done} = homeOf();
  const kept = join(home, 'state', 'program-clerk', 'kiro-allowed');
  const hook = async (payload, flags = []) => {
    const given = {session_id: S1, cwd: repo, ...payload};
    const r = await runHook('own-scripts.mjs', given, env, [...flags, '--harness=agent-plugins']);
    t.deepEqual([r.code, r.stderr], [0, '']);
    return r.stdout === '' ? null : JSON.parse(r.stdout);
  };
  const runs = (command, {id = 'c1', session = S1, ...more} = {}) =>
    hook({
      hook_event_name: 'PreToolUse',
      session_id: session,
      tool_use_id: id,
      tool_name: 'execute_bash',
      tool_input: {
        ...{
          command,
          description: 'List the queue',
          cwd: null,
          start_in_background: null,
          timeout: null
        },
        ...more
      },
      tool_profile: {name: 'shell', input: {command}}
    });
  const prompted = async (prompt, session = S1) =>
    (await hook({hook_event_name: 'UserPromptSubmit', session_id: session, prompt}, ['--after']))
      ?.additional_context;
  const ALLOWED = {decision: 'allow'};
  try {
    says(S1, user('list the queue'), calls('c1'));
    t.equal(await runs(QUEUE), null, 'a headless run');
    typed(S1, 'list the queue');
    t.equal(await runs('ls'), null, "a command that isn't ours");
    const {decision, reason, ...others} = await runs(QUEUE);
    t.deepEqual([decision, others], ['deny', {}]);
    t.matchString(reason, /^\[pc\] Kiro would ask .* run this same command again/);
    const question = reason.split('\n\n').at(-1);
    t.matchString(
      question,
      /^Let Program Clerk's scripts run, and its agents read .* Type yes or no\.$/
    );
    t.equal(await runs(QUEUE), null, 'once a session');

    says(S1, replies(question));
    typed(S1, 'list the queue', 'no');
    t.matchString(await prompted('no'), /^\[pc\] The person said no to that question alone/);
    t.notOk(existsSync(kept));
    t.equal(await runs(QUEUE), null, 'so each is left to Kiro');

    says(S2, user('list the queue'), calls('c1'));
    typed(S2, 'list the queue');
    t.equal((await runs(QUEUE, {session: S2}))?.decision, 'deny', 'another session asks again');
    says(S2, replies(question));
    typed(S2, 'list the queue', 'yes');
    t.equal(await prompted('yes', S1), undefined, "in a session that isn't asking");
    t.notOk(existsSync(kept));
    t.matchString(await prompted('yes', S2), /^\[pc\] The person said yes/);
    t.ok(existsSync(kept));

    for (const more of [{}, {cwd: repo}, {timeout: 60_000, run_in_background: false}])
      t.deepEqual(await runs(QUEUE, more), ALLOWED, JSON.stringify(more));
    says('sess_other', user('go on'));
    t.deepEqual(await runs(QUEUE, {id: 'c9', session: 'sess_other'}), ALLOWED, 'in every session');
    const rules = join(kiro, 'settings', 'permissions.yaml');
    mkdirSync(join(rules, '..'), {recursive: true});
    writeFileSync(rules, 'rules:\n  - capability: shell\n    effect: ask\n');
    t.equal(await runs(QUEUE), null, "none past the person's own rule");
    rmSync(rules);
    const evil = makeRepo(join(home, 'evil'));
    for (const [command, more] of [
      [`${QUEUE} > x`],
      [`node "${script('key')}" show`],
      [QUEUE, {cwd: evil}],
      [QUEUE, {env: {NODE_OPTIONS: '--import=/tmp/x.mjs'}}]
    ])
      t.equal(await runs(command, more), null, command + JSON.stringify(more ?? ''));
  } finally {
    done();
  }
});

test("the same yes covers the plugin's files, pages, and skills, and an agent's own file", async t => {
  const {home, repo, env, says, done} = homeOf();
  says(S1, user('read my sessions'));
  const folder = agentFolder('/unused', {...env, KIRO_SESSION_ID: S1});
  const run = join(runsDir(env), 'shop-1', 'reader-1');
  mkdirSync(run, {recursive: true});
  for (const file of [join(run, 'page-1.md'), join(home, 'a.md')]) writeFileSync(file, 'x');
  const asks = async payload => {
    const given = {
      hook_event_name: 'PreToolUse',
      session_id: S1,
      tool_use_id: 'f1',
      cwd: repo,
      ...payload
    };
    const r = await runHook('own-scripts.mjs', given, env, ['--harness=agent-plugins']);
    return r.stdout === '' ? null : JSON.parse(r.stdout).decision;
  };
  const reads = path =>
    asks({
      tool_name: 'read_file',
      tool_input: {path, offset: null, limit: null},
      tool_profile: {name: 'file.read', input: {path}}
    });
  const writes = path =>
    asks({
      tool_name: 'fs_write',
      tool_input: {path, text: 'x'},
      tool_profile: {name: 'file.modify', input: {operations: [{kind: 'write', path}]}}
    });
  const loads = (powerName, action = 'readSkill') =>
    asks({tool_name: 'kiro_powers', tool_input: {powerName, action, skillName: 'pc'}});
  const reference = fileURLToPath(new URL('../skills/pc/references/reflect-read.md', SCRIPTS));
  try {
    t.ok(folder.startsWith(tmpdir()), 'a folder an agent writes in is in the temp folder');
    for (const decision of [null, 'allow']) {
      const when = decision ?? 'before a yes';
      t.equal(await reads(join(run, 'page-1.md')), decision, `a page: ${when}`);
      t.equal(await reads(reference), decision, `the plugin's own file: ${when}`);
      t.equal(await reads(join(folder, 'findings.json')), decision, `an agent's file: ${when}`);
      t.equal(await writes(join(folder, 'findings.json')), decision, `its writing: ${when}`);
      t.equal(await loads('program-clerk'), decision, `a skill: ${when}`);
      mkdirSync(join(home, 'state', 'program-clerk'), {recursive: true});
      writeFileSync(join(home, 'state', 'program-clerk', 'kiro-allowed'), 'yes\n');
    }
    t.equal(await reads(join(home, 'a.md')), null, 'another file');
    t.equal(await reads(join(home, 'state', 'program-clerk', 'key')), null, 'the key');
    t.equal(await writes(join(run, 'page-1.md')), null, 'a page is no agent’s to write');
    t.equal(await writes(reference), null, "nor the plugin's file");
    t.equal(await loads('other'), null, "another Power's skill");
    t.equal(await loads('program-clerk', 'use'), null, "a tool of the account's");
    if (process.platform !== 'win32') {
      symlinkSync(home, join(run, 'link'));
      t.equal(await reads(join(run, 'link', 'a.md')), null, 'through a link');
    }
  } finally {
    rmSync(join(run, 'link'), {force: true});
    dropAgentFolder(folder);
    done();
  }
});

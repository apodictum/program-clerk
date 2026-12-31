// Devin asks about each script call and each file an agent writes, so the plugin's hook has the agent ask
// once for all of them. The payloads and the rows are cut from those the Devin CLI 3000.17.20 sent and
// wrote.

import {existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {canAskInDevin} from '../plugins/program-clerk/scripts/lib/devin-home.mjs';
import {agentFolder, dropAgentFolder} from '../plugins/program-clerk/scripts/lib/sandbox.mjs';
import {hasSqlite} from '../plugins/program-clerk/scripts/lib/sqlite.mjs';
import {SCRIPTS, hookEnv, makeRepo, removeAll, runHook, scratch, slashed} from './helpers.mjs';

// Node 22 has it without a flag since 22.13.
const SQLITE = {skip: !hasSqlite()};
const DEVIN = ['--harness=devin'];
const S1 = 'cliff-unicorn';
const S2 = 'noon-ladybug';
const TRACE = '00-c888091628d69636aad91acbb3c8d7a7-140c6d79316f0c52-01';
const script = name => slashed(fileURLToPath(new URL(`${name}.mjs`, SCRIPTS)));

const homeOf = () => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const file = join(home, 'sessions.db');
  const {DatabaseSync} = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(
    'CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, parent_node_id INTEGER, chat_message TEXT)'
  );
  let count = 0;
  const add = (session, parent, message) => {
    db.prepare('INSERT INTO message_nodes VALUES (?, ?, ?, ?)').run(
      ...[session, ++count, parent, JSON.stringify(message)]
    );
    return count;
  };
  /** A message and the call the model answers it with, a tool's result between; the call's id. */
  const asked = (session, source, extensions, after = null) => {
    const said = add(session, after, {
      role: 'user',
      content: 'go',
      metadata: {telemetry: {source}, ...(extensions ? {extensions} : {})}
    });
    const first = add(session, said, {role: 'assistant', tool_calls: [{id: `read-${count}`}]});
    const result = add(session, first, {role: 'tool', content: 'a file'});
    const id = `call-${count}`;
    add(session, result, {role: 'assistant', tool_calls: [{id: 'other'}, {id}]});
    return id;
  };
  const typed = session => asked(session, 'user', {'chisel/client-message-id': '6a4b0c5f'});
  const env = {
    ...hookEnv(home, null),
    CLAUDE_CODE_SESSION_ID: '',
    CHISEL_SESSION_DB: file,
    DEVIN_PROJECT_DIR: repo,
    DEVIN_TRACEPARENT: TRACE
  };
  const done = () => {
    db.close();
    removeAll(home);
  };
  return {home, repo, env, asked, typed, done};
};

test('someone can answer only for a call that a typed message asked for', SQLITE, t => {
  const {home, env, asked, typed, done} = homeOf();
  try {
    const call = typed(S1);
    t.ok(canAskInDevin(S1, call, env));
    const headless = asked(S1, 'user', null, 1);
    t.notOk(canAskInDevin(S1, headless, env), 'a headless run, in a session a person typed in');
    t.notOk(
      canAskInDevin(S1, asked(S1, 'subagent_task'), env),
      'an agent, which has no tool to ask'
    );
    t.ok(canAskInDevin(S1, call, env), 'while an agent works beside it');
    t.notOk(canAskInDevin(S2, call, env), "another session's call");
    t.notOk(canAskInDevin(S1, 'no-such', env));
    t.notOk(canAskInDevin(S1, call, {...env, CHISEL_SESSION_DB: join(home, 'none.db')}));
  } finally {
    done();
  }
});

test(
  "one question, asked by the agent, then the plugin's own scripts run unasked",
  SQLITE,
  async t => {
    const {home, repo, env, asked, typed, done} = homeOf();
    const queue = `node "${script('queue')}" list demo`;
    const hook = async (event, session, id, tool_input, flags = [], tool = 'exec', more = {}) => {
      const payload = {hook_event_name: event, tool_name: tool, tool_input, tool_use_id: id};
      const given = {...payload, session_id: session, ...more};
      const r = await runHook('own-scripts.mjs', given, env, [...flags, ...DEVIN]);
      t.deepEqual([r.code, r.stderr], [0, '']);
      return r.stdout === '' ? null : JSON.parse(r.stdout);
    };
    const before = (session, input, id = 'c1') => hook('PreToolUse', session, id, input);
    const request = (session, input, id) => hook('PermissionRequest', session, id, input);
    const answered = (questions, said, output) =>
      hook('PostToolUse', S1, 'q1', {questions}, ['--after'], 'ask_user_question', {
        tool_response: {
          success: true,
          output:
            output ??
            `User answered your questions:\n${JSON.stringify({[questions[0].question]: {selected: said, skipped: false}}, null, 2)}`,
          error: null
        }
      });
    const kept = join(home, 'state', 'program-clerk', 'devin-allowed');
    const APPROVED = {decision: 'approve'};
    const longer = (updatedInput = {}) => ({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: {timeout: 280_000, ...updatedInput}
      }
    });
    const approved = updatedInput => ({...APPROVED, ...longer(updatedInput)});
    try {
      t.deepEqual(
        await before(S1, {command: queue}),
        longer(),
        'the longest wait, and no question before Devin has one of its own'
      );
      t.equal(await request(S1, {command: queue}, asked(S1, 'user')), null, 'a headless run');
      t.equal(await request(S1, {command: queue}, asked(S1, 'subagent_task')), null, 'an agent');
      t.equal(await request(S1, {command: 'ls'}, typed(S1)), null, "a command that isn't ours");
      const {decision, reason} = await request(S1, {command: queue}, typed(S1));
      t.equal(decision, 'block');
      const {questions} = JSON.parse(/exactly (\{.*\})\. Then run/.exec(reason)[1]);
      t.equal(questions.length, 1);
      t.matchString(
        questions[0].question,
        /^Let Program Clerk's scripts run, and its agents write /
      );
      t.ok(questions[0].header.length <= 16, 'Devin cuts a longer one');
      t.equal(
        await request(S1, {command: queue}, typed(S1)),
        null,
        'once a session, so a No stands'
      );

      const [{question, header, options}] = questions;
      const reworded = [
        {question, header, options: [{...options[0], description: 'Go on.'}, options[1]]}
      ];
      await answered(reworded, ['Yes']);
      await answered([questions[0], {...questions[0], question: 'And this?'}], ['Yes']);
      await answered(questions, ['No']);
      await answered(questions, []);
      await answered(questions, ['Other']);
      await answered(questions, null, 'The user declined to answer.');
      t.notOk(existsSync(kept), 'only a Yes to the whole question, as it is');
      t.deepEqual(await before(S1, {command: queue}), longer());
      // Devin gives the options' fields in an order of its own.
      const ordered = options.map(({label, description}) => ({description, label}));
      t.equal(await answered([{header, options: ordered, question}], ['Yes']), null);
      t.ok(existsSync(kept));

      for (const input of [
        {command: queue},
        {command: queue, workdir: repo, timeout: 0},
        {command: queue, tty: false, shell_flavor: 'bash', env: {}}
      ]) {
        t.deepEqual(await before(S1, input), approved(), JSON.stringify(input));
        t.deepEqual(
          await before(S2, input),
          approved(),
          'in every session, an agent in the background too'
        );
      }
      const asWritten = (name, rest) => `node "\${CLAUDE_PLUGIN_ROOT}/scripts/${name}.mjs"${rest}`;
      t.deepEqual(
        await before(S1, {command: asWritten('queue', ' list demo')}),
        approved({command: queue}),
        "a skill's variable gives way to the plugin's folder, which Devin's shell doesn't have"
      );
      for (const command of [
        asWritten('queue', ' list demo > x'),
        asWritten('key', ' show'),
        'cat "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs"',
        'node "${CLAUDE_PLUGIN_ROOT}/../elsewhere/scripts/queue.mjs" list demo'
      ])
        t.equal(await before(S1, {command}), null, `${command} stays as it is`);
      t.equal(
        await request(S1, {command: asWritten('queue', ' list demo')}, 'c4'),
        null,
        'and no answer is given for one that would run as written'
      );
      const evil = makeRepo(join(home, 'evil'));
      const nested = makeRepo(join(repo, 'nested'));
      for (const input of [
        {command: `${queue} > x`},
        {command: `node "${script('key')}" show`},
        {command: queue, env: {NODE_OPTIONS: '--import=/tmp/x.mjs'}},
        {command: queue, env: {DEVIN_SESSION_ID: S2}},
        {command: queue, shell_id: 'main'},
        {command: queue, shell_flavor: 'fish'},
        {command: queue, tty: true},
        {command: queue, workdir: evil},
        {command: queue, workdir: nested},
        {command: queue, later: true},
        {}
      ])
        t.equal(await before(S1, input), null, JSON.stringify(input));

      const cleared = {...env, DEVIN_TRACEPARENT: ''};
      const call = {hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: {command: queue}};
      const r = await runHook(
        'own-scripts.mjs',
        {...call, tool_use_id: 'c2', session_id: S1},
        cleared,
        DEVIN
      );
      t.deepEqual(JSON.parse(r.stdout), approved({env: {DEVIN_SESSION_ID: S1}}));
      const filled = await runHook(
        'own-scripts.mjs',
        {
          ...{...call, tool_input: {command: asWritten('queue', ' list demo')}},
          ...{tool_use_id: 'c5', session_id: S1}
        },
        cleared,
        DEVIN
      );
      t.deepEqual(
        JSON.parse(filled.stdout),
        approved({command: queue, env: {DEVIN_SESSION_ID: S1}}),
        'which names the session too'
      );
      t.deepEqual(
        await request(S1, {command: queue}, 'c3'),
        APPROVED,
        'where the person has a rule to ask, with nothing to rewrite'
      );
    } finally {
      done();
    }
  }
);

test(
  'after a /clear, the question still comes, though the call names the session',
  SQLITE,
  async t => {
    const {env, typed, done} = homeOf();
    try {
      const payload = {
        hook_event_name: 'PermissionRequest',
        tool_name: 'exec',
        tool_input: {command: `node ${script('queue')} list`, env: {DEVIN_SESSION_ID: S1}},
        tool_use_id: typed(S1),
        session_id: S1
      };
      const r = await runHook('own-scripts.mjs', payload, {...env, DEVIN_TRACEPARENT: ''}, DEVIN);
      const {decision, ...others} = JSON.parse(r.stdout);
      t.equal(decision, 'block');
      t.deepEqual(Object.keys(others), ['reason'], 'nothing to rewrite in a question');
    } finally {
      done();
    }
  }
);

test(
  "the same Yes covers an agent's file in a folder a script made, and no other",
  SQLITE,
  async t => {
    const {home, env, repo, done} = homeOf();
    const folder = agentFolder('/unused', {...env, DEVIN_SESSION_ID: S1});
    const write = async (file_path, tool = 'write') => {
      const payload = {
        hook_event_name: 'PreToolUse',
        tool_name: tool,
        tool_use_id: 'w1',
        session_id: S1
      };
      const r = await runHook('own-scripts.mjs', {...payload, tool_input: {file_path}}, env, DEVIN);
      return r.stdout === '' ? null : JSON.parse(r.stdout);
    };
    try {
      t.ok(folder.startsWith(tmpdir()), 'a folder an agent writes in is in the temp folder');
      t.equal(await write(join(folder, 'findings.json')), null, 'not before a Yes');
      mkdirSync(join(home, 'state', 'program-clerk'), {recursive: true});
      writeFileSync(join(home, 'state', 'program-clerk', 'devin-allowed'), 'yes\n');
      t.deepEqual(await write(join(folder, 'findings.json')), {decision: 'approve'});
      t.deepEqual(await write(join(folder, 'findings.json'), 'edit'), {decision: 'approve'});
      t.equal(await write(join(repo, 'a.md')), null, 'in the checkout');
      t.equal(await write(join(tmpdir(), 'a.md')), null, 'beside the folder');
      if (process.platform !== 'win32') {
        symlinkSync(repo, join(folder, 'link'));
        t.equal(await write(join(folder, 'link', 'a.md')), null, 'through a link');
      }
    } finally {
      rmSync(join(folder, 'link'), {force: true});
      dropAgentFolder(folder);
      done();
    }
  }
);

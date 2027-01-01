// An idle session hands its checkout over to another of the same agent on the machine, and one at work
// keeps it, by what each agent's own files say. The rows are cut from real runs of 2026-12-15 and 17:
// Codex 0.178.0, Copilot CLI 1.0.127, Antigravity CLI 1.5.30, Kiro CLI 3.11.0, Devin CLI 3000.17.20, and
// Goose 1.63.0, and grok's from 2026-12-22, on 2.0.25.

import {mkdirSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {holderOf, sessionOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {isIdle} from '../plugins/program-clerk/scripts/lib/idle.mjs';
import {fakeServer, hookEnv, host, makeRepo, removeAll, runHook, scratch} from './helpers.mjs';

const sqlite = process.getBuiltinModule?.('node:sqlite');

const A = '01a27ce1-3e8c-7230-ace0-aeb1433b33ed';
const B = '01a27ce2-c591-7ad0-8945-8a2c88e31476';
const AGENT = '01a27ce1-8745-7363-a415-0793cbe0ff3d';

const putRows = (file, rows) => {
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
};

const event = (type, more) => ({type: 'event_msg', payload: {type, ...more}});
const activity = kind =>
  event('item_completed', {item: {type: 'SubAgentActivity', kind, agent_thread_id: AGENT}});
const rollout = (home, id) =>
  join(home, 'codex', 'sessions', '2026', '12', '16', `rollout-2026-12-16T03-24-26-${id}.jsonl`);

const own = type => ({type, data: {}});
const agents = type => ({type, data: {}, agentId: AGENT});

const turn = (type, more) => ({payload: {type, ...more}});

const putKiro = (kiro, session, rows) => {
  const folder = join(kiro, 'sessions', 'b2a49bf0f826ea47', session.id);
  putRows(join(folder, 'messages.jsonl'), rows);
  writeFileSync(join(folder, 'session.json'), JSON.stringify(session));
};

const putDevin = (home, id, {own, agent}) => {
  const file = join(home, 'devin', 'sessions.db');
  mkdirSync(dirname(file), {recursive: true});
  const db = new sqlite.DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, main_chain_id INTEGER);
    CREATE TABLE IF NOT EXISTS message_nodes (session_id TEXT, node_id INTEGER, chat_message TEXT,
      PRIMARY KEY (session_id, node_id));
    CREATE TABLE IF NOT EXISTS subagent_heads (session_id TEXT, agent_id TEXT, chain_node_id INTEGER,
      PRIMARY KEY (session_id, agent_id))`);
  const put = (node, [role, source, finish_reason, extensions]) => {
    const message = {
      role,
      metadata: {telemetry: {source}, ...(finish_reason && {finish_reason}), extensions}
    };
    db.prepare('INSERT OR REPLACE INTO message_nodes VALUES (?, ?, ?)').run(
      ...[id, node, JSON.stringify(message)]
    );
  };
  db.prepare('INSERT OR REPLACE INTO sessions VALUES (?, 20)').run(id);
  put(20, own);
  if (agent) {
    db.prepare('INSERT OR REPLACE INTO subagent_heads VALUES (?, ?, 30)').run(id, '7e3c3b6c');
    put(30, agent);
  }
  db.close();
};
const ANSWERED = ['assistant', 'assistant', 'stop'];

const gooseText = text => [{type: 'text', text}];
const gooseResult = (text, more) => [
  {
    type: 'toolResponse',
    id: 'c1',
    toolResult: {status: 'success', value: {content: gooseText(text), ...more}}
  }
];
const GOOSE_CALL = [{type: 'toolRequest', id: 'c1', toolCall: {value: {name: 'shell'}}}];
const GOOSE_STOPPED = gooseResult('Tool call was interrupted before completing', {isError: true});

/** `rows`: each message's role, its parts, and what its metadata has beside who sees it. */
const putGoose = (home, id, rows) => {
  const file = join(home, 'goose', 'data', 'sessions', 'sessions.db');
  mkdirSync(dirname(file), {recursive: true});
  const db = new sqlite.DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, session_type TEXT, parent_session_id TEXT);
    CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT,
      content_json TEXT, metadata_json TEXT)`);
  db.prepare("INSERT OR REPLACE INTO sessions VALUES (?, 'user', NULL)").run(id);
  db.prepare('DELETE FROM messages WHERE session_id = ?').run(id);
  for (const [role, parts, more] of rows)
    db.prepare(
      'INSERT INTO messages (session_id, role, content_json, metadata_json) VALUES (?, ?, ?, ?)'
    ).run(
      ...[id, role, JSON.stringify(parts)],
      JSON.stringify({userVisible: true, agentVisible: true, ...more})
    );
  db.close();
};
// Goose's own row of a call, which neither the person nor the model sees.
const GOOSE_SEEN = [
  ...['user', []],
  {userVisible: false, agentVisible: false, operations: {tool_approval: {seen: ['c1']}}}
];

const endGrok = (folder, at) => {
  const file = join(folder, 'grok-session-tally');
  writeFileSync(file, JSON.stringify({toolCalls: 0, compactions: 0}));
  utimesSync(file, new Date(at), new Date(at));
};

// A turn's mark is there while it runs. An agent's transcript is under its session's, and ends with a row
// of its own type.
const putGrok = (grok, id, state) => {
  const host = join(grok, 'agent-host');
  const folder = join(host, 'sessions', id);
  rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
  const at = minute => `2026-12-22T20:0${minute}:00.779559799Z`;
  const ended = state === 'work' ? 1 : 3;
  // grok writes it as each turn starts, too.
  writeFileSync(join(folder, 'grok-last-active-at'), at(3));
  if (state !== 'unsaid') endGrok(folder, at(ended));
  if (state === 'work') writeFileSync(join(folder, 'grok-started-run'), AGENT);
  putRows(join(grok, 'sessions', '%2Frepo', 'prompt_history.jsonl'), [
    {timestamp: at(2), session_id: id, prompt: 'go', is_bash: false}
  ]);
  const said = {role: 'assistant', message: {content: [{type: 'text', text: 'done'}]}};
  // It keeps each in a folder of the agent's too, whose path its hooks get.
  const agents = join(host, 'projects', 'repo', 'agent-transcripts', id, 'subagents');
  for (const folder of [agents, join(agents, AGENT)])
    putRows(join(folder, `${AGENT}.jsonl`), [
      said,
      ...(state === 'agent' ? [] : [{type: 'turn_ended', status: 'success'}])
    ]);
};

// `edit` is the gate's payload, and `says` writes what the agent keeps of session `id`, by what it does:
// `idle`, `work`, `agent` while one of its agents works, `stopped` by the person, and `unsaid`, a record
// with no row the plugin knows, as after an update that renames them.
const FORMS = {
  codex: {
    env: home => ({CODEX_HOME: join(home, 'codex')}),
    start: (id, cwd) => ({session_id: id, cwd, hook_event_name: 'SessionStart'}),
    edit: (id, cwd) => ({
      session_id: id,
      cwd,
      tool_name: 'apply_patch',
      tool_input: {command: '*** Begin Patch\n*** Add File: a.md\n+hi\n*** End Patch'}
    }),
    says: ({home, id}, state) => {
      const about = {type: 'session_meta', payload: {id, session_id: id, source: 'cli'}};
      if (state === 'unsaid') return putRows(rollout(home, id), [about, event('turn_began')]);
      const started = event('task_started');
      const ended = event('task_complete');
      putRows(rollout(home, AGENT), [started, ...(state === 'agent' ? [] : [ended])]);
      putRows(rollout(home, id), [
        about,
        started,
        activity('started'),
        ...(state === 'agent' ? [] : [activity('completed')]),
        ended,
        ...(state === 'work' ? [started] : []),
        ...(state === 'stopped' ? [started, event('turn_aborted', {reason: 'interrupted'})] : [])
      ]);
    },
    forgets: home => rmSync(join(home, 'codex'), {recursive: true, force: true})
  },
  copilot: {
    env: home => ({COPILOT_HOME: join(home, 'copilot')}),
    start: (id, cwd) => ({sessionId: id, cwd}),
    edit: (id, cwd) => ({
      sessionId: id,
      cwd,
      toolName: 'apply_patch',
      toolArgs: '*** Begin Patch\n*** Add File: a.md\n+hi\n*** End Patch'
    }),
    says: ({home, id}, state) =>
      putRows(
        join(home, 'copilot', 'session-state', id, 'events.jsonl'),
        state === 'unsaid'
          ? [own('session.start')]
          : [
              own('session.start'),
              own('user.message'),
              own('assistant.turn_start'),
              agents('subagent.started'),
              agents('assistant.turn_start'),
              ...(state === 'agent'
                ? []
                : [agents('assistant.turn_end'), agents('subagent.completed')]),
              own('assistant.turn_end'),
              own('session.usage_checkpoint'),
              ...(state === 'work' ? [own('user.message'), own('assistant.turn_start')] : []),
              ...(state === 'stopped'
                ? [own('user.message'), own('assistant.turn_start'), own('abort')]
                : [])
            ]
      ),
    forgets: home => rmSync(join(home, 'copilot'), {recursive: true, force: true})
  },
  antigravity: {
    skip: !sqlite,
    env: home => ({HOME: home, USERPROFILE: home}),
    start: (id, cwd) => ({conversationId: id, rootConversationId: id, workspacePaths: [cwd]}),
    edit: (id, cwd) => ({
      conversationId: id,
      rootConversationId: id,
      workspacePaths: [cwd],
      toolCall: {name: 'write_file', args: {Path: join(cwd, 'a.md')}}
    }),
    says: ({home, id}, state) => {
      const file = join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db');
      mkdirSync(dirname(file), {recursive: true});
      const db = new sqlite.DatabaseSync(file);
      db.exec(
        `CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY,
          parent_conversation_id TEXT, status TEXT, not_fully_idle INTEGER)`
      );
      const put = db.prepare('INSERT OR REPLACE INTO conversation_summaries VALUES (?, ?, ?, ?)');
      const run = working => `CASCADE_RUN_STATUS_${working ? 'RUNNING' : 'IDLE'}`;
      if (state === 'unsaid') db.exec('DELETE FROM conversation_summaries');
      // A command left in the background keeps an idle one from being `fully idle`.
      else {
        put.run(id, '', run(state === 'work'), 1);
        put.run(AGENT, id, run(state === 'agent'), 0);
      }
      db.close();
    },
    forgets: home => rmSync(join(home, '.gemini'), {recursive: true, force: true})
  },
  'agent-plugins': {
    ids: {a: `sess_${A}`, b: `sess_${B}`},
    env: home => ({HOME: home, USERPROFILE: home}),
    start: (id, cwd) => ({session_id: id, cwd}),
    edit: (id, cwd) => ({
      session_id: id,
      cwd,
      tool_name: 'fs_write',
      tool_profile: {name: 'file.modify', input: {operations: [{path: join(cwd, 'a.md')}]}}
    }),
    // An agent works on in the background after the turn that started it, in a session of its own.
    says: ({home, id}, state) => {
      const ends = turn('turn_end', {stopReason: state === 'stopped' ? 'cancelled' : 'end_turn'});
      putKiro(
        join(home, '.kiro'),
        {id},
        state === 'unsaid'
          ? [turn('user')]
          : [
              turn('user'),
              turn('turn_start'),
              turn('tool_call'),
              ...(state === 'work' ? [] : [ends])
            ]
      );
      if (state === 'agent' || state === 'stopped')
        putKiro(join(home, '.kiro'), {id: `sess_${AGENT}`, parentSessionId: id}, [
          turn('user'),
          turn('turn_start'),
          ...(state === 'agent' ? [] : [ends])
        ]);
    },
    forgets: home => rmSync(join(home, '.kiro'), {recursive: true, force: true})
  },
  devin: {
    skip: !sqlite,
    ids: {a: 'ultra-playground', b: 'boiling-twine'},
    env: home => ({CHISEL_SESSION_DB: join(home, 'devin', 'sessions.db')}),
    start: (id, cwd) => ({session_id: id, cwd, hook_event_name: 'SessionStart'}),
    edit: (id, cwd) => ({
      session_id: id,
      cwd,
      tool_name: 'write',
      tool_input: {file_path: join(cwd, 'a.md')}
    }),
    says: ({home, id}, state) =>
      putDevin(home, id, {
        own:
          {
            work: ['tool', 'tool_result'],
            stopped: ['system', 'response_interrupted'],
            unsaid: ['assistant', 'assistant', 'ended']
          }[state] ?? ANSWERED,
        agent: state === 'agent' ? ['user', 'subagent_task'] : ANSWERED
      }),
    forgets: home => rmSync(join(home, 'devin'), {recursive: true, force: true})
  },
  goose: {
    skip: !sqlite,
    ids: {a: '20261217_1', b: '20261217_2'},
    env: home => ({GOOSE_PATH_ROOT: join(home, 'goose')}),
    start: (id, cwd) => ({event: 'SessionStart', session_id: id, working_dir: cwd}),
    edit: (id, cwd) => ({
      event: 'PreToolUse',
      session_id: id,
      tool_name: 'write',
      tool_input: {path: 'a.md', content: 'hi'},
      working_dir: cwd
    }),
    says: ({home, id}, state) =>
      putGoose(home, id, [
        ['user', gooseText('go')],
        ...{
          work: [['assistant', GOOSE_CALL], GOOSE_SEEN],
          agent: [
            ['assistant', GOOSE_CALL],
            GOOSE_SEEN,
            ['user', gooseResult('Delegated to subagent 20261217_9')]
          ],
          stopped: [['assistant', GOOSE_CALL], GOOSE_SEEN, ['user', GOOSE_STOPPED]],
          unsaid: [['assistant', [{type: 'reply'}]]],
          idle: [['assistant', gooseText('done')]]
        }[state]
      ]),
    forgets: home => rmSync(join(home, 'goose'), {recursive: true, force: true})
  },
  grok: {
    env: home => ({GROK_HOME: join(home, 'grok')}),
    startWaits: true,
    start: (id, cwd) => ({session_id: id, cwd, hook_event_name: 'SessionStart'}),
    edit: (id, cwd) => ({
      session_id: id,
      cwd,
      tool_name: 'write',
      tool_input: {file_path: join(cwd, 'a.md'), content: 'hi'}
    }),
    says: ({home, id}, state) => putGrok(join(home, 'grok'), id, state),
    forgets: home => rmSync(join(home, 'grok'), {recursive: true, force: true})
  }
};

for (const [name, form] of Object.entries(FORMS))
  test(
    `${name}: an idle session hands its checkout over, and one at work keeps it`,
    {skip: form.skip},
    async t => {
      const {a, b} = form.ids ?? {a: A, b: B};
      const home = scratch();
      const repo = makeRepo(join(home, 'repo'));
      const key = `repo:github.com/example/repo@${host}:${repo}`;
      const server = await fakeServer();
      const env = hookEnv(home, server.base, form.env(home));
      const run = async (hook, payload) => {
        const {code, stdout, stderr} = await runHook(`${hook}.mjs`, payload, env, [
          `--harness=${name}`
        ]);
        return {code, said: stdout + stderr};
      };
      const starts = id => run('lease-claim', form.start(id, repo));
      const edits = async id => (await run('lease-gate', form.edit(id, repo))).said;
      const says = (id, state) => form.says({home, id}, state);
      try {
        says(a, 'idle');
        await starts(a);
        t.equal(server.holderOf(key), holderOf(a), 'the first session claims its checkout');
        const started = await starts(b);
        t.matchString(
          form.startWaits ? (await run('after-tool', form.edit(b, repo))).said : started.said,
          new RegExp(`as ${holderOf(b)} .*, handed over by ${holderOf(a)}, an idle session`),
          'a second one takes it at its start'
        );
        says(b, 'idle');
        t.equal(await edits(a), '', 'and the first one back, at its edit');
        t.equal(server.holderOf(key), holderOf(a));

        says(a, 'work');
        t.matchString(
          await edits(b),
          /Edit blocked: .* that is at work now/,
          'one at work keeps it'
        );
        says(a, 'agent');
        t.matchString(await edits(b), /that is at work now/, 'and one whose agent works');
        t.equal(server.holderOf(key), holderOf(a));
        says(a, 'stopped');
        t.equal(await edits(b), '', 'one the person stopped hands it over');
        t.equal(server.holderOf(key), holderOf(b));

        for (const [what, unknown] of [
          ['one whose record says nothing of a turn', () => says(b, 'unsaid')],
          ['one the agent keeps nothing of', () => form.forgets(home)]
        ]) {
          unknown();
          const refusal = await edits(a);
          t.matchString(refusal, /Edit blocked/, `${what} keeps it`);
          t.doesNotMatchString(refusal, /at work now/, 'and is not said to be at work');
        }
      } finally {
        await server.close();
        removeAll(home);
      }
    }
  );

test('an edit in the checkout of an idle session goes through, and the session keeps it', async t => {
  const home = scratch();
  const [repo, other] = ['repo', 'other'].map(name => makeRepo(join(home, name)));
  const key = `repo:github.com/example/repo@${host}:${repo}`;
  const {env: envOf, start, edit, says} = FORMS.codex;
  const server = await fakeServer();
  const env = hookEnv(home, server.base, envOf(home));
  const run = (hook, payload) => runHook(`${hook}.mjs`, payload, env, ['--harness=codex']);
  // From B's own checkout, into A's.
  const patch = name => ({
    ...edit(B, other),
    tool_input: {command: `*** Begin Patch\n*** Add File: ${repo}/${name}\n+hi\n*** End Patch`}
  });
  try {
    says({home, id: A}, 'idle');
    await run('lease-claim', start(A, repo));
    says({home, id: B}, 'work');
    await run('lease-claim', start(B, other));
    for (const name of ['a.md', 'b.md'])
      t.equal((await run('lease-gate', patch(name))).code, 0, `${name} goes through`);
    t.equal(server.holderOf(key), holderOf(A));
    const told = (await run('after-tool', edit(A, repo))).stdout;
    t.matchString(
      told,
      new RegExp(`${holderOf(B)}, another session on this machine, edited files`)
    );
    t.equal(told.split('edited files').length, 2, 'said once');
    t.equal((await run('lease-gate', edit(A, repo))).code, 0, "and A's own edits go through");

    says({home, id: A}, 'work');
    t.equal((await run('lease-gate', patch('c.md'))).code, 2, 'one at work keeps its files too');
  } finally {
    await server.close();
    removeAll(home);
  }
});

// A message that got no answer, as past the account's limit, counts no tokens: grok writes no usage for it.
test('grok: a session whose last message failed is idle', t => {
  const home = scratch();
  const env = FORMS.grok.env(home);
  const usage = join(home, 'grok', 'agent-host', 'sessions', A, 'usage.json');
  try {
    FORMS.grok.says({home, id: A}, 'idle');
    t.equal(isIdle('grok', A, env), true, 'its first');
    writeFileSync(usage, JSON.stringify({turns: [{endedAt: '2026-12-22T20:01:00Z'}]}));
    t.equal(isIdle('grok', A, env), true, 'a later one');
  } finally {
    removeAll(home);
  }
});

test('codex: a session keeps its checkout when the log of an agent it started says nothing', t => {
  const home = scratch();
  const env = FORMS.codex.env(home);
  try {
    FORMS.codex.says({home, id: A}, 'idle');
    t.equal(isIdle('codex', A, env), true);
    putRows(rollout(home, AGENT), [{type: 'session_meta', payload: {id: AGENT}}]);
    t.equal(isIdle('codex', A, env), undefined, 'with no row of a turn');
    rmSync(rollout(home, AGENT));
    t.equal(isIdle('codex', A, env), undefined, 'or with no log');
  } finally {
    removeAll(home);
  }
});

test("kiro: a session's own agents count, and one whose messages say nothing keeps its checkout", t => {
  const home = scratch();
  const env = FORMS['agent-plugins'].env(home);
  const kiro = join(home, '.kiro');
  const [id, agent] = [`sess_${A}`, `sess_${AGENT}`];
  const idle = () => isIdle('agent-plugins', id, env);
  try {
    FORMS['agent-plugins'].says({home, id}, 'idle');
    putKiro(kiro, {id: agent, parentSessionId: `sess_${B}`}, [turn('turn_start')]);
    t.equal(idle(), true, "another session's agent works");
    putKiro(kiro, {id: agent, parentSessionId: id}, [turn('turn_start')]);
    t.equal(idle(), false, 'its own does');
    putKiro(kiro, {id: agent, parentSessionId: id}, [turn('user')]);
    t.equal(idle(), undefined, 'with no row of a turn');
    putKiro(kiro, {id: agent, parentSessionId: id}, [turn('turn_start')]);
    const kept = join(home, 'kiro-home');
    putKiro(kept, {id}, [turn('turn_start'), turn('turn_end')]);
    for (const [folder, says, what] of [
      [kept, true, "the person's own folder"],
      ['kiro-home', false, 'a relative one, which Kiro leaves for its own']
    ])
      t.equal(isIdle('agent-plugins', id, {...env, KIRO_HOME: folder}), says, what);
  } finally {
    removeAll(home);
  }
});

test('devin: what its last messages say of the turn', {skip: !sqlite}, t => {
  const home = scratch();
  const env = FORMS.devin.env(home);
  const id = 'ultra-playground';
  const result = reason => [
    ...['tool', 'tool_result', null],
    {'chisel/tool_failure': reason && {reason}}
  ];
  try {
    for (const [what, own, agent, idle] of [
      ['a message with no answer yet', ['user', 'user'], null, false],
      ['a call of a tool', ['assistant', 'assistant', 'tool_calls'], null, false],
      ['a tool that failed', result('Failed'), null, false],
      ['a tool the person stopped', result('Canceled'), null, true],
      ['a stopped turn, with an agent that may still work', result('Canceled'), result(), false],
      ['an answer, with an agent the person stopped', ANSWERED, result('Canceled'), true]
    ]) {
      putDevin(home, id, {own, agent});
      t.equal(isIdle('devin', id, env), idle, what);
      rmSync(join(home, 'devin'), {recursive: true});
    }
  } finally {
    removeAll(home);
  }
});

test('goose: what its last message says of the turn', {skip: !sqlite}, t => {
  const home = scratch();
  const env = FORMS.goose.env(home);
  const id = '20261217_1';
  const asks = ['user', gooseText('go')];
  const cancelled = {operations: {foreground_subagent: {cancelled: '20261217_2'}}};
  try {
    for (const [what, rows, idle] of [
      ['a session nobody typed in', [], true],
      ['a message with no answer yet', [asks], false],
      ["a tool's result", [asks, ['user', gooseResult('hi')]], false],
      [
        'an answer that also calls a tool',
        [['assistant', [...gooseText('so'), ...GOOSE_CALL]]],
        false
      ],
      ['an agent the person stopped', [asks, ['user', gooseText('cancelled'), cancelled]], true],
      [
        "a file that holds Goose's words for a stop",
        [['user', gooseResult('// Tool call was interrupted before completing')]],
        false
      ],
      ['a content that is no list', [['user', {text: 'go'}]], undefined],
      ['a text alone', [['assistant', 'done']], undefined],
      ['a list with a null in it', [['assistant', [null]]], undefined]
    ]) {
      putGoose(home, id, rows);
      t.equal(isIdle('goose', id, env), idle, what);
    }
    t.equal(isIdle('goose', '20261217_7', env), undefined, 'a session it has no record of');
  } finally {
    removeAll(home);
  }
});

test("copilot: a row of an agent's in a form unknown here says nothing", t => {
  const home = scratch();
  const env = {COPILOT_HOME: home};
  const log = join(home, 'session-state', A);
  const row = (type, more = {}) => JSON.stringify({type, ...more});
  const ended = [row('user.message'), row('assistant.turn_start'), row('assistant.turn_end')];
  const agents = JSON.stringify({agentId: 'a1', data: {type: 'subagent.started'}});
  mkdirSync(log, {recursive: true});
  try {
    for (const [rows, idle] of [
      [ended, true],
      [[...ended, agents], undefined]
    ]) {
      writeFileSync(join(log, 'events.jsonl'), rows.join('\n') + '\n');
      t.equal(isIdle('copilot', A, env), idle);
    }
  } finally {
    removeAll(home);
  }
});

test('an end with no start before it says nothing, as where an update renamed the start', t => {
  const home = scratch();
  const env = {...FORMS.codex.env(home), ...FORMS['agent-plugins'].env(home)};
  const id = `sess_${A}`;
  const kiro = types =>
    putRows(
      join(home, '.kiro', 'sessions', 'b2a49bf0f826ea47', id, 'messages.jsonl'),
      types.map(type => turn(type))
    );
  try {
    for (const [types, idle] of [
      [['start', 'end'], true],
      [['start', 'end', 'start'], false],
      [['end'], undefined],
      [['start', 'end', 'began', 'end', 'began'], undefined]
    ]) {
      const said = types.join(', ');
      const names = {start: 'task_started', end: 'task_complete', began: 'turn_began'};
      putRows(
        rollout(home, A),
        types.map(type => event(names[type]))
      );
      t.equal(isIdle('codex', A, env), idle, `codex: ${said}`);
      kiro(types.map(type => `turn_${type}`));
      t.equal(isIdle('agent-plugins', id, env), idle, `kiro: ${said}`);
    }
  } finally {
    removeAll(home);
  }
});

test("another agent's session keeps its checkout, idle or not", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer();
  const {codex, copilot} = FORMS;
  const env = hookEnv(home, server.base, {...codex.env(home), ...copilot.env(home)});
  try {
    codex.says({home, id: A}, 'idle');
    copilot.says({home, id: A}, 'idle');
    await runHook('lease-claim.mjs', codex.start(A, repo), env, ['--harness=codex']);
    for (const [name, payload] of [
      ['copilot', copilot.edit(B, repo)],
      [
        'claude-code',
        {session_id: B, cwd: repo, tool_name: 'Write', tool_input: {file_path: join(repo, 'a.md')}}
      ]
    ]) {
      const args = name === 'claude-code' ? [] : [`--harness=${name}`];
      const {stdout, stderr} = await runHook('lease-gate.mjs', payload, env, args);
      t.matchString(stdout + stderr, /Edit blocked/, name);
      t.doesNotMatchString(stdout + stderr, /at work now/);
    }
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('in grok, a prompt with no end after it is at work, though its mark is gone', t => {
  const home = scratch();
  const env = FORMS.grok.env(home);
  const says = state => FORMS.grok.says({home, id: A}, state);
  try {
    t.equal(isIdle('grok', A, env), undefined, 'no such session');
    says('idle');
    t.equal(isIdle('grok', A, env), true);
    says('work');
    rmSync(join(home, 'grok', 'agent-host', 'sessions', A, 'grok-started-run'));
    t.equal(isIdle('grok', A, env), false, 'an update may have renamed the mark');
    says('unsaid');
    t.equal(isIdle('grok', A, env), undefined, 'nothing says when a turn ended');
  } finally {
    removeAll(home);
  }
});

test("an agent of grok's, by its id alone, is its session's", t => {
  const home = scratch();
  const env = {...FORMS.grok.env(home), GROK_SESSION_ID: AGENT};
  try {
    t.equal(sessionOf(env), AGENT, 'an id no transcript holds stands for itself');
    FORMS.grok.says({home, id: A}, 'agent');
    t.equal(sessionOf(env), A);
    t.equal(sessionOf({...env, GROK_SESSION_ID: A}), A);
  } finally {
    removeAll(home);
  }
});

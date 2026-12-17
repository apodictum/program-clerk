// An idle session hands its checkout over to another of the same agent on the machine, and one at work
// keeps it, by what each agent's own files say. The rows are cut from real runs of 2026-12-15: Codex
// 0.178.0, Copilot CLI 1.0.127, Antigravity CLI 1.5.30, and Kiro CLI 3.11.0.

import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import test from 'tape-six';
import {holderOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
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
  }
};

const settings = {'POST /notes/query': {body: {items: [], total: 0}}};

for (const [name, form] of Object.entries(FORMS))
  test(
    `${name}: an idle session hands its checkout over, and one at work keeps it`,
    {skip: form.skip},
    async t => {
      const {a, b} = form.ids ?? {a: A, b: B};
      const home = scratch();
      const repo = makeRepo(join(home, 'repo'));
      const key = `repo:github.com/example/repo@${host}:${repo}`;
      const server = await fakeServer(settings);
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
        t.matchString(
          (await starts(b)).said,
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
      [relative(process.cwd(), kept), false, 'a relative one, which Kiro leaves for its own']
    ])
      t.equal(isIdle('agent-plugins', id, {...env, KIRO_HOME: folder}), says, what);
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
  const server = await fakeServer(settings);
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

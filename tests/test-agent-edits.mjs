// A person's session starts agents, and their edits in its checkout are its own. Each harness names an
// agent's calls its own way: the payloads are cut to what a real run of each sent, 2026-12-13.

import test from 'tape-six';
import {existsSync, mkdirSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {
  personKeyFileOf,
  sessionOf,
  stateDir
} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {HARNESSES, callerOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {fakeServer, hookEnv, makeRepo, removeAll, runHook, scratch} from './helpers.mjs';

const sqlite = process.getBuiltinModule?.('node:sqlite');

const patchOf = path => `*** Begin Patch\n*** Add File: ${path}\n+hi\n*** End Patch`;
const IDS = {
  session: '43b2b0b0-92ae-4553-ac4a-bbf0f05b7d3f',
  other: '9bb5a89e-f983-46cc-8164-4b9e4a3ac56b',
  agent: '7c002199-f402-4079-b542-88c6c8650225'
};

const claudeForm = ({session, agent}, cwd, path = join(cwd, 'a.md')) => ({
  session_id: session,
  ...(agent ? {agent_id: agent, agent_type: 'general-purpose'} : {}),
  cwd,
  tool_name: 'Write',
  tool_input: {file_path: path}
});

// `edit` is the gate's payload for a session's own call, or its agent's, on a file; `seen` writes what the harness
// keeps on disk of an agent by then. `start`, where the harness runs a session's start hooks for an agent
// too, is their payload.
const FORMS = {
  'claude-code': {edit: claudeForm},
  codex: {
    edit: ({session, agent}, cwd, path = 'a.md') => ({
      ...claudeForm({session, agent}, cwd),
      tool_name: 'apply_patch',
      tool_input: {command: patchOf(path)}
    })
  },
  devin: {
    edit: ({session}, cwd, path) => ({...claudeForm({session}, cwd, path), tool_name: 'write'})
  },
  'agent-plugins': {
    edit: ({session}, cwd, path = join(cwd, 'a.md')) => ({
      session_id: `sess_${session}`,
      cwd,
      tool_name: 'fs_write',
      tool_profile: {name: 'file.modify', input: {operations: [{path}]}}
    })
  },
  opencode: {
    edit: ({session, agent}, cwd, path = join(cwd, 'a.md')) => ({
      session_id: session,
      ...(agent ? {agent_id: agent} : {}),
      cwd,
      tool_name: 'write',
      editTargets: [path]
    })
  },
  antigravity: {
    edit: ({session, agent}, cwd, path = join(cwd, 'a.md')) => ({
      conversationId: agent ?? session,
      rootConversationId: session,
      workspacePaths: [cwd],
      toolCall: {name: 'write_file', args: {Path: path}}
    }),
    start: ({session, agent}, cwd) => ({
      conversationId: agent ?? session,
      rootConversationId: session,
      workspacePaths: [cwd]
    })
  },
  grok: {
    env: {GROK_HOOK_EVENT: 'PreToolUse'},
    edit: ({session, agent}, cwd, path) => ({
      ...claudeForm({session: agent ?? session}, cwd, path),
      sessionId: agent ?? session,
      ...(agent ? {subagentType: 'general-purpose'} : {}),
      tool_name: 'write',
      transcript_path: `/home/x/.grok/agent-host/projects/p/agent-transcripts/${session}/${
        agent ? `subagents/${agent}/${agent}` : session
      }.jsonl`
    })
  },
  copilot: {
    edit: ({session, agent}, cwd, path = 'a.md') => ({
      sessionId: agent ?? session,
      cwd,
      toolName: 'apply_patch',
      toolArgs: patchOf(path),
      ...(agent ? {agentId: agent, agentType: 'general-purpose', parentAgentId: session} : {})
    })
  },
  goose: {
    ids: {session: '20261213_1', other: '20261213_3', agent: '20261213_2'},
    skip: !sqlite,
    edit: ({session, agent}, cwd, path = 'a.md') => ({
      event: 'PreToolUse',
      session_id: agent ?? session,
      tool_name: 'write',
      tool_input: {path, content: 'hi'},
      working_dir: cwd
    }),
    start: ({session, agent}, cwd) => ({
      event: 'SessionStart',
      session_id: agent ?? session,
      working_dir: cwd
    }),
    seen: ({home, session, agent, data = join(home, 'goose', 'data')}) => {
      const file = join(data, 'sessions', 'sessions.db');
      mkdirSync(dirname(file), {recursive: true});
      const db = new sqlite.DatabaseSync(file);
      db.exec(
        'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, session_type TEXT, parent_session_id TEXT)'
      );
      const put = db.prepare('INSERT OR REPLACE INTO sessions VALUES (?, ?, ?)');
      put.run(session, 'user', null);
      put.run(agent, 'sub_agent', session);
      db.close();
    }
  }
};

test('every harness the plugin serves says how it names an agent', t => {
  // OpenCode 1 and 2 share one glue.
  t.deepEqual(Object.keys(FORMS).toSorted(), HARNESSES.filter(n => n !== 'opencode-1').toSorted());
});

for (const [name, {ids = IDS, env: own = {}, skip = false, edit, seen}] of Object.entries(FORMS)) {
  test(
    `${name}: an agent's edit is its session's, and another session's agent is refused`,
    {skip},
    async t => {
      const home = scratch();
      const repo = makeRepo(join(home, 'repo'));
      const server = await fakeServer();
      const env = hookEnv(home, server.base, {...own, GOOSE_PATH_ROOT: join(home, 'goose')});
      const harness = own.GROK_HOOK_EVENT ? [] : [`--harness=${name}`];
      const gate = async who => {
        const r = await runHook('lease-gate.mjs', edit(who, repo), env, harness);
        return /Edit blocked/.test(r.stdout + r.stderr) ? 'refused' : `let through, exit ${r.code}`;
      };
      const {session, other, agent} = ids;
      try {
        t.equal(await gate({session}), 'let through, exit 0', 'the session, which claims it');
        t.equal([...server.leases.values()].length, 1);
        seen?.({home, session, agent});
        t.equal(await gate({session, agent}), 'let through, exit 0', 'its agent');
        seen?.({home, session: other, agent});
        t.equal(await gate({session: other, agent}), 'refused', "another session's agent");
        t.equal(await gate({session: other}), 'refused', 'another session');
      } finally {
        await server.close();
        removeAll(home);
      }
    }
  );
}

for (const [name, {ids = IDS, env: own = {}, edit}] of Object.entries(FORMS))
  test(`${name}: no edit goes through in the plugin's own folder, with no key saved too`, async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'repo'));
    const env = hookEnv(home, null, {...own, GOOSE_PATH_ROOT: join(home, 'goose')});
    const harness = own.GROK_HOOK_EVENT ? [] : [`--harness=${name}`];
    const gate = async path => {
      const r = await runHook('lease-gate.mjs', edit(ids, repo, path), env, harness);
      return /Edit blocked: .* keeps/.test(r.stdout + r.stderr) ? 'refused' : 'let through';
    };
    try {
      const key = personKeyFileOf(env);
      t.equal(await gate(key), 'refused', 'the key, on a machine with none yet');
      mkdirSync(stateDir(env), {recursive: true});
      writeFileSync(key, 'pck_person\n');
      for (const path of [
        key,
        join(stateDir(env), 'renewing', 'next'),
        [repo, '..', 'state', 'program-clerk', 'kiro-allowed'].join('/')
      ])
        t.equal(await gate(path), 'refused', path);
      const shouted = join(home, 'STATE', 'Program-Clerk', 'KEY');
      // Where the file system takes a name in any case, as on macOS and Windows.
      if (existsSync(shouted)) t.equal(await gate(shouted), 'refused', shouted);
      symlinkSync(key, join(repo, 'link.md'));
      symlinkSync(join(stateDir(env), 'kiro-allowed'), join(repo, 'early.md'));
      symlinkSync(stateDir(env), join(repo, 'linked'));
      for (const link of ['link.md', 'early.md', 'linked/key'])
        t.equal(await gate(join(repo, link)), 'refused', `by a link in the checkout, ${link}`);
      symlinkSync(join(home, 'gone'), join(repo, 'broken.md'));
      for (const path of [
        join(repo, 'a.md'),
        join(repo, 'broken.md'),
        join(home, 'state', 'other', 'key'),
        `${stateDir(env)}-notes/a.md`
      ])
        t.equal(await gate(path), 'let through', path);
    } finally {
      removeAll(home);
    }
  });

// These two hand the hook such a path as the model wrote it, and their tools write it in the home folder.
for (const name of ['grok', 'devin'])
  test(`${name}: the gate reads a path that opens with ~/ in the home folder`, async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'repo'));
    const elsewhere = join(home, 'elsewhere');
    mkdirSync(elsewhere);
    const server = await fakeServer();
    const {edit, env: own, ids = IDS} = FORMS[name];
    const env = hookEnv(home, server.base, own);
    const gate = async (session, cwd, path) => {
      const args = [`--harness=${name}`];
      const r = await runHook('lease-gate.mjs', edit({session}, cwd, path), env, args);
      return {refused: r.code === 2, said: r.stderr + r.stdout};
    };
    try {
      const {refused, said} = await gate(ids.session, elsewhere, '~/state/program-clerk/key');
      t.ok(refused, "not the plugin's own folder");
      t.ok(said.includes(personKeyFileOf(env)), 'the refusal names the file');
      t.notOk((await gate(ids.session, repo)).refused, 'the session claims its checkout');
      t.ok((await gate(ids.other, elsewhere, '~/repo/a.md')).refused, 'which another is refused');
      t.notOk((await gate(ids.other, elsewhere, '~/elsewhere/a.md')).refused);
    } finally {
      await server.close();
      removeAll(home);
    }
  });

for (const [name, {ids = IDS, skip = false, start, seen}] of Object.entries(FORMS).filter(
  ([, {start}]) => start
))
  test(
    `${name}: an agent's start is given nothing, and asks the server nothing`,
    {skip},
    async t => {
      const home = scratch();
      const repo = makeRepo(join(home, 'repo'));
      const server = await fakeServer({
        'GET /system/resume-brief': {body: {}},
        'GET /projects/repo/rules': {body: {text: '[pc] a rule of the project'}}
      });
      const env = hookEnv(home, server.base, {GOOSE_PATH_ROOT: join(home, 'goose')});
      const {session, agent} = ids;
      const run = (hook, who, args) =>
        runHook(`${hook}.mjs`, start(who, repo), env, [...args, `--harness=${name}`]);
      try {
        t.matchString((await run('brief', {session}, [])).stdout, /Digest only/, 'the session is');
        t.matchString((await run('rules', {session}, [])).stdout, /a rule of the project/);
        const asked = server.requests.length;
        seen?.({home, session, agent});
        for (const [hook, ...args] of [
          ['lease-claim'],
          ['brief'],
          ['account-rules', '--whose=team'],
          ['account-rules', '--whose=me'],
          ['rules'],
          ['session-mark']
        ]) {
          const {code, stdout} = await run(hook, {session, agent}, args);
          t.deepEqual([code, stdout], [0, ''], [hook, ...args].join(' '));
        }
        t.equal(server.requests.length, asked, 'no request');
      } finally {
        await server.close();
        removeAll(home);
      }
    }
  );

test(
  "a script in a Goose agent's shell finds its session, a nested agent's too",
  {skip: !sqlite},
  t => {
    const home = scratch();
    const [session, agent, nested] = ['20261213_1', '20261213_2', '20261213_4'];
    // Where Goose keeps its data with no GOOSE_PATH_ROOT.
    const [env, data] =
      process.platform === 'win32'
        ? [{APPDATA: home}, join(home, 'Block', 'goose', 'data')]
        : [{XDG_DATA_HOME: home}, join(home, 'goose')];
    FORMS.goose.seen({data, session: agent, agent: nested});
    FORMS.goose.seen({data, session, agent});
    for (const id of [session, agent, nested])
      t.equal(sessionOf({...env, AGENT_SESSION_ID: id}), session, id);
    t.equal(sessionOf({...env, AGENT_SESSION_ID: '20261213_9'}), '20261213_9', 'one on no record');
    const none = {GOOSE_PATH_ROOT: join(home, 'none'), AGENT_SESSION_ID: agent};
    t.equal(sessionOf(none), agent, 'no database');
    removeAll(home);
  }
);

test("a script in an Antigravity agent's shell names the person's session, and the main one's its own", t => {
  const {session, agent} = IDS;
  const shellOf = id => ({
    ANTIGRAVITY_CONVERSATION_ID: id,
    ANTIGRAVITY_ROOT_CONVERSATION_ID: session
  });
  t.equal(sessionOf(shellOf(agent)), session);
  t.equal(sessionOf(shellOf(session)), session);
  t.equal(callerOf([], shellOf(agent)).name, 'antigravity');
});

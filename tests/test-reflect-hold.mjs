// Writing to the account, refused while `/pc reflect`'s readers hold the person's words: by its tools, in
// each harness whose readers have them, and by the plugin's scripts, where the readers have a shell. The
// payloads are cut from real runs of 2026-12-16: Codex 0.178.0, Antigravity CLI 1.5.30, and Kiro CLI
// 3.11.0; and of 2026-12-22, grok 2.0.25.

import {existsSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {
  RUN,
  openRunsOf,
  runsDir,
  stopInReflect
} from '../plugins/program-clerk/scripts/lib/reflect-hold.mjs';
import {fakeServer, hookEnv, makeRepo, removeAll, runHook, runScript, scratch} from './helpers.mjs';

const SESSION = '01a28184-43c7-7a13-8f70-6633e4a8e1aa';
const AGENT = '01a28184-6f65-7e80-8308-96e7957614f3';
const CWD = '/home/tester/work/shop';
const ARGS = {path: 'topics/found.md', content: 'x'};

const agy = (session, agent, toolCall) => ({
  conversationId: agent ?? session,
  rootConversationId: session,
  cwd: CWD,
  hookEventName: 'PreToolUse',
  workspacePaths: [CWD],
  toolCall
});

const FORMS = {
  codex: {
    call: (tool, {session = SESSION, agent} = {}) => ({
      session_id: session,
      ...(agent ? {agent_id: agent, agent_type: 'default'} : {}),
      cwd: CWD,
      hook_event_name: 'PreToolUse',
      tool_name: `mcp__program_clerk__${tool}`,
      tool_input: ARGS
    }),
    others: {session_id: SESSION, cwd: CWD, tool_name: 'mcp__files__write_file', tool_input: ARGS},
    refusal: ({code, stderr}) => (code === 2 ? stderr : '')
  },
  antigravity: {
    call: (tool, {session = SESSION, agent} = {}) =>
      agy(session, agent, {
        name: 'call_mcp_tool',
        args: {ServerName: 'program-clerk_program-clerk', ToolName: tool, Arguments: ARGS}
      }),
    others: agy(SESSION, undefined, {
      name: 'call_mcp_tool',
      args: {ServerName: 'files', ToolName: 'write_file', Arguments: ARGS}
    }),
    refusal: ({stdout}) => (stdout ? JSON.parse(stdout).reason : '')
  },
  'agent-plugins': {
    // Kiro gives an agent's call as its session's.
    call: (tool, {session = SESSION} = {}) => ({
      session_id: `sess_${session}`,
      cwd: CWD,
      hook_event_name: 'PreToolUse',
      tool_name: 'kiro_powers',
      tool_input: {
        action: 'use',
        powerName: 'program-clerk',
        serverName: 'program-clerk',
        toolName: tool,
        arguments: ARGS
      }
    }),
    others: {
      session_id: `sess_${SESSION}`,
      cwd: CWD,
      tool_name: 'kiro_powers',
      tool_input: {action: 'use', powerName: 'files', serverName: 'files', toolName: 'write_file'}
    },
    session: `sess_${SESSION}`,
    refusal: ({stdout}) => (stdout ? JSON.parse(stdout).reason : '')
  }
};

const grokCall = (name, {session = SESSION, agent} = {}) => ({
  session_id: agent ?? session,
  ...(agent ? {subagentType: 'program-clerk:reflect'} : {}),
  transcript_path: `/home/x/.grok/agent-host/projects/p/agent-transcripts/${session}/${
    agent ? `subagents/${agent}/${agent}` : session
  }.jsonl`,
  cwd: CWD,
  hook_event_name: 'PreToolUse',
  tool_name: name,
  tool_input: {tool_name: name, tool_input: ARGS}
});
FORMS.grok = {
  call: (tool, who) => grokCall(`program-clerk-bridge__${tool}`, who),
  others: grokCall('files__write_file'),
  refusal: ({code, stderr}) => (code === 2 ? stderr : '')
};

const putRun = (env, name, run) => {
  const folder = join(runsDir(env), name);
  mkdirSync(folder, {recursive: true});
  writeFileSync(
    join(folder, RUN),
    JSON.stringify({started: new Date().toISOString(), readers: [], ...run})
  );
  return folder;
};

for (const [name, {call, others, session = SESSION, refusal}] of Object.entries(FORMS))
  test(`${name}: no tool writes to the account from a run's start until its findings are read`, async t => {
    const home = scratch();
    // With no key and no server: the hold is the machine's own.
    const env = hookEnv(home, null);
    const asks = async payload =>
      refusal(await runHook('lease-gate.mjs', payload, env, [`--harness=${name}`]));
    try {
      t.equal(await asks(call('write_file')), '', 'with no run');
      const folder = putRun(env, 'shop-1', {session});
      const said = await asks(call('write_file', {agent: AGENT}));
      t.matchString(said, /^\[pc\] write_file did not run\./, "an agent's call");
      t.doesNotMatchString(said, /\.mjs|\bdrop\b/, 'and names it no way past');
      t.matchString(said, /A \/pc reflect is open .* the person's own words,/);
      putRun(env, 'shop-1', {session, kind: 'rules'});
      const inRules = await asks(call('write_file'));
      t.matchString(inRules, /A \/pc rules is open .* the rules that are the person's alone,/);
      t.matchString(await asks(call('propose_rule')), /did not run/, "the session's own");
      t.matchString(await asks(call('a_new_tool')), /did not run/, 'a tool it does not know');
      t.equal(await asks(call('read_file')), '', 'one that reads goes through');
      t.equal(await asks(others), '', "and another server's");
      t.equal(await asks(call('write_file', {session: AGENT})), '', "and another session's");
      putRun(env, 'shop-1', {session, found: new Date().toISOString()});
      t.equal(await asks(call('write_file')), '', 'once the findings are read');
      rmSync(folder, {recursive: true});
      t.equal(await asks(call('write_file')), '', 'after the end');
    } finally {
      removeAll(home);
    }
  });

const NOTE = 'projects/shop/design/a.md';
const ITEM = ['--title', 'Found words', '--section', 'inbox', '--body', 'x'];
const LOG = 'title: Found words\nsummary: It found words.\n---\nThe words.\n';
const SHELLS = {
  codex: {CODEX_SESSION_ID: SESSION},
  antigravity: {ANTIGRAVITY_CONVERSATION_ID: AGENT, ANTIGRAVITY_ROOT_CONVERSATION_ID: SESSION},
  kiro: {KIRO_SESSION_ID: `sess_${SESSION}`},
  goose: {AGENT_SESSION_ID: '20261216_3'}
};

for (const [name, shell] of Object.entries(SHELLS))
  test(`${name}: no script writes to the account while a run is open, and those that read go on`, async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'shop'));
    const server = await fakeServer({
      'GET /notes/projects/': {body: {files: ['shop/']}},
      'POST /notes/query': {body: {items: [], total: 0}},
      'POST /resolve': {body: {items: [{filePath: 'projects/shop/queue/_about.md'}]}},
      'PUT /notes/projects/shop/queue/*': {body: {}}
    });
    const env = hookEnv(home, server.base, shell);
    const runs = (script, ...args) => runScript(script, args, {cwd: repo, env});
    const writes = () =>
      server.requests.filter(
        q => q.method !== 'GET' && /^\/(?:notes\/projects|data)\//.test(q.path)
      );
    const session = shell.ANTIGRAVITY_ROOT_CONVERSATION_ID ?? Object.values(shell)[0];
    const log = join(home, 'log.txt');
    try {
      const folder = putRun(env, 'shop-1', {session});
      writeFileSync(log, LOG);
      for (const [script, ...args] of [
        ['queue.mjs', 'file', 'shop', ...ITEM],
        ['notes.mjs', 'put', NOTE, '--file', log, '--title', 'A', '--type', 'project'],
        ['wrap.mjs', log]
      ]) {
        const {code, stderr} = await runs(script, ...args);
        t.equal(code, 1, script);
        t.matchString(stderr, /^\[pc\] This command wrote nothing\. A \/pc reflect is open/);
        t.doesNotMatchString(stderr, /\.mjs|\bdrop\b/, 'and names no way past');
      }
      t.deepEqual(writes(), []);
      t.ok(existsSync(log), 'the log waits');
      const listed = await runs('queue.mjs', 'list', 'shop');
      t.deepEqual([listed.code, listed.stdout.trim()], [0, '0 items'], 'a list is read');
      const dropped = await runs('reflect.mjs', 'drop', folder);
      t.deepEqual([dropped.code, existsSync(folder)], [1, true], 'no agent ends the run');
      putRun(env, 'shop-1', {session, found: new Date().toISOString()});
      t.equal(
        (await runs('queue.mjs', 'file', 'shop', ...ITEM)).code,
        0,
        'filed once the findings are read'
      );
      t.equal(writes().length, 1);
    } finally {
      await server.close();
      removeAll(home);
    }
  });

test('a script writes while a run is open where the readers have no shell, and in another session', t => {
  const home = scratch();
  const env = hookEnv(home, null);
  const inShell = more => () => stopInReflect('/proposals', {...env, ...more});
  try {
    putRun(env, 'a', {session: SESSION});
    t.throws(inShell({CODEX_SESSION_ID: SESSION}), 'as it would in Codex');
    for (const name of [
      'CLAUDE_CODE_SESSION_ID',
      'COPILOT_AGENT_SESSION_ID',
      'DEVIN_SESSION_ID',
      'GROK_SESSION_ID'
    ])
      t.doesNotThrow(inShell({[name]: SESSION}), name);
    t.doesNotThrow(inShell({CODEX_SESSION_ID: AGENT}), 'another session');
  } finally {
    removeAll(home);
  }
});

test('a script reads by POST while a run is open, and writes by none of the same routes', t => {
  const home = scratch();
  const env = {...hookEnv(home, null), CODEX_SESSION_ID: SESSION};
  const sent = path => () => stopInReflect(path, env);
  try {
    putRun(env, 'a', {session: SESSION});
    for (const path of [
      '/search/simple?query=a',
      '/tags/nearest',
      '/maintenance/expire-logs?dryRun=1',
      '/maintenance/gc-tags?dryRun=1'
    ])
      t.doesNotThrow(sent(path), path);
    for (const path of [
      '/maintenance/expire-logs',
      '/maintenance/gc-tags',
      '/maintenance/gc-tags?dryRun=0',
      '/tags/taxonomy'
    ])
      t.throws(sent(path), path);
  } finally {
    removeAll(home);
  }
});

test('a run left open holds nothing after a day, nor one that names no session', t => {
  const home = scratch();
  const env = hookEnv(home, null);
  const now = Date.now();
  const at = hours => new Date(now - hours * 3600_000).toISOString();
  try {
    t.deepEqual(openRunsOf(SESSION, env, now), [], 'no folder yet');
    const open = putRun(env, 'a', {session: SESSION, started: at(23)});
    putRun(env, 'b', {session: SESSION, started: at(25)});
    putRun(env, 'c', {session: '', started: at(1)});
    mkdirSync(join(runsDir(env), 'd'));
    t.deepEqual(openRunsOf(SESSION, env, now), [open]);
    t.deepEqual(openRunsOf('', env, now), []);
  } finally {
    removeAll(home);
  }
});

test("antigravity: a tool of the account's goes by its server's two names, or by its own", t => {
  const toolIn = (name, args) =>
    harnessOf(['--harness=antigravity']).payload({toolCall: {name, args}}).account_tool;
  const lazy = ServerName => toolIn('call_mcp_tool', {ServerName, ToolName: 'append'});
  t.equal(lazy('program-clerk_program-clerk'), 'append', "the plugin's");
  t.equal(lazy('program-clerk'), 'append', "the person's own");
  t.equal(lazy('not-program-clerk'), undefined);
  t.equal(toolIn('mcp_program-clerk_program-clerk_write_file', ARGS), 'write_file', 'up front');
  t.equal(toolIn('mcp_program-clerk_write_file', ARGS), 'write_file');
  t.equal(toolIn('mcp_files_write_file', ARGS), undefined);
});

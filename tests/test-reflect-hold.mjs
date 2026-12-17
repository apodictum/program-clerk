// The account's writing tools, refused while `/pc reflect`'s readers hold the person's words, in each harness
// whose readers have them. The payloads are cut from real runs of 2026-12-16: Codex 0.178.0, Antigravity
// CLI 1.5.30, and Kiro CLI 3.11.0.

import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {
  HELD,
  RUN,
  openRunsOf,
  runsDir
} from '../plugins/program-clerk/scripts/lib/reflect-hold.mjs';
import {hookEnv, removeAll, runHook, scratch} from './helpers.mjs';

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
      t.ok(said.includes(`file "${folder}"`) && said.includes(`drop "${folder}"`), 'the ways on');
      t.matchString(await asks(call('propose_rule')), /did not run/, "the session's own");
      t.matchString(await asks(call('a_new_tool')), /did not run/, 'a tool it does not know');
      t.equal(await asks(call('read_file')), '', 'one that reads goes through');
      t.equal(await asks(others), '', "and another server's");
      t.equal(await asks(call('write_file', {session: AGENT})), '', "and another session's");
      writeFileSync(join(folder, HELD), '{}');
      t.equal(await asks(call('write_file')), '', 'after the list');
      rmSync(folder, {recursive: true});
      t.equal(await asks(call('write_file')), '', 'after the end');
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

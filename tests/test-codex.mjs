// With the payloads Codex CLI 0.176.0 sent its probe (tests/containers/codex.sh).

import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {holderOf, sessionOf, sessionTagOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {digestRun} from '../plugins/program-clerk/scripts/lib/digest-run.mjs';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {markStarted, startRan} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {projectState} from './containers/stand-in.mjs';
import {fakeServer, hookEnv, host, makeRepo, removeAll, runHook, scratch} from './helpers.mjs';

const PLUGIN = fileURLToPath(new URL('../plugins/program-clerk/', import.meta.url));
const CODEX = ['--harness=codex'];
// A session id the probe's session had, and one made up for a session started a second after it:
// a UUID v7 opens with the time.
const S1 = '01a26266-946c-72c0-be25-e4cdbb666a05';
const S2 = '01a26266-9a10-7c55-8d2e-55f0c4b1a7e9';

const base = (sessionId, cwd, event) => ({
  session_id: sessionId,
  transcript_path: `/home/tester/.codex/sessions/2026/12/11/rollout-${sessionId}.jsonl`,
  cwd,
  hook_event_name: event,
  model: 'gpt-6.2-sol',
  permission_mode: 'bypassPermissions'
});

const toolCall = (sessionId, cwd, tool_name, command) => ({
  ...base(sessionId, cwd, 'PreToolUse'),
  turn_id: '01a26266-965a-78a0-b2d3-3baf3a702009',
  tool_name,
  tool_use_id: 'call_6b1f2a',
  tool_input: {command}
});

const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');

test("Codex's adapter: an apply_patch's files, and its answers in JSON", t => {
  const codex = harnessOf(CODEX);
  t.equal(codex.name, 'codex');
  const cwd = resolve('/w');
  const add = toolCall(S1, cwd, 'apply_patch', patch('*** Add File: note.txt', '+hi'));
  t.deepEqual(
    codex.payload(add),
    {...add, editTargets: [join(cwd, 'note.txt')]},
    'from the folder'
  );
  t.deepEqual(
    codex.payload(
      toolCall(
        S1,
        cwd,
        'apply_patch',
        patch('*** Update File: a.txt', '*** Move to: sub/b.txt', '@@', '-hi', '+bye')
      )
    ).editTargets,
    [join(cwd, 'a.txt'), join(cwd, 'sub/b.txt')],
    'a file the patch changes and the one it moves to'
  );
  t.deepEqual(
    codex.payload(toolCall(S1, cwd, 'Bash', 'echo hi > a.md')).editTargets,
    [],
    'a shell call is no edit'
  );
  t.deepEqual(
    codex.payload({...base(S1, cwd, 'SessionStart'), source: 'startup'}).editTargets,
    [],
    'a start names no file'
  );
  t.equal(codex.payload({}).cwd, '', 'no folder is text');
  t.deepEqual(codex.editTools, ['apply_patch']);
  t.equal(
    codex.context('SessionStart', '[pc] a line\n'),
    '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"[pc] a line\\n"}}',
    "a start's plain answer opening with [ fails in Codex"
  );
  t.equal(
    codex.context('PostToolUse', 'news'),
    '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"news"}}'
  );
  t.equal(codex.context('PreToolUse', 'news'), '', 'a pre-tool hook answers only a refusal');
  t.equal(codex.context('SessionStart', ''), '');
  t.deepEqual(codex.deny('blocked'), {stdout: '', stderr: 'blocked', exitCode: 2});
  t.deepEqual(
    [codex.toolsReadKeyFile, codex.renewsKey, codex.backgroundHooks, codex.pairsByPrompt],
    [false, true, false, false],
    'the tools sign in with OAuth; no background hook; no /pc pair'
  );
  t.matchString(codex.toolsSignIn, /codex mcp login program-clerk/);
  t.equal(codex.lease.ttlSeconds, undefined, 'released at session end');
});

test("Codex's sessions: CODEX_SESSION_ID names one to scripts, and a UUID v7 by its random end", t => {
  t.equal(sessionOf({CODEX_SESSION_ID: S1}), S1);
  t.equal(sessionOf({CLAUDE_CODE_SESSION_ID: 'c', CODEX_SESSION_ID: S1}), 'c');
  t.equal(S1.slice(0, 8), S2.slice(0, 8), 'two sessions a second apart share the time');
  t.deepEqual([sessionTagOf(S1), sessionTagOf(S2)], ['bb666a05', 'c4b1a7e9']);
  t.notEqual(holderOf(S1), holderOf(S2));
  t.equal(
    sessionTagOf('28c2fc5b-d435-4761-bf90-2306039c8e46'),
    '28c2fc5b',
    'a UUID v4 keeps its head'
  );
});

test("Codex's sign-in: .mcp.json, which it reads too, holds the account's bare address", t => {
  const {mcpServers} = JSON.parse(readFileSync(join(PLUGIN, '.mcp.json'), 'utf8'));
  // Codex names its OAuth client by a hash of the address, and the account takes this one's alone.
  t.equal(mcpServers['program-clerk'].url, 'https://api.programclerk.dev/mcp');
});

test("Codex's manifest names its hooks file, whose commands are one string each", t => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN, '.codex-plugin/plugin.json'), 'utf8'));
  t.equal(manifest.hooks, './hooks/codex.json');
  t.matchString(manifest.description, /^Connects Codex /);
  const {hooks, ...others} = JSON.parse(readFileSync(join(PLUGIN, 'hooks/codex.json'), 'utf8'));
  t.deepEqual(others, {});
  t.deepEqual(Object.keys(hooks).sort(), [
    'PostToolUse',
    'PreToolUse',
    'SessionEnd',
    'SessionStart'
  ]);
  t.deepEqual(
    hooks.PreToolUse.map(group => group.matcher),
    [harnessOf(CODEX).editTools.join('|'), 'mcp__program_clerk__.*'],
    "the gate matches the tools the adapter names, and the account's"
  );
  const handlers = Object.values(hooks).flatMap(groups => groups.flatMap(group => group.hooks));
  // Codex's /hooks review lists each handler by its statusMessage, and as "Unnamed hook" with none.
  const names = handlers.map(handler => handler.statusMessage);
  t.ok(
    names.every(name => typeof name === 'string' && name.startsWith('Program Clerk: ')),
    'each named for the review'
  );
  t.equal(new Set(names).size, names.length, 'no two alike');
  // Codex clamps a SessionEnd hook past 3 s, and its /hooks review lists that as an issue.
  t.deepEqual(
    hooks.SessionEnd.flatMap(group => group.hooks.map(hook => hook.timeout)),
    [3, 3],
    "the end's hooks within Codex's cap"
  );
  for (const {type, command, commandWindows, timeout, statusMessage, ...rest} of handlers) {
    // The rules in full pass Codex's default cut; the hook holds them to its own bound.
    const whole = command.includes('/account-rules.mjs');
    t.deepEqual(rest, whole ? {additionalContextLimit: 0} : {}, 'no other field');
    t.equal(type, 'command');
    t.ok(timeout === 5 || timeout === 3, 'an explicit timeout');
    const [, script, args = ''] =
      /^node "\$\{PLUGIN_ROOT\}\/scripts\/hooks\/([a-z-]+\.mjs)"( --whose=(?:team|me))? --harness=codex$/.exec(
        command
      ) ?? [];
    t.ok(script && existsSync(join(PLUGIN, 'scripts/hooks', script)), command);
    t.equal(
      commandWindows,
      `node "%PLUGIN_ROOT%\\scripts\\hooks\\${script}"${args} --harness=codex`,
      "cmd.exe's form of the same"
    );
  }
});

test("the plugin's hooks with Codex's payloads: the start's context, a second session refused", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer({'POST /notes/query': {body: {items: [], total: 0}}});
  try {
    const env = hookEnv(home, server.base);
    const start = {...base(S1, repo, 'SessionStart'), source: 'startup'};
    let r = await runHook('lease-claim.mjs', start, env, CODEX);
    const claim = server.requests.find(q => q.path === '/leases/claim');
    const {resource} = claim.json;
    t.equal(server.holderOf(resource), `${host}/bb666a05`, 'the first session claims its checkout');
    t.matchString(
      JSON.parse(r.stdout).hookSpecificOutput.additionalContext,
      /^\[pc\] lease: .*claimed \(cwd\)/
    );
    t.equal(claim.json.ttlSeconds, undefined, 'the server default, released at session end');
    t.matchString(claim.agent, /^program-clerk-plugin\/\d+\.\d+\.\d+ \(codex\)$/);
    t.notOk(startRan(S1, env));
    await runHook('session-mark.mjs', start, env, CODEX);
    t.ok(startRan(S1, env), "the start leaves its mark for /pickup's check");

    const add = session =>
      toolCall(session, repo, 'apply_patch', patch('*** Add File: a.md', '+hi'));
    r = await runHook('lease-gate.mjs', add(S2), env, CODEX);
    t.deepEqual([r.code, r.stdout], [2, ''], 'refused by exit 2');
    t.matchString(r.stderr, new RegExp(`^Edit blocked: .* is held by ${host}/bb666a05\\.`));
    r = await runHook('lease-gate.mjs', add(S1), env, CODEX);
    t.deepEqual([r.code, r.stdout, r.stderr], [0, '', ''], "the holder's own edit: no opinion");

    r = await runHook(
      'lease-release.mjs',
      {...base(S1, repo, 'SessionEnd'), reason: 'other'},
      env,
      CODEX
    );
    t.equal(server.holderOf(resource), '', 'SessionEnd releases it');
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('/pickup in a Codex session whose start ran no hook says so, and how to trust them', async t => {
  const home = scratch();
  const cwd = join(home, 'p');
  mkdirSync(cwd);
  const server = await fakeServer({'POST /system/resume-project': {body: projectState('p')}});
  const off = /Codex ran none of this plugin's hooks in this session.*type `\/hooks`/;
  try {
    // A session's variable of the harness that runs the tests would name another session.
    const env = hookEnv(home, server.base, {CODEX_SESSION_ID: S1});
    for (const name of [
      'CLAUDE_CODE_SESSION_ID',
      'ANTIGRAVITY_ROOT_CONVERSATION_ID',
      'ANTIGRAVITY_CONVERSATION_ID',
      'OPENCODE_SESSION_ID',
      'KIRO_SESSION_ID',
      'COPILOT_AGENT_SESSION_ID'
    ])
      delete env[name];
    let {digest} = await digestRun({cwd, env, outageMs: 0});
    t.matchString(digest, off, 'no start mark: the hooks did not run');
    markStarted(S1, env);
    ({digest} = await digestRun({cwd, env, outageMs: 0}));
    t.notOk(off.test(digest), 'the start ran');
    const other = {...env, CODEX_SESSION_ID: '', AGENT_SESSION_ID: '20261207_1'};
    ({digest} = await digestRun({cwd, env: other, outageMs: 0}));
    t.notOk(off.test(digest), "another harness's session: no line");
  } finally {
    await server.close();
    removeAll(home);
  }
});

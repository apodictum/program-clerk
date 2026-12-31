import {existsSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {
  DEFAULT_URL,
  KEY_SCRIPT,
  hashOf,
  sessionOf
} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {callerOf, harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {stampFile} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {
  fakeServer,
  hookEnv,
  host,
  makeRepo,
  NO_HOME,
  removeAll,
  runHook,
  scratch,
  startOf
} from './helpers.mjs';

const AGY = ['--harness=antigravity'];
const CONVERSATION = '0c1d2e3f-4a5b-6c7d-8e9f-a0b1c2d3e4f5';

test('the hooks file names the adapter, and none is Claude Code', t => {
  t.equal(harnessOf([])?.name, 'claude-code');
  t.equal(harnessOf(['--harness=claude-code'])?.name, 'claude-code');
  t.equal(harnessOf(['--other=1', '--harness=claude-code'])?.name, 'claude-code');
  t.equal(harnessOf(['--harness=nope']), null, 'a name no adapter has');
  t.equal(harnessOf(['--harness=']), null, 'an empty name too');
});

test("a script's harness is the one whose agent ran it, by the variable its session has there", t => {
  const id = '53952150-f8c9-4e58-ae9a-b581a20f4bb0';
  const names = {
    CLAUDE_CODE_SESSION_ID: 'claude-code',
    ANTIGRAVITY_CONVERSATION_ID: 'antigravity',
    GROK_SESSION_ID: 'grok',
    OPENCODE_SESSION_ID: 'opencode',
    KIRO_SESSION_ID: 'agent-plugins',
    COPILOT_AGENT_SESSION_ID: 'copilot',
    CODEX_SESSION_ID: 'codex',
    DEVIN_SESSION_ID: 'devin',
    AGENT_SESSION_ID: 'goose'
  };
  for (const [name, harness] of Object.entries(names)) {
    t.equal(callerOf([], {[name]: id}).name, harness, name);
    t.equal(sessionOf({...NO_HOME, [name]: id}), id, `${name} names the session too`);
    const inside = {CLAUDE_CODE_SESSION_ID: 'c', [name]: id};
    t.equal(callerOf([], inside).name, 'claude-code', 'both read the same variable first');
  }
  t.equal(callerOf([], {DEVIN_TRACEPARENT: '00-1-2-01'}).name, 'devin');
  t.equal(callerOf([], {}).name, 'claude-code', "a person's terminal");
});

test("a hook's harness is the one its hooks file names, whatever shell started it", t => {
  const outer = {CLAUDE_CODE_SESSION_ID: 'c', AGENT_SESSION_ID: 'a'};
  t.equal(callerOf(['--harness=codex'], outer).name, 'codex');
  t.equal(callerOf([], {...outer, GROK_HOOK_EVENT: 'Stop'}).name, 'grok');
  t.equal(callerOf(['--harness=nope'], {AGENT_SESSION_ID: 'a'}).name, 'claude-code');
});

test("Claude Code's payload gains the edit's targets, and nothing else changes", t => {
  const claude = harnessOf([]);
  const raw = {session_id: 's', cwd: '/w', tool_name: 'Edit', tool_input: {file_path: '/w/a.md'}};
  t.deepEqual(claude.payload(raw), {...raw, editTargets: ['/w/a.md']});
  t.deepEqual(claude.payload({tool_input: {notebook_path: '/w/n.ipynb'}}).editTargets, [
    '/w/n.ipynb'
  ]);
  t.deepEqual(claude.payload({tool_input: {file_path: ''}}).editTargets, [], 'an empty path');
  t.deepEqual(claude.payload({tool_input: {file_path: 7}}).editTargets, [], 'a path not text');
  t.deepEqual(claude.payload({}).editTargets, [], 'no tool input');
});

test("Claude Code's answers: plain text at a session's start, JSON after or with a text for the screen, exit 2 to refuse", t => {
  const claude = harnessOf([]);
  t.equal(claude.context('SessionStart', '[pc] a line\n'), '[pc] a line\n');
  for (const harness of [claude, harnessOf(['--harness=codex'])])
    t.deepEqual(
      JSON.parse(harness.context('SessionStart', '[pc] a line\n', {plain: 'Act.'})),
      {
        systemMessage: 'Program Clerk: Act.',
        hookSpecificOutput: {hookEventName: 'SessionStart', additionalContext: '[pc] a line\n'}
      },
      `${harness.name}: JSON with what the person must act on`
    );
  t.deepEqual(JSON.parse(claude.context('PostToolUse', 'news')), {
    hookSpecificOutput: {hookEventName: 'PostToolUse', additionalContext: 'news'}
  });
  const before = process.env.CLAUDE_CODE_ENTRYPOINT;
  try {
    const display = {plain: 'plain', styled: '\u001b[1mstyled\u001b[0m'};
    process.env.CLAUDE_CODE_ENTRYPOINT = 'cli';
    t.equal(
      JSON.parse(claude.context('UserPromptSubmit', 'ctx', display)).systemMessage,
      display.styled,
      'a terminal draws the styled text'
    );
    process.env.CLAUDE_CODE_ENTRYPOINT = 'sdk-ts';
    t.equal(
      JSON.parse(claude.context('UserPromptSubmit', 'ctx', display)).systemMessage,
      'plain',
      'anything else gets the plain text'
    );
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT;
    else process.env.CLAUDE_CODE_ENTRYPOINT = before;
  }
  t.deepEqual(claude.deny('blocked'), {stdout: '', stderr: 'blocked', exitCode: 2});
});

test('a hook told a harness no adapter has does nothing and exits 0', async t => {
  const home = scratch();
  const main = makeRepo(join(home, 'main-name'));
  const server = await fakeServer({
    'GET /projects/main-name/rules': {body: {text: '[pc] the rules'}}
  });
  const env = hookEnv(home, server.base);
  try {
    // A payload past the pipe's buffer, which a hook that leaves unread closes on its writer.
    const unread = {cwd: main, pad: 'x'.repeat(1 << 20)};
    let r = await runHook('rules.mjs', unread, env, ['--harness=nope']);
    t.deepEqual([r.code, r.stdout, r.stderr], [0, '', '']);
    t.equal(server.requests.length, 0, 'no call made');
    r = await runHook('rules.mjs', {cwd: main}, env, ['--harness=claude-code']);
    t.equal(r.stdout, '[pc] the rules\n', 'the named default answers as no flag does');
  } finally {
    await server.close();
    removeAll(home);
  }
});

const PLUGIN = fileURLToPath(new URL('../plugins/program-clerk/', import.meta.url));

// Codex and Copilot read the default hooks/hooks.json, and would run Claude Code's hooks wrongly.
test("Claude Code's hooks are at the path its manifest names, and nothing is at the default", t => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8'));
  t.equal(manifest.hooks, './hooks/claude.json');
  t.notOk(existsSync(join(PLUGIN, 'hooks/hooks.json')), 'the default path is empty');
  const {hooks} = JSON.parse(readFileSync(join(PLUGIN, 'hooks/claude.json'), 'utf8'));
  t.equal(
    hooks.PreToolUse.map(group => group.matcher).join(),
    harnessOf([]).editTools.join('|'),
    'the gate matches the tools the adapter names'
  );
  const commands = Object.values(hooks).flatMap(groups => groups.flatMap(group => group.hooks));
  t.ok(commands.length > 0, 'hooks to run');
  for (const hook of commands) {
    t.deepEqual([hook.type, hook.command], ['command', 'node'], 'exec form');
    t.matchString(hook.args[0], /^\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/hooks\/[a-z-]+\.mjs$/);
    t.ok(hook.timeout > 0, 'an explicit timeout');
  }
});

test("Claude Code's hooks name only events its older versions know, which drop the file for another", t => {
  const {hooks} = JSON.parse(readFileSync(join(PLUGIN, 'hooks/claude.json'), 'utf8'));
  const known = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SessionEnd'];
  t.deepEqual(
    Object.keys(hooks).filter(event => !known.includes(event)),
    []
  );
});

// grok loads a field it doesn't support without it, and says "Hooks loaded with 4 errors" at each start. It
// shows a prompt hook's first few hundred characters, and gives its model none.
test("grok's hooks are Claude Code's, in the fields grok takes, but for three it has no use for", t => {
  const read = path => JSON.parse(readFileSync(join(PLUGIN, path), 'utf8'));
  t.equal(read('.grok-plugin/plugin.json').hooks, './hooks/grok.json');
  const listed = file =>
    Object.entries(read(file).hooks).flatMap(([event, groups]) =>
      groups.flatMap(({matcher, hooks}) => hooks.map(hook => ({event, matcher, ...hook})))
    );
  const own = listed('hooks/grok.json');
  const fields = new Set(['event', 'matcher', 'type', 'command', 'args', 'timeout']);
  t.deepEqual(
    own.flatMap(hook => Object.keys(hook).filter(key => !fields.has(key))),
    []
  );
  // the account's tools too, which `/pc reflect`'s readers have there
  const account = '|(mcp__)?program-clerk.*__.*';
  const nameOf = ({event, matcher = '', args, timeout}) =>
    [event, matcher.replace(account, ''), ...args, timeout].join('\t');
  t.ok(own.some(({matcher}) => matcher?.endsWith(account)));
  const left = listed('hooks/claude.json').filter(
    hook => !/\/(?:model-seen|digest-prepare|digest)\.mjs$/.test(hook.args[0])
  );
  t.deepEqual(own.map(nameOf), left.map(nameOf));
});

test("Antigravity's payload: the conversation, the workspace, and an edit's target", t => {
  const agy = harnessOf(AGY);
  const call = (name, args, extra = {}) => ({
    conversationId: CONVERSATION,
    toolCall: {name, args},
    ...extra
  });
  t.deepEqual(
    agy.payload(call('write_file', {Path: '/w/a.md'}, {cwd: '/w', workspacePaths: ['/x']})),
    {session_id: CONVERSATION, cwd: '/w', tool_name: 'write_file', editTargets: ['/w/a.md']}
  );
  t.deepEqual(
    agy.payload(call('edit_file', {Path: 'a.md'}, {cwd: '/w'})).editTargets,
    [resolve('/w', 'a.md')],
    'a relative path, against the workspace'
  );
  t.equal(agy.payload({workspacePaths: ['/x']}).cwd, '/x', 'the first workspace with no cwd');
  t.deepEqual(
    agy.payload(call('edit_file', {Path: 'a.md'})).editTargets,
    [],
    'a relative path with no workspace'
  );
  t.deepEqual(
    agy.payload(call('read_file', {Path: '/w/a.md'}, {cwd: '/w'})).editTargets,
    [],
    'a tool that does not edit'
  );
  t.deepEqual(agy.payload({}), {session_id: '', cwd: '', tool_name: '', editTargets: []});
});

test("Antigravity's answers: injected steps, and a refusal on stdout with exit 0", t => {
  const agy = harnessOf(AGY);
  const steps = text => ({injectSteps: [{systemMessage: {systemMessage: text}}]});
  t.deepEqual(JSON.parse(agy.context('SessionStart', '[pc] a line\n')), steps('[pc] a line\n'));
  t.deepEqual(
    JSON.parse(agy.context('PostToolUse', 'news', {plain: 'plain', styled: 'styled'})),
    steps('news'),
    'no display of its own'
  );
  const {stdout, stderr, exitCode} = agy.deny('blocked');
  t.deepEqual(
    [JSON.parse(stdout), stderr, exitCode],
    [{decision: 'deny', reason: 'blocked'}, '', 0]
  );
});

test("Antigravity's hooks: one named group, run from the plugin's folder, the adapter's edit tools", t => {
  const groups = JSON.parse(readFileSync(join(PLUGIN, 'hooks.json'), 'utf8'));
  t.deepEqual(Object.keys(groups), ['program-clerk'], 'one group, never one named "hooks"');
  const events = groups['program-clerk'];
  t.deepEqual(Object.keys(events).sort(), [
    'PostToolUse',
    'PreInvocation',
    'PreToolUse',
    'SessionStart'
  ]);
  t.deepEqual(
    events.PreToolUse.map(group => group.matcher),
    [harnessOf(AGY).editTools.join('|'), 'call_mcp_tool|mcp_.*program-clerk_.*', 'run_command'],
    "the gate matches the tools the adapter reads, and the account's, and the one question the shell"
  );
  t.deepEqual(
    events.PostToolUse.map(group => group.matcher),
    ['run_command']
  );
  const commands = [
    ...events.SessionStart,
    ...events.PreInvocation,
    ...[...events.PreToolUse, ...events.PostToolUse].flatMap(group => group.hooks)
  ];
  for (const hook of commands) {
    t.equal(hook.type, 'command');
    // A shell runs the line as written; on Windows, cmd.exe skips one with double quotes.
    const script =
      /^node \.\/scripts\/hooks\/([a-z-]+\.mjs)(?: --whose=(?:team|me)| --after)? --harness=antigravity$/.exec(
        hook.command
      )?.[1];
    t.ok(script && existsSync(join(PLUGIN, 'scripts/hooks', script)), hook.command);
    t.ok(hook.timeout > 0, 'an explicit timeout');
  }
});

test("every harness's start runs the same hooks", t => {
  const files = {
    'Claude Code': 'plugins/program-clerk/hooks/claude.json',
    grok: 'plugins/program-clerk/hooks/grok.json',
    Codex: 'plugins/program-clerk/hooks/codex.json',
    Antigravity: 'plugins/program-clerk/hooks.json',
    Goose: 'hooks/hooks.json',
    'Agent Plugins': 'agent-plugins/program-clerk/hooks.json',
    Copilot: 'copilot/program-clerk/com.github.copilot/hooks/hooks.json',
    Devin: 'devin/program-clerk/hooks.json'
  };
  const all = [
    'lease-claim',
    'brief',
    'account-rules',
    'account-rules',
    'rules',
    'session-mark',
    'key-renew'
  ];
  // Goose shows a start's lines to the person alone, whose own rules and team's are for the model.
  const expected = {Goose: all.filter(name => name !== 'account-rules')};
  // Claude Code alone runs a hook in the background.
  const more = {'Claude Code': ['model-seen', 'digest-prepare']};
  for (const [name, path] of Object.entries(files)) {
    const file = JSON.parse(readFileSync(join(PLUGIN, '../..', path), 'utf8'));
    const events = file.hooks ?? file['program-clerk'];
    const [start] = Object.keys(events).filter(event => /^sessionstart$/i.test(event));
    const run = [...JSON.stringify(events[start]).matchAll(/hooks\/([a-z-]+)\.mjs/g)];
    t.deepEqual(
      run.map(([, script]) => script),
      [...(expected[name] ?? all), ...(more[name] ?? [])],
      name
    );
  }
});

test('the manifests name one plugin and version, and both harnesses reach one MCP endpoint', t => {
  const read = path => JSON.parse(readFileSync(join(PLUGIN, path), 'utf8'));
  const claude = read('.claude-plugin/plugin.json');
  const agy = read('.antigravity-plugin/plugin.json');
  t.deepEqual([agy.name, agy.version], [claude.name, claude.version]);
  const codex = read('.codex-plugin/plugin.json');
  t.deepEqual([codex.name, codex.version], [claude.name, claude.version], "Codex's");
  const grok = read('.grok-plugin/plugin.json');
  t.deepEqual([grok.name, grok.version], [claude.name, claude.version], "grok's");
  const goose = JSON.parse(readFileSync(join(PLUGIN, '../../.goose-plugin/plugin.json'), 'utf8'));
  t.deepEqual([goose.name, goose.version], [claude.name, claude.version], "Goose's, at the root");
  const devin = JSON.parse(
    readFileSync(join(PLUGIN, '../../devin/program-clerk/.devin-plugin/plugin.json'), 'utf8')
  );
  t.deepEqual([devin.name, devin.version], [claude.name, claude.version], "Devin's package");
  const ap = JSON.parse(
    readFileSync(join(PLUGIN, '../../agent-plugins/program-clerk/plugin.json'), 'utf8')
  );
  t.deepEqual([ap.name, ap.version], [claude.name, claude.version], 'the Agent Plugins package');
  const copilot = JSON.parse(
    readFileSync(join(PLUGIN, '../../copilot/program-clerk/plugin.json'), 'utf8')
  );
  t.deepEqual([copilot.name, copilot.version], [claude.name, claude.version], "Copilot's package");
  const claudeServer = read('.mcp.json').mcpServers['program-clerk'];
  const agyServer = read('mcp_config.json').mcpServers['program-clerk'];
  t.equal(agyServer.serverUrl, claudeServer.url);
  t.deepEqual(Object.keys(agyServer), ['serverUrl'], "Antigravity's OAuth sign-in: no key");
  // `claude plugin validate` lists the declared hosts for the plugin directory's review.
  const hosts = claude.network?.hosts ?? [];
  for (const url of [DEFAULT_URL, claudeServer.url])
    t.ok(hosts.includes(new URL(url).host), `${new URL(url).host} declared`);
});

test("a person types four commands and /pc; the queue, handoff, and notes skills are the agents'", t => {
  const agentsOnly = ['handoff', 'notes', 'queue'];
  for (const name of readdirSync(join(PLUGIN, 'skills'))) {
    const text = readFileSync(join(PLUGIN, 'skills', name, 'SKILL.md'), 'utf8');
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
    t.equal(/^user-invocable: false$/m.test(front), agentsOnly.includes(name), name);
    t.notOk(/\/(queue|handoff|notes)\b/.test(front), `${name} names no command only agents load`);
  }
  const goose = JSON.parse(readFileSync(join(PLUGIN, '../../.goose-plugin/plugin.json'), 'utf8'));
  t.matchString(goose.description, /\(pickup, wrap, sweep, ingest, pc\)/, "Goose's manifest");
});

test('an Antigravity session takes a 20-minute lease from its workspace, and none without one', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer({'POST /notes/query': {body: {items: [], total: 0}}});
  const env = hookEnv(home, server.base);
  const me = `${host}/${CONVERSATION.slice(0, 8)}`;
  const posts = path => server.requests.filter(q => q.path === path);
  try {
    let r = await runHook('lease-claim.mjs', {conversationId: CONVERSATION}, env, AGY);
    t.deepEqual([r.code, r.stdout], [0, ''], 'no workspace: silent');
    t.equal(posts('/leases/claim').length, 0, 'and no claim, though the hook runs in a checkout');

    r = await runHook(
      'lease-claim.mjs',
      {conversationId: CONVERSATION, workspacePaths: [repo]},
      env,
      AGY
    );
    const [claim] = posts('/leases/claim');
    t.deepEqual([claim?.json.holder, claim?.json.ttlSeconds], [me, 1200], 'a short lease');
    t.matchString(
      claim.agent,
      /^program-clerk-plugin\/\d+\.\d+\.\d+ \(antigravity\)$/,
      "the agent named after the version, for the server's update notice"
    );
    const text = JSON.parse(r.stdout).injectSteps[0].systemMessage.systemMessage;
    t.matchString(text, /claimed \(cwd\) as \S+ \(TTL 20m\)\./);
    t.matchString(
      text,
      /while this session is idle, another one here can take it, and it lapses within 20 minutes of quiet\./
    );

    const {resource} = claim.json;
    const lease = join(home, 'cache', 'program-clerk', 'lease', hashOf(resource));
    writeFileSync(stampFile(me, resource, env), '0');
    rmSync(lease, {force: true});
    r = await runHook('after-tool.mjs', {conversationId: CONVERSATION, cwd: repo}, env, AGY);
    const [renew] = posts('/leases/renew');
    t.deepEqual([r.stdout, renew?.json.ttlSeconds], ['', 1200], 'a renewal keeps it short');
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('the gate refuses on Antigravity in a deny answer with exit 0, and prints nothing to allow', async t => {
  const home = scratch();
  const held = makeRepo(join(home, 'held'));
  const free = makeRepo(join(home, 'free'));
  const server = await fakeServer({'POST /notes/query': {body: {items: [], total: 0}}});
  const env = hookEnv(home, server.base);
  const edit = (cwd, name, Path) => ({
    conversationId: CONVERSATION,
    cwd,
    toolCall: {name, args: {Path}}
  });
  try {
    await runHook('lease-claim.mjs', {session_id: 'bbbb2222beef', cwd: held}, env);
    let r = await runHook('lease-gate.mjs', edit(held, 'write_file', 'a.md'), env, AGY);
    const answer = JSON.parse(r.stdout || '{}');
    t.deepEqual([r.code, r.stderr, answer.decision], [0, '', 'deny']);
    t.matchString(answer.reason ?? '', /^Edit blocked: \S+ is held by \S+\/bbbb2222\./);
    t.matchString(answer.reason ?? '', /takeoverAfter: 3600, ttlSeconds: 1200\}\)/);

    r = await runHook('lease-gate.mjs', edit(held, 'read_file', 'a.md'), env, AGY);
    t.deepEqual([r.code, r.stdout, r.stderr], [0, '', ''], 'a tool that does not edit passes');

    r = await runHook('lease-gate.mjs', edit(free, 'edit_file', 'b.md'), env, AGY);
    t.deepEqual([r.code, r.stdout, r.stderr], [0, '', ''], 'an edit of its own checkout passes');
    t.equal(
      server.requests.filter(q => q.path === '/leases/claim').at(-1)?.json.ttlSeconds,
      1200,
      'having claimed it short'
    );
  } finally {
    await server.close();
    removeAll(home);
  }
});

// grok sends Claude Code's payload fields beside its own: these are cut from what grok 2.0.13 sent.
const GROK_SESSION = 'c6b1d8c6-428e-47f8-a234-7a951861b5cd';
const grokEnv = (env, event) => ({...env, GROK_HOOK_EVENT: event});
const grokTool = (cwd, tool_name, tool_input) => ({
  hook_event_name: 'PreToolUse',
  session_id: GROK_SESSION,
  cwd,
  tool_name,
  tool_input
});

test("grok's variable names its adapter: Claude Code's payload and answers, grok's edit tools", t => {
  t.equal(harnessOf([], {GROK_HOOK_EVENT: 'PreToolUse'})?.name, 'grok');
  t.equal(harnessOf(['--harness=antigravity'], {GROK_HOOK_EVENT: 'x'})?.name, 'antigravity');
  t.equal(harnessOf([], {})?.name, 'claude-code');
  const grok = harnessOf([], {GROK_HOOK_EVENT: 'PreToolUse'});
  t.deepEqual(grok.editTools, ['write', 'search_replace']);
  t.deepEqual(
    [grok.toolsReadKeyFile, grok.renewsKey],
    [true, true],
    'its MCP tools read the key file through the bridge, and the key file renews'
  );
  const write = grokTool('/w', 'write', {file_path: '/w/a.md', content: 'hi\n'});
  t.deepEqual(grok.payload(write).editTargets, ['/w/a.md']);
  const change = grokTool('/w', 'search_replace', {
    new_string: 'bye',
    old_string: 'hi',
    file_path: '/w/a.md'
  });
  t.deepEqual(grok.payload(change).editTargets, ['/w/a.md']);
  t.deepEqual(JSON.parse(grok.context('PostToolUse', 'news')), {
    hookSpecificOutput: {hookEventName: 'PostToolUse', additionalContext: 'news'}
  });
  t.deepEqual(grok.deny('blocked'), {stdout: '', stderr: 'blocked', exitCode: 2});
  t.deepEqual([grok.startWaitsForTool, harnessOf([], {}).startWaitsForTool], [true, false]);
  t.equal(grok.backgroundHooks, false, 'whether grok runs a hook in the background is unread');
});

test("the gate refuses grok's write and search_replace into a checkout another session holds", async t => {
  const home = scratch();
  const held = makeRepo(join(home, 'held'));
  const free = makeRepo(join(home, 'free'));
  const server = await fakeServer({'POST /notes/query': {body: {items: [], total: 0}}});
  const env = hookEnv(home, server.base);
  const gate = (cwd, tool, input) =>
    runHook('lease-gate.mjs', grokTool(cwd, tool, input), grokEnv(env, 'PreToolUse'));
  try {
    await runHook('lease-claim.mjs', {session_id: 'bbbb2222beef', cwd: held}, env);
    let r = await gate(held, 'write', {file_path: join(held, 'a.md'), content: 'hi\n'});
    t.equal(r.code, 2, 'write');
    t.matchString(r.stderr, /^Edit blocked: \S+ is held by \S+\/bbbb2222\./);
    r = await gate(held, 'search_replace', {
      new_string: 'bye',
      old_string: 'hi',
      file_path: join(held, 'a.md')
    });
    t.equal(r.code, 2, 'search_replace');
    r = await gate(held, 'read', {file_path: join(held, 'a.md')});
    t.deepEqual([r.code, r.stderr], [0, ''], 'a tool that does not edit passes');
    r = await gate(free, 'write', {file_path: join(free, 'b.md'), content: 'hi\n'});
    t.deepEqual([r.code, r.stderr], [0, ''], 'an edit of a checkout no one holds passes');
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("on grok, the session's start lines wait for its first tool's result, with or without a key", async t => {
  const home = scratch();
  const main = makeRepo(join(home, 'main-name'));
  const server = await fakeServer({
    'GET /projects/main-name/rules': {body: {text: '[pc] the rules'}},
    'GET /system/app': {body: {url: 'https://app.pc.example/'}}
  });
  const env = hookEnv(home, server.base);
  const start = {hook_event_name: 'SessionStart', session_id: GROK_SESSION, cwd: main};
  const tool = grokTool(main, 'write', {file_path: join(main, 'a.md'), content: 'hi\n'});
  const context = r => JSON.parse(r.stdout || '{}').hookSpecificOutput?.additionalContext ?? '';
  try {
    let r = await runHook('rules.mjs', start, grokEnv(env, 'SessionStart'));
    t.deepEqual([r.code, r.stdout], [0, ''], 'nothing at the start, which grok drops');
    r = await runHook('after-tool.mjs', tool, grokEnv(env, 'PostToolUse'));
    t.equal(context(r), '[pc] the rules', "with the first tool's result");
    r = await runHook('after-tool.mjs', tool, grokEnv(env, 'PostToolUse'));
    t.equal(r.stdout, '', 'once');
    r = await runHook('rules.mjs', {...start, session_id: 'aaaa1111beef'}, env);
    t.equal(r.stdout, '[pc] the rules\n', 'Claude Code reads them at the start');

    const keyless = hookEnv(home, null, {PROGRAM_CLERK_URL: server.base});
    r = await runHook('brief.mjs', start, grokEnv(keyless, 'SessionStart'));
    t.deepEqual([r.code, r.stdout], [0, '']);
    r = await runHook('after-tool.mjs', tool, grokEnv(keyless, 'PostToolUse'));
    t.matchString(
      context(r),
      /^\[pc\] Program Clerk has no key, so this session runs without its tools, .*in a terminal of their own/,
      "the no-key line too, in grok's own steps: its tools read the key file through the bridge"
    );
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('a session with no key says so, naming the script that saves it, and which tools need it', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer({'GET /system/app': {body: {url: 'https://app.pc.example/'}}});
  try {
    let r = await runHook(
      'brief.mjs',
      {conversationId: CONVERSATION, cwd: repo},
      hookEnv(home, null, {PROGRAM_CLERK_URL: server.base}),
      AGY
    );
    const text = JSON.parse(r.stdout || '{}').injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
    t.matchString(text, /^\[pc\] Program Clerk's hooks found no key/);
    t.ok(
      text.includes(`run \`node "${KEY_SCRIPT}" pair\` in a terminal`),
      "the plugin's own script"
    );
    t.ok(text.includes('`/mcp`, then Authenticate on program-clerk'), 'how its tools sign in');
    t.ok(text.includes('https://app.pc.example/ui/keys'), 'the Keys page, on the app it names');

    r = await runHook(
      'brief.mjs',
      {session_id: 'aaaa1111beef', cwd: repo},
      hookEnv(home, null, {PROGRAM_CLERK_URL: server.base})
    );
    t.equal(r.code, 0);
    t.matchString(
      startOf(r.stdout).context,
      /^\[pc\] Program Clerk has no key, /,
      'Claude Code says so too'
    );
    t.ok(r.stdout.includes('type `/pc pair`'), "Claude Code's prompt");
    t.ok(r.stdout.includes('runs without its tools, a lease'), 'its tools read the file too');
  } finally {
    await server.close();
    removeAll(home);
  }
});

// Claude Code fills `${CLAUDE_PLUGIN_ROOT}` in a skill's body alone: a reference a sub-agent opens, and
// every file on another harness, reach the agent as written.
test("every skill file that names the plugin's root says what it stands for", t => {
  const LEVELS = {2: 'two', 3: 'three'};
  const files = ['skills', 'agents'].flatMap(dir =>
    readdirSync(join(PLUGIN, dir), {recursive: true})
      .filter(path => path.endsWith('.md'))
      .map(path => join(PLUGIN, dir, path))
  );
  const naming = files.filter(file => readFileSync(file, 'utf8').includes('${CLAUDE_PLUGIN_ROOT}'));
  t.ok(naming.length > 0, 'files that name it');
  for (const file of naming) {
    const levels = LEVELS[relative(PLUGIN, dirname(file)).split(sep).length];
    // Prettier wraps a paragraph at any space.
    t.ok(
      readFileSync(file, 'utf8')
        .replace(/\s+/g, ' ')
        .includes(
          `Where \`\${CLAUDE_PLUGIN_ROOT}\` still shows as written below, replace it with the plugin's folder, ${levels} levels above this file's folder, before you run a command or open a path that holds it.`
        ),
      relative(PLUGIN, file)
    );
  }
});

// `npx skills add` copies a skill's folder alone, with no hook, tool, or script of the plugin.
test('a skill copied without the plugin is kept out of listings, and says what is missing', t => {
  for (const name of readdirSync(join(PLUGIN, 'skills'))) {
    const text = readFileSync(join(PLUGIN, 'skills', name, 'SKILL.md'), 'utf8');
    // Text, as the Agent Skills standard has it: Copilot loads no skill with another value.
    t.ok(/^metadata: \{internal: 'true'\}$/m.test(text.split(/^---$/m)[1]), `${name}: internal`);
    t.ok(
      text
        .replace(/\s+/g, ' ')
        .includes(
          "When that folder has no `scripts/key.mjs`, the plugin isn't installed and this skill can't work: say so, and that https://github.com/apodictum/program-clerk#install has the steps."
        ),
      `${name}: says so`
    );
  }
});

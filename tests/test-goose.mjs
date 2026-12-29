// With payloads cut from the `HookContext` of Goose 1.62.0's source.

import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {holderOf, sessionOf, sessionTagOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {digestRun} from '../plugins/program-clerk/scripts/lib/digest-run.mjs';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {markRulesGiven, rulesGiven} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {projectState} from './containers/stand-in.mjs';
import {
  fakeServer,
  hookEnv,
  host,
  makeRepo,
  NO_HOME,
  removeAll,
  runHook,
  scratch
} from './helpers.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const GOOSE = ['--harness=goose'];
const S1 = '20261207_1';
const S2 = '20261207_2';

const tool = (session_id, working_dir, tool_name, tool_input) => ({
  event: 'PreToolUse',
  session_id,
  matcher_context: tool_name,
  tool_call_id: 'call_1',
  tool_name,
  tool_input,
  working_dir
});

test("Goose's adapter: working_dir as the folder, the edit's path, a banner, Claude Code's refusal", t => {
  const goose = harnessOf(GOOSE);
  t.equal(goose.name, 'goose');
  t.deepEqual(goose.payload(tool(S1, '/w', 'write', {path: 'a.md', content: 'hi'})), {
    session_id: S1,
    cwd: '/w',
    tool_name: 'write',
    editTargets: ['/w/a.md']
  });
  t.deepEqual(
    goose.payload(tool(S1, '/w', 'edit', {path: '/abs/b.md', before: 'a', after: 'b'})).editTargets,
    ['/abs/b.md']
  );
  t.deepEqual(
    goose.payload(tool(S1, 'C:\\w', 'write', {path: 'sub\\a.md'})).editTargets,
    ['C:/w/sub/a.md'],
    'in Unix form'
  );
  t.deepEqual(goose.payload(tool(S1, '/w', 'shell', {command: 'ls'})).editTargets, []);
  t.deepEqual(
    goose.payload({event: 'SessionStart', session_id: S1}),
    {session_id: S1, cwd: '', tool_name: '', editTargets: []},
    'a client-opened start names no folder'
  );
  t.ok(goose.readsRules, "it takes none of the plugin's agents");
  t.equal(goose.context('SessionStart', '[pc] a line\n'), '{"banner":"[pc] a line"}');
  t.equal(goose.context('PostToolUse', 'news'), '', "a PreToolUse hook's stdout is its decision");
  t.deepEqual(goose.deny('blocked'), {stdout: '', stderr: 'blocked', exitCode: 2});
  t.deepEqual(
    [goose.toolsReadKeyFile, goose.renewsKey, goose.backgroundHooks, goose.lease.ttlSeconds],
    [true, true, false, undefined],
    'tools on the key file, a renewal of its own, the lease released at session end'
  );
});

test("Goose's sessions: AGENT_SESSION_ID names one to scripts, and a whole id names its holder", t => {
  t.equal(sessionOf({...NO_HOME, AGENT_SESSION_ID: S1}), S1);
  t.equal(sessionTagOf(S1), S1, "the day alone would name every session that day's");
  t.notEqual(holderOf(S1), holderOf(S2));
  t.notEqual(holderOf('20261206_1'), holderOf(S1));
});

test("Goose's hooks file and manifest at the root run the plugin's hooks and name its skills", t => {
  const manifest = JSON.parse(readFileSync(join(ROOT, '.goose-plugin/plugin.json'), 'utf8'));
  t.equal(manifest.name, 'program-clerk');
  // Goose 1.61.1 refuses a component path that does not start with './'.
  t.ok(manifest.skills.startsWith('./'), 'a path Goose takes');
  t.ok(existsSync(join(ROOT, manifest.skills, 'pickup', 'SKILL.md')), 'the skills folder');
  const {url} = JSON.parse(readFileSync(join(ROOT, 'plugins/program-clerk/.mcp.json'), 'utf8'))
    .mcpServers['program-clerk'];
  t.deepEqual(
    manifest.mcpServers,
    {
      'program-clerk': {
        command: 'node',
        args: [
          '${PLUGIN_ROOT}/plugins/program-clerk/scripts/mcp-bridge.mjs',
          ...GOOSE,
          '--toolset',
          url
        ]
      }
    },
    "the account's tools, through the plugin's bridge"
  );
  t.ok(existsSync(join(ROOT, 'plugins/program-clerk/scripts/mcp-bridge.mjs')), 'the bridge');
  const {hooks} = JSON.parse(readFileSync(join(ROOT, 'hooks/hooks.json'), 'utf8'));
  t.deepEqual(Object.keys(hooks).sort(), [
    'PostToolUse',
    'PreToolUse',
    'SessionEnd',
    'SessionStart'
  ]);
  t.deepEqual(
    hooks.PreToolUse.map(rule => rule.matcher),
    ['^(write|edit)$'],
    "the gate matches the adapter's edit tools"
  );
  for (const rule of Object.values(hooks).flat())
    for (const hook of rule.hooks) {
      const script =
        /^node "\$\{PLUGIN_ROOT\}\/plugins\/program-clerk\/scripts\/hooks\/([a-z-]+\.mjs)" --harness=goose$/.exec(
          hook.command
        )?.[1];
      t.ok(
        script && existsSync(join(ROOT, 'plugins/program-clerk/scripts/hooks', script)),
        hook.command
      );
      t.ok(hook.timeout > 0, 'an explicit timeout');
    }
});

const settingsRoute = {
  'POST /notes/query': ({json}) =>
    json?.folder === 'program-clerk'
      ? {body: {folder: 'program-clerk', items: [], total: 0}}
      : {body: {items: []}}
};

test("the real hooks with Goose's payloads: a start's banner, and a second session refused", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const key = `repo:github.com/example/repo@${host}:${repo}`;
  const server = await fakeServer(settingsRoute);
  try {
    const env = hookEnv(home, server.base);
    const start = {event: 'SessionStart', session_id: S1, working_dir: repo};
    let r = await runHook('lease-claim.mjs', start, env, GOOSE);
    t.equal(server.holderOf(key), `${host}/${S1}`, 'the first session claims its checkout');
    const banner = JSON.parse(r.stdout).banner;
    t.matchString(banner, /^\[pc\] lease: .*claimed \(cwd\)/, 'its line as a banner');
    t.equal(server.requests.find(q => q.path === '/leases/claim')?.json.ttlSeconds, undefined);

    const write = tool(S2, repo, 'write', {path: 'a.md', content: 'hi'});
    r = await runHook('lease-gate.mjs', write, env, GOOSE);
    t.deepEqual([r.code, r.stdout], [2, ''], 'refused by exit 2, nothing on stdout');
    t.matchString(r.stderr, new RegExp(`^Edit blocked: .* is held by ${host}/${S1}\\.`));

    r = await runHook('lease-gate.mjs', tool(S1, repo, 'write', {path: 'a.md'}), env, GOOSE);
    t.deepEqual([r.code, r.stdout], [0, ''], "the holder's own edit: a clean allow");

    r = await runHook('lease-release.mjs', {event: 'SessionEnd', session_id: S1}, env, GOOSE);
    t.equal(server.holderOf(key), '', 'SessionEnd releases it');
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("the project's rules: a start whose lines reach the model marks them given; Goose's does not", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer({
    ...settingsRoute,
    'GET /projects/find': {body: {found: true, name: 'repo', identity: 'github.com/example/repo'}},
    'GET /projects/repo/rules': {body: {text: '[pc] the rules'}}
  });
  try {
    const env = hookEnv(home, server.base);
    let r = await runHook(
      'rules.mjs',
      {event: 'SessionStart', session_id: S1, working_dir: repo},
      env,
      GOOSE
    );
    t.equal(JSON.parse(r.stdout).banner, '[pc] the rules', "Goose's person sees them");
    t.notOk(rulesGiven(S1, env), 'and no mark, since its model does not');
    r = await runHook('rules.mjs', {session_id: S2, cwd: repo}, env, ['--harness=claude-code']);
    t.equal(r.stdout, '[pc] the rules\n');
    t.ok(rulesGiven(S2, env), "Claude Code's model has them");
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("/pickup gives the project's rules where the session's start gave its model none", async t => {
  const home = scratch();
  const cwd = join(home, 'p');
  mkdirSync(cwd);
  const server = await fakeServer({
    'POST /system/resume-project': {body: projectState('p')},
    'GET /projects/p/rules': {body: {text: '[pc] the rules\n- One rule.'}}
  });
  const section = "## The project's rules\n[pc] the rules\n- One rule.";
  try {
    // A session's variable of the harness that runs the tests would name another session.
    const env = hookEnv(home, server.base, {AGENT_SESSION_ID: S1});
    for (const name of [
      'CLAUDE_CODE_SESSION_ID',
      'ANTIGRAVITY_ROOT_CONVERSATION_ID',
      'ANTIGRAVITY_CONVERSATION_ID',
      'OPENCODE_SESSION_ID'
    ])
      delete env[name];
    let {digest} = await digestRun({cwd, env, outageMs: 0});
    t.ok(digest.includes(section), 'no mark: the rules, under their own heading');
    markRulesGiven(S1, env);
    ({digest} = await digestRun({cwd, env, outageMs: 0}));
    t.notOk(digest.includes("## The project's rules"), 'marked: the start gave them');
    ({digest} = await digestRun({cwd, project: 'p', env, outageMs: 0}));
    t.ok(digest.includes(section), "a project named here: the start gave another's");
  } finally {
    await server.close();
    removeAll(home);
  }
});

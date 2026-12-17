// With the payloads Kiro CLI 3.10.0 sent a probe Power.

import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import test from 'tape-six';
import {holderOf, sessionOf, sessionTagOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {fakeServer, hookEnv, host, makeRepo, removeAll, runHook, scratch} from './helpers.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PLUGIN = join(ROOT, 'plugins/program-clerk');
const PACKAGE = join(ROOT, 'agent-plugins/program-clerk');
const SCHEMA = 'https://agent-plugins.org/schemas/1.1.0';
const AP = ['--harness=agent-plugins'];
const S1 = 'sess_5ba7553f-53c8-4996-99c5-c7ffc0f95d92';
const S2 = 'sess_e3f95ad2-cbff-4055-8ce6-377bedd510b5';

const toolCall = (session_id, cwd, tool_name, tool_input, tool_profile) => ({
  hook_event_name: 'PreToolUse',
  session_id,
  cwd,
  tool_use_id: 'tooluse_cGiWbfJODWUf92vAip1S8y',
  tool_name,
  tool_input,
  ...(tool_profile ? {tool_profile} : {})
});

const modify = (...operations) => ({name: 'file.modify', input: {operations}});

test("the Agent Plugins adapter: file.modify's paths as the edit's targets, the spec's answers", t => {
  const ap = harnessOf(AP);
  t.equal(ap.name, 'agent-plugins');
  const write = toolCall(
    S1,
    '/w',
    'fs_write',
    {path: '/w/a.md', text: 'hi'},
    modify({kind: 'write', path: '/w/a.md'})
  );
  t.deepEqual(ap.payload(write), {...write, editTargets: ['/w/a.md']});
  t.deepEqual(
    ap.payload(
      toolCall(
        S1,
        '/w',
        'patch',
        {},
        modify(
          {kind: 'edit', path: '/w/a.md'},
          {kind: 'move', from: '/w/a.md', to: '/w/b.md'},
          {kind: 'delete', path: '/w/c.md'}
        )
      )
    ).editTargets,
    ['/w/a.md', '/w/b.md', '/w/c.md'],
    'every path an operation names, once'
  );
  t.deepEqual(
    ap.payload(toolCall(S1, '/w', 'fs_write', {path: '/w/a.md'})).editTargets,
    [],
    'no profile: the client did not call it an edit'
  );
  t.deepEqual(
    ap.payload(toolCall(S1, '/w', 'execute_bash', {}, {name: 'shell', input: {command: 'ls'}}))
      .editTargets,
    []
  );
  t.deepEqual(
    ap.payload(
      toolCall(S1, '/w', 'x', {}, modify({kind: 'write', path: 'rel.md'}, {kind: 'write', path: 7}))
    ).editTargets,
    [],
    'a path not absolute, or not text'
  );
  t.deepEqual(ap.payload({}), {cwd: '', editTargets: []}, 'an empty payload');
  t.equal(ap.editTools, null, 'the profile names an edit, whatever the client calls its tool');
  t.equal(ap.context('SessionStart', '[pc] a line\n'), '{"additional_context":"[pc] a line\\n"}');
  t.equal(ap.context('PostToolUse', 'news'), '{"additional_context":"news"}');
  t.equal(ap.context('PreToolUse', 'news'), '', 'PreToolUse takes no context');
  t.equal(ap.context('SessionStart', ''), '', 'no context is no opinion, since {} is invalid');
  t.deepEqual(ap.deny('blocked'), {
    stdout: '{"decision":"deny","reason":"blocked"}',
    stderr: '',
    exitCode: 0
  });
  t.deepEqual(
    [ap.toolsReadKeyFile, ap.renewsKey, ap.backgroundHooks, ap.pairsByPrompt, ap.startReachesModel],
    [true, true, false, false, true],
    'the bridge reads the key file; no background hook; the start reaches the model'
  );
  t.deepEqual(
    [ap.lease.ttlSeconds, ap.lease.renewEvery],
    [1200, 300],
    'no session end: 20 minutes'
  );
});

test("Kiro's sessions: KIRO_SESSION_ID names one to scripts, and a holder drops its sess_", t => {
  t.equal(sessionOf({KIRO_SESSION_ID: S1}), S1);
  t.equal(sessionTagOf(S1), '5ba7553f');
  t.notEqual(holderOf(S1), holderOf(S2));
});

test("the package's manifest, hooks, and MCP server, each on Agent Plugins 1.1", t => {
  const json = name => JSON.parse(readFileSync(join(PACKAGE, name), 'utf8'));
  const manifest = json('plugin.json');
  t.equal(manifest.$schema, `${SCHEMA}/plugin.schema.json`);
  t.equal(manifest.name, 'program-clerk');
  const {$schema, hooks, ...others} = json('hooks.json');
  t.equal($schema, `${SCHEMA}/hooks.schema.json`);
  t.deepEqual(others, {}, 'a closed object');
  t.deepEqual(Object.keys(hooks).sort(), [
    'PostToolUse',
    'PreToolUse',
    'SessionStart',
    'UserPromptSubmit'
  ]);
  for (const handler of Object.values(hooks).flat()) {
    t.deepEqual(Object.keys(handler).sort(), ['args', 'command'], 'a closed handler');
    t.equal(handler.command, 'node');
    const script = /^\$\{PLUGIN_ROOT\}\/scripts\/hooks\/([a-z-]+\.mjs)$/.exec(handler.args[0])?.[1];
    t.ok(script && existsSync(join(PACKAGE, 'scripts/hooks', script)), handler.args[0]);
    t.deepEqual(
      handler.args.slice(1).filter(arg => !/^--(?:whose=|after$)/.test(arg)),
      AP
    );
  }
  const mcp = json('mcp.json');
  t.equal(mcp.$schema, `${SCHEMA}/mcp.schema.json`);
  const {url} = JSON.parse(readFileSync(join(PLUGIN, '.mcp.json'), 'utf8')).mcpServers[
    'program-clerk'
  ];
  t.deepEqual(mcp.mcpServers, {
    'program-clerk': {
      type: 'stdio',
      command: 'node',
      args: ['${PLUGIN_ROOT}/scripts/mcp-bridge.mjs', ...AP, '--toolset', url]
    }
  });
});

const filesOf = dir =>
  readdirSync(dir, {recursive: true})
    .filter(name => statSync(join(dir, name)).isFile())
    .map(name => name.replace(/\\/g, '/'))
    .sort();

test("this package's copies, and Copilot's, are the plugin's, byte for byte", t => {
  for (const [target, folders] of [
    // Kiro takes no agent from a package: the sweep's read their rules in these.
    [PACKAGE, ['scripts', 'skills', 'agents']],
    [join(ROOT, 'copilot/program-clerk'), ['scripts', 'skills']]
  ])
    for (const folder of folders) {
      const source = filesOf(join(PLUGIN, folder));
      t.deepEqual(filesOf(join(target, folder)), source, `${folder}: run npm run packages`);
      const differ = source.filter(
        name =>
          existsSync(join(target, folder, name)) &&
          !readFileSync(join(PLUGIN, folder, name)).equals(readFileSync(join(target, folder, name)))
      );
      t.deepEqual(differ, [], `${folder}: run npm run packages`);
    }
});

const fromPackage = name => pathToFileURL(join(PACKAGE, 'scripts/hooks', name)).href;

const settingsRoute = {
  'POST /notes/query': ({json}) =>
    json?.folder === 'program-clerk'
      ? {body: {folder: 'program-clerk', items: [], total: 0}}
      : {body: {items: []}}
};

test("the package's hooks with Kiro's payloads: the start's context, a second session refused", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const key = `repo:github.com/example/repo@${host}:${repo}`;
  const server = await fakeServer(settingsRoute);
  try {
    const env = hookEnv(home, server.base);
    const start = {hook_event_name: 'SessionStart', session_id: S1, cwd: repo};
    let r = await runHook(fromPackage('lease-claim.mjs'), start, env, AP);
    t.equal(server.holderOf(key), `${host}/5ba7553f`, 'the first session claims its checkout');
    t.matchString(JSON.parse(r.stdout).additional_context, /^\[pc\] lease: .*claimed \(cwd\)/);
    const claim = server.requests.find(q => q.path === '/leases/claim');
    t.equal(claim?.json.ttlSeconds, 1200, 'a lease that lapses with no session end');
    t.matchString(
      claim?.agent,
      /^program-clerk-plugin\/\d+\.\d+\.\d+ \(agent-plugins\)$/,
      "the package's version, from its own plugin.json"
    );

    const target = join(repo, 'a.md');
    const write = (session, profile) =>
      toolCall(session, repo, 'fs_write', {path: target, text: 'hi'}, profile);
    r = await runHook(
      fromPackage('lease-gate.mjs'),
      write(S2, modify({kind: 'write', path: target})),
      env,
      AP
    );
    t.deepEqual([r.code, r.stderr], [0, ''], 'refused by its answer, exit 0');
    const answer = JSON.parse(r.stdout);
    t.equal(answer.decision, 'deny');
    t.matchString(answer.reason, new RegExp(`^Edit blocked: .* is held by ${host}/5ba7553f\\.`));

    r = await runHook(fromPackage('lease-gate.mjs'), write(S2), env, AP);
    t.deepEqual([r.code, r.stdout], [0, ''], 'a call with no file.modify profile goes through');
    r = await runHook(
      fromPackage('lease-gate.mjs'),
      write(S1, modify({kind: 'write', path: target})),
      env,
      AP
    );
    t.deepEqual([r.code, r.stdout], [0, ''], "the holder's own edit: no opinion");
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("Kiro's agent is told the skill a typed command names, and the plugin's folder", async t => {
  const home = scratch();
  const folder = PLUGIN.replace(/\\/g, '/');
  const where = `[pc] Program Clerk's plugin is in ${folder}: write that folder wherever its skills say \${CLAUDE_PLUGIN_ROOT}.\n`;
  const server = await fakeServer({});
  const said = async (hook, payload, env) => {
    const r = await runHook(hook, {session_id: S1, cwd: home, ...payload}, env, AP);
    t.deepEqual([r.code, r.stderr], [0, '']);
    return r.stdout && JSON.parse(r.stdout).additional_context;
  };
  const env = hookEnv(home, server.base);
  const typed = prompt =>
    said('skill-folder.mjs', {hook_event_name: 'UserPromptSubmit', prompt}, env);
  const loaded = (powerName, more, env) =>
    said(
      'after-tool.mjs',
      {
        hook_event_name: 'PostToolUse',
        tool_name: 'kiro_powers',
        tool_input: {powerName, ...more}
      },
      env
    );
  try {
    const page = `[pc] Its part for reflect is ${folder}/skills/pc/references/reflect.md: read that, and follow it.\n`;
    for (const [prompt, part] of [
      ['/pc reflect', page],
      ['/pc reflect --model=x', page],
      ['/pc lint', ''],
      ['/pc', '']
    ])
      t.equal(
        await typed(prompt),
        `[pc] That is Program Clerk's pc skill: load plugin::program-clerk::skill::pc with load_resource, and do what it says for what the person typed.\n${part}${where}`,
        prompt
      );
    for (const prompt of ['/sweep', '/sweep enrich', '/sweep --dry-run'])
      t.equal(
        await typed(prompt),
        `[pc] For that command here, read ${folder}/skills/sweep/references/kiro.md, and do what it says for what the person typed. Load no skill for it.\n${where}`,
        prompt
      );
    for (const prompt of ['go on', 'run /pc', '/pc.md is gone', '/none', '/program-clerk:pc'])
      t.equal(await typed(prompt), '', prompt);
    for (const env of [hookEnv(home, server.base), hookEnv(home, null)]) {
      const wrap = {action: 'readSkill', skillName: 'wrap'};
      t.equal(await loaded('program-clerk', wrap, env), where.trimEnd());
      t.equal(await loaded('other', wrap, env), '', "another Power's");
      t.equal(await loaded('program-clerk', {action: 'activate'}, env), '', 'no skill');
    }
  } finally {
    await server.close();
    removeAll(home);
  }
});

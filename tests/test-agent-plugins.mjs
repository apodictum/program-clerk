// With the payloads Kiro CLI 3.10.0 sent a probe Power.

import {existsSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import test from 'tape-six';
import {holderOf, sessionOf, sessionTagOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {
  checkTwoSessions,
  differing,
  fakeServer,
  hookEnv,
  removeAll,
  runHook,
  scratch,
  slashed
} from './helpers.mjs';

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

test("this package's copies, and Copilot's, are the plugin's, byte for byte", t => {
  for (const [target, folders] of [
    // Kiro takes no agent from a package: the sweep's read their rules in these.
    [PACKAGE, ['scripts', 'skills', 'agents']],
    [join(ROOT, 'copilot/program-clerk'), ['scripts', 'skills']]
  ])
    for (const folder of folders)
      t.deepEqual(
        differing(join(PLUGIN, folder), join(target, folder)),
        [],
        `${slashed(relative(ROOT, target))}/${folder}: run npm run packages`
      );
});

const fromPackage = name => pathToFileURL(join(PACKAGE, 'scripts/hooks', name)).href;

test("the package's hooks with Kiro's payloads: the start's context, a second session refused", async t => {
  const write = (session, repo, profile) =>
    toolCall(session, repo, 'fs_write', {path: join(repo, 'a.md'), text: 'hi'}, profile);
  await checkTwoSessions(
    t,
    {
      harness: 'agent-plugins',
      hookOf: fromPackage,
      sessions: [S1, S2],
      holder: '5ba7553f',
      ttlSeconds: 1200,
      start: repo => ({hook_event_name: 'SessionStart', session_id: S1, cwd: repo}),
      edit: (session, repo) =>
        write(session, repo, modify({kind: 'write', path: join(repo, 'a.md')})),
      lineOf: answer => answer.additional_context,
      refusalOf: answer => [answer.decision, answer.reason]
    },
    async ({repo, run}) => {
      const r = await run('lease-gate.mjs', write(S2, repo));
      t.deepEqual([r.code, r.stdout], [0, ''], 'a call with no file.modify profile goes through');
    }
  );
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

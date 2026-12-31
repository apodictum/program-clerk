import {EventEmitter, on as eventsOf} from 'node:events';
import {existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import screenPart from '../plugins/program-clerk/opencode-tui.mjs';
import {holderOf, sessionOf, sessionTagOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {heldOnScreen} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {ON_SCREEN, toastOf} from '../plugins/program-clerk/scripts/lib/on-screen.mjs';
import {
  LEASE_S,
  SESSIONS_KEPT,
  agentsIn,
  createPlugin,
  mcpUrlOf,
  patchTargets,
  runNode,
  skillOf,
  skillsIn,
  unixOf
} from '../plugins/program-clerk/scripts/lib/opencode.mjs';
import {
  SKILL_TOOLS,
  SWEEP_TOOLS,
  wholeListAddress
} from '../plugins/program-clerk/scripts/lib/skill-tools.mjs';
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

const ROOT = unixOf(fileURLToPath(new URL('../plugins/program-clerk/', import.meta.url)));
const S1 = 'ses_aaaa1111beef';
const S2 = 'ses_bbbb2222beef';
const CHILD = 'ses_cccc3333beef';

/** A runner that records each hook it is asked for and answers from `answers[name]`. */
const recorder = (answers = {}) => {
  const calls = [];
  const run = async (script, payload, opts) => {
    const name = /([a-z-]+)\.mjs$/.exec(script)[1];
    calls.push({
      name,
      payload,
      background: Boolean(opts.background),
      harness: opts.harness,
      args: opts.args ?? []
    });
    const answer = answers[name];
    return typeof answer === 'function' ? answer(payload) : (answer ?? {code: 0, stdout: ''});
  };
  return {calls, run, named: name => calls.filter(call => call.name === name)};
};

test("OpenCode's adapter: the payload as the entry sends it, text answers, exit 2 to refuse", t => {
  const opencode = harnessOf(['--harness=opencode']);
  t.equal(opencode.name, 'opencode');
  const raw = {
    session_id: S1,
    agent_id: CHILD,
    cwd: '/w',
    tool_name: 'write',
    editTargets: ['/w/a.md', 'relative.md', 7]
  };
  t.deepEqual(
    opencode.payload(raw),
    {session_id: S1, agent_id: CHILD, cwd: '/w', tool_name: 'write', editTargets: ['/w/a.md']},
    'only absolute targets pass'
  );
  t.deepEqual(
    opencode.payload({}),
    {session_id: '', cwd: '', tool_name: '', editTargets: []},
    'no agent_id for a root session'
  );
  t.equal(opencode.context('SessionStart', '[pc] a line\n'), '[pc] a line\n');
  t.deepEqual(
    JSON.parse(opencode.context('SessionStart', '[pc] a line\n', {plain: 'Act.'})),
    {context: '[pc] a line\n', screen: 'Act.'},
    'with something for the screen, each apart'
  );
  t.equal(opencode.context('PostToolUse', 'news'), 'news');
  t.deepEqual(opencode.deny('blocked'), {stdout: 'blocked', stderr: '', exitCode: 2});
  t.deepEqual(opencode.editTools, ['edit', 'write', 'apply_patch']);
  t.deepEqual([opencode.lease.ttlSeconds, opencode.lease.renewEvery], [1200, 300]);
  t.deepEqual(
    [opencode.toolsReadKeyFile, opencode.renewsKey, opencode.startWaitsForTool],
    [false, true, false],
    'OAuth tools, a renewing key file, start lines at the start'
  );
  const opencode1 = harnessOf(['--harness=opencode-1']);
  t.equal(opencode1.name, 'opencode', 'one name in the User-Agent for both versions');
  t.deepEqual(
    [opencode1.toolsReadKeyFile, opencode1.toolsWithoutKey, opencode1.toolsSignIn],
    [true, 'have no key', ''],
    "OpenCode 1's tools read the key file through the bridge"
  );
  t.equal(opencode1.payload(raw).editTargets.length, 1, "otherwise OpenCode 2's adapter");
});

test("a script learns OpenCode's session from OPENCODE_SESSION_ID", t => {
  t.equal(sessionOf({...NO_HOME, OPENCODE_SESSION_ID: S1}), S1);
  t.equal(sessionOf({CLAUDE_CODE_SESSION_ID: 'c', OPENCODE_SESSION_ID: S1}), 'c');
  t.equal(sessionOf({}), '');
});

test("two OpenCode sessions started a second apart are two holders, past the ids' `ses_`", t => {
  // Two ids OpenCode 2.4.5 gave sessions started about 2.5 seconds apart.
  const [one, two] = ['ses_db1a3468bffe39thTyox9R6mL0', 'ses_db1a33cc9ffedMczVcTUZC14kx'];
  t.deepEqual([sessionTagOf(one), sessionTagOf(two)], ['db1a3468', 'db1a33cc']);
  t.notEqual(holderOf(one), holderOf(two));
  t.equal(sessionTagOf('0c1d2e3f-4a5b-6c7d'), '0c1d2e3f', 'other ids keep their first eight');
});

test("a skill's frontmatter, the plugin's skills, and its MCP address", t => {
  const skill = skillOf(
    '---\nname: pick\ndescription:\n  One line,\n  and two.\nother: x\n---\nBody.\n'
  );
  t.deepEqual(skill, {name: 'pick', description: 'One line, and two.', body: 'Body.\n'});
  t.deepEqual(skillOf('No frontmatter.'), {name: '', description: '', body: 'No frontmatter.'});
  const skills = skillsIn(ROOT);
  t.deepEqual(
    skills.map(s => s.id),
    ['handoff', 'ingest', 'notes', 'pc', 'pickup', 'queue', 'sweep', 'wrap']
  );
  const pickup = skills.find(s => s.id === 'pickup');
  t.equal(pickup.path, `${ROOT}skills/pickup/SKILL.md`);
  t.matchString(pickup.description, /^Brings the agent up to speed/);
  t.notOk(pickup.content.startsWith('---'), 'the body without its frontmatter');
  t.equal(mcpUrlOf(ROOT), 'https://api.programclerk.dev/mcp');
  t.equal(mcpUrlOf(join(ROOT, 'nowhere')), '');
});

test("an apply_patch call's targets come from its file headers", t => {
  const patch = [
    '*** Begin Patch',
    '*** Add File: new.md',
    '+hi',
    '*** Update File: /abs/old.md',
    '*** Move to: moved.md',
    '*** Delete File: gone.md',
    '*** End Patch'
  ].join('\r\n');
  t.deepEqual(patchTargets(patch, '/w'), ['/w/new.md', '/abs/old.md', '/w/moved.md', '/w/gone.md']);
  t.deepEqual(patchTargets(undefined, '/w'), []);
  t.deepEqual(
    patchTargets('*** Add File: sub\\new.md', 'C:/w'),
    ['C:/w/sub/new.md'],
    'a Windows-style path in Unix form, joined'
  );
  t.equal(unixOf('C:\\w\\a.md'), 'C:/w/a.md');
});

test('OpenCode 1: the configuration gains the skills, the commands, and the MCP server', async t => {
  const {run} = recorder();
  const hooks = await createPlugin({run}).server({directory: '/w'});
  const cfg = {command: {wrap: {template: 'mine'}}, mcp: {other: {type: 'local'}}};
  await hooks.config(cfg);
  t.deepEqual(cfg.skills.paths, [`${ROOT}skills`]);
  t.deepEqual(Object.keys(cfg.command).sort(), ['ingest', 'pc', 'pickup', 'sweep', 'wrap']);
  t.deepEqual(cfg.command.wrap, {template: 'mine'}, "the person's own command wins");
  t.matchString(cfg.command.pickup.template, /`pickup` skill .*\n\n\$ARGUMENTS$/);
  t.deepEqual(
    cfg.mcp['program-clerk'],
    {
      type: 'local',
      command: [
        'node',
        `${ROOT}scripts/mcp-bridge.mjs`,
        '--harness=opencode-1',
        wholeListAddress('https://api.programclerk.dev/mcp', {sweeps: true})
      ]
    },
    "the bridge, which sends the key file to the address .mcp.json names, asking for core, the skills' tools, and the sweep's, a line each"
  );
  t.deepEqual(cfg.mcp.other, {type: 'local'});
  const mine = {mcp: {'program-clerk': {type: 'remote', url: 'https://example.test/mcp'}}};
  await hooks.config(mine);
  t.equal(mine.mcp['program-clerk'].type, 'remote', "the person's own entry wins");
});

// As OpenCode 1 decides it: the last rule that matches, the agent's own after the person's.
const verdict = (cfg, agent, tool) => {
  const rules = [{'*': 'allow'}, cfg.permission ?? {}, cfg.agent?.[agent]?.permission ?? {}];
  const matches = pattern =>
    new RegExp(`^${pattern.replaceAll('*', '.*').replaceAll('?', '.')}$`).test(tool);
  return rules.flatMap(Object.entries).findLast(([pattern]) => matches(pattern))[1];
};

test('OpenCode 1: an agent is sent the tools its file names, and a session none of the sweep alone', async t => {
  const hooks = await createPlugin({run: recorder().run}).server({directory: '/w'});
  const account = tool => `program-clerk_${tool}`;
  // What the server's `core` holds beside the skills' tools, and one it could gain.
  const core = ['context_pack', 'query', 'read_span', 'update_piece', 'a_new_one'];
  const tools = [...SKILL_TOOLS, ...core, ...SWEEP_TOOLS];
  const given = (cfg, agent) => tools.filter(tool => verdict(cfg, agent, account(tool)) !== 'deny');

  const cfg = {mcp: {'my.tracker': {type: 'local'}}};
  await hooks.config(cfg);
  t.deepEqual(
    given(cfg, 'build'),
    [...SKILL_TOOLS, ...core],
    "a session's list is as long as without /sweep"
  );
  for (const agent of ['reflect', 'sweep'])
    t.deepEqual(given(cfg, `program-clerk:${agent}`), [], `${agent}: none of the account's`);
  t.deepEqual(
    given(cfg, 'program-clerk:sweep-tools').sort(),
    [
      ...['append', 'claim_suggestions', 'lint', 'list_pieces', 'read_file', 'reopen_suggestion'],
      ...['replace', 'resolve_suggestions_batch', 'split', 'status', 'suggestions_summary']
    ],
    'sweep-tools: the ones its file names'
  );
  for (const agent of ['reflect', 'sweep', 'sweep-tools'])
    t.equal(
      verdict(cfg, `program-clerk:${agent}`, 'my_tracker_search'),
      'deny',
      `${agent}: no other server's`
    );
  t.equal(verdict(cfg, 'build', 'my_tracker_search'), 'allow');
  for (const tool of ['bash', 'read', 'edit', 'external_directory'])
    t.equal(verdict(cfg, 'program-clerk:sweep', tool), 'allow', `${tool} stays as it was`);
  for (const tool of ['glob', 'grep', 'skill', 'webfetch', 'websearch'])
    t.equal(verdict(cfg, 'program-clerk:sweep', tool), 'deny', `its file names no ${tool}`);
  t.equal(verdict(cfg, 'program-clerk:reflect', 'bash'), 'deny', "nor does a reader's a shell");
  t.equal(verdict(cfg, 'build', 'skill'), 'allow');

  const asks = {permission: {'*': 'allow', 'program-clerk_*': 'ask', bash: 'ask'}};
  await hooks.config(asks);
  for (const tool of ['split', 'read_file'])
    t.equal(
      verdict(asks, 'program-clerk:sweep-tools', account(tool)),
      'ask',
      `${tool}: the person's own rule stands`
    );
  t.equal(verdict(asks, 'program-clerk:sweep', 'bash'), 'ask');
  t.equal(verdict(asks, 'build', account('query')), 'ask');

  const named = given(cfg, 'program-clerk:sweep-tools');
  for (const permission of [
    {'program-clerk_*': 'ask', '*': 'allow'},
    {'program-clerk_*': 'deny', 'program-clerk_?*': 'allow'},
    {'*': 'deny', 'program-clerk_*': {'*': 'allow'}, 'program-clerk_query': 'allow'}
  ]) {
    const wide = {permission};
    await hooks.config(wide);
    t.deepEqual(
      given(wide, 'program-clerk:sweep-tools'),
      named,
      `the same ones under ${JSON.stringify(permission)}`
    );
  }

  // Its place after their `*` is what makes it count.
  const denies = {permission: {'*': 'allow', 'program-clerk_split': 'deny'}};
  await hooks.config(denies);
  for (const agent of ['build', 'program-clerk:sweep-tools'])
    t.equal(verdict(denies, agent, 'program-clerk_split'), 'deny', `${agent}: what they deny`);

  const own = {agent: {'program-clerk:sweep': {model: 'a/b', permission: {bash: 'ask'}}}};
  await hooks.config(own);
  t.deepEqual(
    [own.agent['program-clerk:sweep'].model, own.agent['program-clerk:sweep'].permission],
    ['a/b', {bash: 'ask'}],
    "the person's own settings of an agent win"
  );
});

test("OpenCode 1: a command that runs a script of the plugin's gets ten minutes", async t => {
  const hooks = await createPlugin({run: recorder().run}).server({directory: '/w'});
  const timeoutOf = async (command, timeout, tool = 'bash') => {
    const args = {command, ...(timeout === undefined ? {} : {timeout})};
    await hooks['tool.execute.before']({tool, sessionID: S1}, {args});
    return args.timeout;
  };
  const sweep = `node "${ROOT}scripts/sweep/sweep.mjs" begin`;
  t.equal(await timeoutOf(sweep), 600_000, 'where the call names none');
  t.equal(await timeoutOf(sweep, 120_000), 600_000, 'or a shorter one');
  t.equal(await timeoutOf(sweep, 900_000), 900_000, 'a longer one stays');
  t.equal(await timeoutOf(sweep.replaceAll('/', '\\')), 600_000, "in Windows' form too");
  t.equal(await timeoutOf('npm test'), undefined, 'another command is left alone');
  t.equal(await timeoutOf(undefined), undefined, 'and a call with none');
});

test('OpenCode 1: a session starts, its lines reach the model, and its edits pass the gate', async t => {
  const r = recorder({
    'lease-claim': {code: 0, stdout: '[pc] lease: claimed\n'},
    brief: {code: 0, stdout: '[pc] brief\n'},
    'lease-gate': payload =>
      payload.editTargets.some(target => target.endsWith('held.md'))
        ? {code: 2, stdout: 'Edit blocked: held.\n'}
        : {code: 0, stdout: ''},
    'after-tool': {code: 0, stdout: '[pc] news\n'}
  });
  const hooks = await createPlugin({run: r.run}).server({directory: '/home'});
  await hooks.event({
    event: {type: 'session.created', properties: {info: {id: S1, directory: '/w'}}}
  });
  await hooks.event({
    event: {type: 'session.created', properties: {info: {id: CHILD, parentID: S1, directory: '/w'}}}
  });
  t.deepEqual(
    r.calls.map(call => [call.name, call.background, ...call.args]),
    [
      ['key-renew', true],
      ['digest-prepare', true],
      ['lease-claim', false],
      ['brief', false],
      ['account-rules', false, '--whose=team'],
      ['account-rules', false, '--whose=me'],
      ['rules', false],
      ['session-mark', false]
    ],
    'the start hooks, two in the background; a child session starts nothing'
  );
  t.deepEqual(r.calls[0].payload, {session_id: S1, cwd: '/w'});
  t.ok(
    r.calls.every(call => call.harness === '--harness=opencode-1'),
    "each with OpenCode 1's adapter"
  );

  const out = {system: ['base']};
  await hooks['experimental.chat.system.transform']({sessionID: S1}, out);
  t.deepEqual(out.system, ['base', '[pc] lease: claimed\n[pc] brief']);
  const child = {system: []};
  await hooks['experimental.chat.system.transform']({sessionID: CHILD}, child);
  t.deepEqual(child.system, [], "a child session's model gets no start lines");

  await hooks['tool.execute.before']({tool: 'write', sessionID: S1}, {args: {filePath: 'ok.md'}});
  t.deepEqual(r.named('lease-gate')[0].payload, {
    session_id: S1,
    cwd: '/w',
    tool_name: 'write',
    beside: [],
    editTargets: ['/w/ok.md']
  });
  let error = null;
  try {
    await hooks['tool.execute.before'](
      {tool: 'edit', sessionID: CHILD},
      {args: {filePath: '/w/held.md'}}
    );
  } catch (e) {
    error = e;
  }
  t.equal(error?.message, 'Edit blocked: held.', 'a refusal throws its message');
  t.deepEqual(
    [r.named('lease-gate')[1].payload.session_id, r.named('lease-gate')[1].payload.agent_id],
    [S1, CHILD],
    "a child session's edit is its root's, with its own id as the agent's"
  );
  await hooks['tool.execute.before']({tool: 'read', sessionID: S1}, {args: {filePath: '/w/a'}});
  await hooks['tool.execute.before']({tool: 'apply_patch', sessionID: S1}, {args: {patchText: ''}});
  t.equal(r.named('lease-gate').length, 2, 'no gate for a read, or for a patch that names no file');

  const result = {title: 't', output: 'done', metadata: {}};
  await hooks['tool.execute.after']({tool: 'read', sessionID: S1}, result);
  t.equal(result.output, 'done\n\n[pc] news');

  const shell = {env: {}};
  await hooks['shell.env']({cwd: '/w', sessionID: CHILD}, shell);
  t.equal(shell.env.OPENCODE_SESSION_ID, S1, "a child session's shell names its root");

  await hooks.dispose();
  t.deepEqual(
    r.named('lease-release').map(call => [call.payload, call.background]),
    [[{session_id: S1, cwd: '/w'}, true]],
    'unloading releases each root session'
  );
});

test("OpenCode 1: an agent whose start went unseen is its session's all the same", async t => {
  const asked = [];
  const parents = {[CHILD]: S1, ses_nested: CHILD};
  const client = {
    session: {
      get: async ({path: {id}}) => {
        asked.push(id);
        if (id === 'ses_lost') throw new Error('not found');
        return {data: {id, directory: '/w', parentID: parents[id]}};
      }
    }
  };
  const r = recorder({brief: {code: 0, stdout: '[pc] brief\n'}});
  const hooks = await createPlugin({run: r.run}).server({directory: '/w', client});
  const says = async sessionID => {
    const out = {system: []};
    await hooks['experimental.chat.system.transform']({sessionID}, out);
    return out.system;
  };
  const gatedAs = async sessionID => {
    await hooks['tool.execute.before']({tool: 'write', sessionID}, {args: {filePath: 'a.md'}});
    const {session_id, agent_id} = r.named('lease-gate').at(-1).payload;
    return [session_id, agent_id];
  };

  t.deepEqual(await says(CHILD), [], 'no start lines');
  t.equal(r.calls.length, 0, 'and no start');
  t.deepEqual(await gatedAs(CHILD), [S1, CHILD]);
  t.deepEqual(await gatedAs('ses_nested'), [S1, 'ses_nested'], "an agent's agent");
  const shell = {env: {}};
  await hooks['shell.env']({sessionID: CHILD}, shell);
  t.equal(shell.env.OPENCODE_SESSION_ID, S1);
  t.deepEqual(asked, [CHILD, S1, 'ses_nested'], 'each session once');

  t.deepEqual(await says('ses_resumed'), ['[pc] brief'], "a person's gets its lines");
  t.deepEqual(await gatedAs('ses_lost'), ['ses_lost', undefined], 'one it cannot find is its own');

  const seen = (type, info) => hooks.event({event: {type, properties: {info}}});
  asked.length = 0;
  await seen('session.updated', {id: 'ses_told', parentID: S1});
  t.deepEqual(await gatedAs('ses_told'), [S1, 'ses_told']);
  t.deepEqual(asked, [], 'any event of its says whose it is');

  for (let i = 0; i <= SESSIONS_KEPT; ++i)
    await seen('session.created', {id: `x${i}`, parentID: S1});
  t.deepEqual(await gatedAs(CHILD), [S1, CHILD], 'and so past the bound of what is kept');
});

test("OpenCode 1: an agent's turn that ends while its session is looked up is over", async t => {
  let answer;
  const client = {session: {get: () => new Promise(resolve => (answer = resolve))}};
  const r = recorder();
  const hooks = await createPlugin({run: r.run}).server({directory: '/w', client});
  const status = type =>
    hooks.event({
      event: {type: 'session.status', properties: {sessionID: CHILD, status: {type}}}
    });
  const created = info => hooks.event({event: {type: 'session.created', properties: {info}}});
  await created({id: S1, directory: '/w'});
  await created({id: S2, directory: '/w'});
  const besideOf = async () => {
    await hooks['tool.execute.before']({tool: 'write', sessionID: S2}, {args: {filePath: 'a.md'}});
    return r.named('lease-gate').at(-1).payload.beside;
  };
  const busy = status('busy');
  await status('idle');
  answer({data: {id: CHILD, parentID: S1}});
  await busy;
  t.deepEqual(await besideOf(), [{id: S1, idle: true}]);
  await status('busy');
  t.deepEqual(await besideOf(), [{id: S1, idle: false}], 'and one at work keeps it');
});

test("a skill's text and its references hold the plugin's folder, in both versions", async t => {
  const FOLDER = '${CLAUDE_PLUGIN_ROOT}';
  const script = `node "${FOLDER}/scripts/wrap.mjs"`;
  const real = `node "${ROOT}scripts/wrap.mjs"`;
  for (const skill of skillsIn(ROOT)) t.notOk(skill.content.includes(FOLDER), skill.id);
  t.ok(skillsIn(ROOT).some(skill => skill.content.includes(`"${ROOT}scripts/`)));
  for (const agent of agentsIn(ROOT)) t.notOk(agent.prompt.includes(FOLDER), agent.id);

  const first = await createPlugin({run: recorder().run}).server({directory: '/w'});
  const after = async (tool, args, more) => {
    const result = {output: script, ...more};
    await first['tool.execute.after']({tool, sessionID: S1, args}, result);
    return result.output;
  };
  const reference = `${ROOT}skills/wrap/references/data-model.md`;
  t.equal(await after('skill', {name: 'wrap'}, {metadata: {dir: `${ROOT}skills/wrap`}}), real);
  t.equal(await after('read', {filePath: reference}), real);
  t.equal(await after('read', {filePath: '/w/hooks.json'}), script, "the person's own file stays");
  t.equal(await after('skill', {name: 'mine'}, {metadata: {dir: '/h/skills/mine'}}), script);
  t.equal(await after('bash', {command: script}), script);

  const f = fakeContext();
  await createPlugin({run: recorder().run}).setup(f.ctx);
  const read = async (path, content) => {
    const event = {sessionID: S1, tool: 'read', input: {path}, status: 'completed'};
    event.result = {content};
    await f.hooks['tool.execute.after'](event);
    return event.result.content;
  };
  t.equal(await read(reference, script), real);
  t.deepEqual(await read(reference, [{type: 'text', text: script}, {type: 'file'}]), [
    {type: 'text', text: real},
    {type: 'file'}
  ]);
  t.equal(await read('/loc/hooks.json', script), script);
});

test('OpenCode 1: a resumed session starts at its first model call; a missing node is said', async t => {
  const r = recorder({brief: {failed: 'spawn node ENOENT'}});
  const hooks = await createPlugin({run: r.run}).server({directory: '/w'});
  const out = {system: []};
  await hooks['experimental.chat.system.transform']({sessionID: S2}, out);
  t.deepEqual(r.calls[0].payload, {session_id: S2, cwd: '/w'}, "the plugin's folder");
  t.matchString(
    out.system[0],
    /^\[pc\] Program Clerk's plugin could not run node \(spawn node ENOENT\)/
  );
});

test('OpenCode 1 calls setup too, with no tool or event domain: nothing registers', async t => {
  const registered = [];
  const reduced = {
    options: {},
    skill: {transform: async () => registered.push('skill')},
    command: {transform: async () => registered.push('command')}
  };
  t.equal(await createPlugin({run: recorder().run}).setup(reduced), undefined);
  t.deepEqual(registered, []);
});

/** OpenCode 2's context, with the hooks and transforms the plugin registers kept by name. */
const fakeContext = ({sessions = {}} = {}) => {
  const hooks = {};
  const editors = {};
  const entries = [];
  const prompts = [];
  const on = domain => async (name, callback) => {
    hooks[`${domain}.${name}`] = callback;
    return {dispose: async () => {}};
  };
  const transform = domain => async callback => {
    const items = new Map();
    const editor = {
      list: () => [...items.values()],
      get: id => items.get(id),
      add: item => items.set(item.id ?? item.name, item),
      set: (name, config) => items.set(name, config)
    };
    if (domain === 'mcp') items.set('mine', {type: 'local', command: ['x']});
    callback(editor);
    editors[domain] = items;
    return {dispose: async () => {}};
  };
  const bus = new EventEmitter();
  const subscribe = async function* ({types, signal}) {
    try {
      for await (const [event] of eventsOf(bus, 'event', {signal}))
        if (types.includes(event.type)) yield event;
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    }
  };
  const ctx = {
    location: {directory: '/loc'},
    event: {subscribe},
    tool: {hook: on('tool')},
    permission: {hook: on('permission')},
    session: {
      hook: on('session'),
      get: async ({sessionID}) => {
        if (sessions[sessionID]) return sessions[sessionID];
        throw new Error('not found');
      },
      prompt: async input => prompts.push(input),
      instructions: {entry: {put: async entry => entries.push(entry)}}
    },
    skill: {transform: transform('skill')},
    command: {transform: transform('command')},
    mcp: {transform: transform('mcp')}
  };
  return {ctx, hooks, editors, entries, prompts, bus};
};

test('OpenCode 2: the start lines, the edit gate, a tool result, skills, commands, and MCP', async t => {
  const r = recorder({
    'lease-claim': {code: 0, stdout: '[pc] lease: claimed\n'},
    'lease-gate': payload =>
      payload.editTargets.includes('/loc/held.md')
        ? {code: 2, stdout: 'Edit blocked: held.\n'}
        : {code: 0, stdout: ''},
    'after-tool': {code: 0, stdout: '[pc] news\n'}
  });
  const f = fakeContext({
    sessions: {
      [S1]: {id: S1, location: {directory: '/loc'}},
      [CHILD]: {id: CHILD, parentID: S1, location: {directory: '/loc'}, subpath: 'sub'}
    }
  });
  const cleanup = await createPlugin({run: r.run}).setup(f.ctx);
  t.deepEqual(Object.keys(f.hooks).sort(), [
    'permission.evaluate',
    'session.prompt',
    'tool.execute.after',
    'tool.execute.before'
  ]);

  await f.hooks['session.prompt']({sessionID: S1, prompt: {text: 'hi'}});
  t.deepEqual(r.calls[0].payload, {session_id: S1, cwd: '/loc'});
  t.equal(r.calls[0].harness, '--harness=opencode', "OpenCode 2's adapter");
  t.deepEqual(f.entries, [{sessionID: S1, key: 'program-clerk', value: '[pc] lease: claimed'}]);
  await f.hooks['session.prompt']({sessionID: S1, prompt: {text: 'again'}});
  t.equal(f.entries.length, 1, 'the lines go once');
  t.equal(r.named('lease-claim').length, 1, 'and the start runs once');

  const allowed = {sessionID: S1, action: 'edit', resources: ['ok.md'], effect: 'allow'};
  await f.hooks['permission.evaluate'](allowed);
  t.deepEqual(r.named('lease-gate')[0].payload.editTargets, ['/loc/ok.md']);
  t.equal(allowed.effect, 'allow');
  const refused = {sessionID: CHILD, action: 'edit', resources: ['held.md'], effect: 'allow'};
  await f.hooks['permission.evaluate'](refused);
  t.deepEqual([refused.effect, refused.message], ['deny', 'Edit blocked: held.']);
  const childGate = r.named('lease-gate')[1].payload;
  t.deepEqual([childGate.session_id, childGate.agent_id], [S1, CHILD]);
  t.equal(childGate.cwd, '/loc/sub', "a child's folder takes its subpath");
  await f.hooks['permission.evaluate']({sessionID: S1, action: 'shell', resources: ['ls']});
  t.equal(r.named('lease-gate').length, 2, 'only the edit action is gated');

  const text = {sessionID: S1, tool: 'read', status: 'completed', result: {content: 'body'}};
  await f.hooks['tool.execute.after'](text);
  t.equal(text.result.content, 'body\n\n[pc] news');
  const parts = {sessionID: S1, tool: 'read', status: 'completed', result: {content: []}};
  await f.hooks['tool.execute.after'](parts);
  t.deepEqual(parts.result.content, [{type: 'text', text: '[pc] news'}]);
  const failed = {sessionID: S1, tool: 'read', status: 'error', error: {}};
  await f.hooks['tool.execute.after'](failed);
  t.equal(r.named('after-tool').length, 2, 'a failed call runs no after-tool');

  t.deepEqual(
    [...f.editors.skill.keys()],
    ['handoff', 'ingest', 'notes', 'pc', 'pickup', 'queue', 'sweep', 'wrap']
  );
  t.deepEqual([...f.editors.command.keys()], ['ingest', 'pc', 'pickup', 'sweep', 'wrap']);
  await f.editors.command
    .get('pickup')
    .execute({sessionID: S1, prompt: {text: 'now'}, delivery: 'steer'});
  t.deepEqual(f.prompts[0].sessionID, S1);
  t.matchString(f.prompts[0].text, /`pickup` skill .*\n\nnow$/);
  t.deepEqual(f.editors.mcp.get('program-clerk'), {
    type: 'remote',
    url: 'https://api.programclerk.dev/mcp'
  });

  cleanup();
  t.deepEqual(
    r.named('lease-release').map(call => call.payload),
    [{session_id: S1, cwd: '/loc'}]
  );
});

test("OpenCode 1: a command's message keeps the line that was typed", async t => {
  const hooks = await createPlugin({run: recorder().run}).server({directory: '/w'});
  const made = async (args, parts) => {
    const input = {command: 'hello', sessionID: S1, arguments: args};
    await hooks['command.execute.before'](input, {parts});
    return parts;
  };
  const file = {type: 'file', url: 'file:///w/a.md'};
  const text = 'Say it. and name the port';
  t.deepEqual(
    await made('and name the port', [{type: 'text', text, metadata: {theirs: 1}}, file]),
    [
      {
        type: 'text',
        text,
        metadata: {theirs: 1, 'program-clerk': {typed: '/hello and name the port'}}
      },
      file
    ]
  );
  const [{metadata}] = await made('', [{type: 'text', text: 'Say it.'}]);
  t.deepEqual(metadata, {'program-clerk': {typed: '/hello'}});
});

test("OpenCode 2: a command's message keeps the line that the terminal kept as it was sent", async t => {
  const home = scratch();
  const history = join(home, 'opencode', 'prompt-history.jsonl');
  mkdirSync(join(home, 'opencode'));
  let kept = '';
  let clock = 1_800_000_000;
  const keeps = text => {
    kept += JSON.stringify({text, files: [], agents: [], mode: 'normal'}) + '\n';
    writeFileSync(history, kept);
    ++clock;
    utimesSync(history, clock, clock);
  };
  const plugin = createPlugin({run: recorder().run, env: {...process.env, XDG_STATE_HOME: home}});
  try {
    keeps('/hello from an earlier start');
    const [here, there] = [fakeContext(), fakeContext()];
    await plugin.setup(here.ctx);
    await plugin.setup(there.ctx);
    const sent = async (text, {f = here, by = {agents: []}, metadata} = {}) => {
      const event = {sessionID: S1, prompt: {text, files: [], ...by}, metadata};
      await f.hooks['session.prompt'](event);
      return event.metadata;
    };
    t.equal(await sent('all'), undefined, 'a line of an earlier start is of no message now');
    keeps('/hello and name the port');
    t.deepEqual(await sent('Say it. and name the port', {metadata: {theirs: 1}}), {
      theirs: 1,
      'program-clerk': {typed: '/hello and name the port'}
    });
    t.equal(await sent('all'), undefined, "an app's message, which no history keeps");
    t.equal(await sent('all', {f: there}), undefined, 'in another folder too');
    keeps('/usr/bin is on the path');
    t.equal(await sent('/usr/bin is on the path'), undefined, 'no command');
    keeps('typed by hand');
    t.equal(await sent('typed by hand'), undefined);
    keeps('/hello');
    t.equal(await sent('by a program', {by: {}}), undefined, 'which names no agents');
    t.deepEqual(await sent('Say it.'), {'program-clerk': {typed: '/hello'}});
    rmSync(history);
    t.equal(await sent('all'), undefined);
  } finally {
    removeAll(home);
  }
});

test('OpenCode 2: a session that is deleted lets its checkout go', async t => {
  const r = recorder();
  const at = {location: {directory: '/loc'}, time: {busy: 1, idle: 2}};
  const f = fakeContext({
    sessions: {
      [S1]: {id: S1, ...at},
      [S2]: {id: S2, ...at},
      [CHILD]: {id: CHILD, parentID: S1, ...at}
    }
  });
  const cleanup = await createPlugin({run: r.run}).setup(f.ctx);
  for (const sessionID of [S1, CHILD, S2])
    await f.hooks['session.prompt']({sessionID, prompt: {text: 'hi'}});
  const released = async (type, sessionID) => {
    f.bus.emit('event', {type, data: {sessionID}});
    await new Promise(resolve => setImmediate(resolve));
    return r.named('lease-release').map(({payload}) => payload.session_id);
  };
  t.deepEqual(await released('session.deleted', CHILD), [], "an agent's holds none");
  t.deepEqual(await released('session.renamed', S1), []);
  t.deepEqual(await released('session.deleted', S1), [S1]);
  t.deepEqual(await released('session.deleted', S1), [S1], 'once');
  cleanup();
  t.deepEqual(await released('session.deleted', 'ses_later'), [S1, S2]);
  t.equal(f.bus.listenerCount('event'), 0, 'nothing listens after the plugin unloads');
});

test("OpenCode 2: an agent gets the tools its file names, and the person's own rules stand", async t => {
  const f = fakeContext();
  const allow = {action: '*', resource: '*', effect: 'allow'};
  const envAsks = {action: 'read', resource: '*.env', effect: 'ask'};
  const theirs = {action: 'webfetch', resource: '*', effect: 'ask'};
  const agents = new Map([
    [
      'program-clerk:sweep',
      {system: 'mine', mode: 'primary', permissions: [allow, envAsks, theirs]}
    ]
  ]);
  f.ctx.agent = {
    transform: async edit =>
      edit({
        update: (id, change) => {
          if (!agents.has(id)) agents.set(id, {mode: 'primary', permissions: [allow, envAsks]});
          change(agents.get(id));
        }
      })
  };
  await createPlugin({run: recorder().run}).setup(f.ctx);
  t.deepEqual([...agents.keys()].sort(), [
    'program-clerk:reflect',
    'program-clerk:sweep',
    'program-clerk:sweep-tools'
  ]);
  // The last rule that matches decides.
  const effect = (id, tool) =>
    agents
      .get(id)
      .permissions.findLast(
        ({action}) =>
          action === tool || (action.endsWith('*') && tool.startsWith(action.slice(0, -1)))
      ).effect;
  const sweep = 'program-clerk:sweep';
  for (const tool of ['shell', 'read', 'edit', 'execute'])
    t.notEqual(effect(sweep, tool), 'deny', `${tool} stays`);
  for (const tool of ['glob', 'grep', 'question', 'skill', 'subagent', 'websearch'])
    t.equal(effect(sweep, tool), 'deny', `its file names no ${tool}`);
  t.equal(effect(sweep, 'webfetch'), 'ask', "the person's own rule stands");
  t.equal(effect('program-clerk:reflect', 'shell'), 'deny', "a reader's names no shell");
  for (const id of agents.keys())
    t.equal(effect(id, 'program-clerk_write_file'), 'deny', `${id}: its file names no write_file`);
  t.equal(effect('program-clerk:sweep-tools', 'program-clerk_split'), 'allow', 'and names split');
  t.equal(agents.get(sweep).system, 'mine', "and the person's own prompt");
  t.deepEqual([agents.get(sweep).mode, agents.get(sweep).hidden], ['subagent', true]);
});

test('OpenCode 2: a registration it refuses leaves the others on, and the trace says which', async t => {
  const home = scratch();
  try {
    const log = join(home, 'trace.jsonl');
    const f = fakeContext();
    f.ctx.skill.transform = async () => {
      throw new Error('no skills here');
    };
    const trace = {PROGRAM_CLERK_OPENCODE_LOG: log, PROGRAM_CLERK_URL: 'http://stand-in'};
    const env = {...NO_HOME, ...trace};
    await createPlugin({run: recorder().run, env}).setup(f.ctx);
    t.deepEqual(Object.keys(f.editors).sort(), ['command', 'mcp'], 'the commands and MCP still');
    const lines = readFileSync(log, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => JSON.parse(line));
    t.deepEqual(
      [lines[0].what, lines[0].pid, lines[0].url],
      ['setup', process.pid, 'http://stand-in'],
      'the process and the address it runs with'
    );
    t.ok(
      lines.some(
        l => l.what === 'not registered' && l.name === 'skills' && /no skills/.test(l.error)
      )
    );
    t.ok(lines.some(l => l.what === 'registered' && l.name === 'mcp'));
  } finally {
    removeAll(home);
  }
});

test("the glue's session state stays within its bound", async t => {
  const r = recorder();
  const hooks = await createPlugin({run: r.run}).server({directory: '/w'});
  for (let i = 0; i <= SESSIONS_KEPT; ++i)
    await hooks['experimental.chat.system.transform']({sessionID: `ses_${i}`}, {system: []});
  await hooks.dispose();
  t.equal(r.named('lease-release').length, SESSIONS_KEPT, 'the oldest session was dropped');
});

test('OpenCode 2: an edit asks of the other sessions whose lease can stand, and of no older one', async t => {
  const {lease} = harnessOf(['--harness=opencode'], {});
  t.equal(LEASE_S, lease.ttlSeconds, 'the lease the hooks claim with');
  const r = recorder();
  const {ctx, hooks} = fakeContext({
    sessions: Object.fromEntries(
      Array.from({length: 5}, (_, i) => [
        `ses_${i}`,
        {id: `ses_${i}`, location: {directory: '/w'}, time: {busy: 1, idle: 2}}
      ])
    )
  });
  const {get} = ctx.session;
  let asked = [];
  ctx.session.get = async place => (asked.push(place.sessionID), get(place));
  let clock = 0;
  await createPlugin({run: r.run, now: () => clock}).setup(ctx);
  const edits = async id => {
    asked = [];
    const event = {sessionID: id, action: 'edit', resources: ['a.md'], effect: 'allow'};
    await hooks['permission.evaluate'](event);
    return [
      asked.filter(other => other !== id).toSorted(),
      r
        .named('lease-gate')
        .at(-1)
        .payload.beside.map(({id}) => id)
    ];
  };
  for (const id of ['ses_0', 'ses_1', 'ses_2'])
    await hooks['session.prompt']({sessionID: id, prompt: {text: 'hi'}});
  clock += lease.ttlSeconds * 1000 - 1;
  await hooks['session.prompt']({sessionID: 'ses_3', prompt: {text: 'hi'}});
  t.deepEqual(await edits('ses_3'), [
    ['ses_0', 'ses_1', 'ses_2'],
    ['ses_0', 'ses_1', 'ses_2']
  ]);
  await edits('ses_1');
  clock += 120_000;
  t.deepEqual(await edits('ses_3'), [['ses_1'], ['ses_1']], 'the one that worked since');
});

const settingsRoute = {
  'POST /notes/query': ({json}) =>
    json?.folder === 'program-clerk'
      ? {body: {folder: 'program-clerk', items: [], total: 0}}
      : {body: {items: []}}
};

// The real hooks, each in a `node` process as OpenCode would start it, but for the background ones:
// they outlive the test, write into its folder while it goes, and run the machine's own `gh`.
const realRun = async (script, payload, opts) =>
  opts.background
    ? {code: null, stdout: ''}
    : runNode(script, payload, {...opts, command: process.execPath});

// What each version's person does over one checkout, with the real hooks: `turn` starts or ends a
// session's turn as that OpenCode says it, and `edits` gives a refusal's text, or '' for an edit that goes
// through, with what the model is told after it.
const firstGlue = async (opts, repo) => {
  const hooks = await createPlugin(opts).server({directory: repo});
  return {
    starts: async id => {
      const out = {system: []};
      await hooks['experimental.chat.system.transform']({sessionID: id}, out);
      return out.system.join('\n');
    },
    agentOf: (id, parentID) =>
      hooks.event({event: {type: 'session.created', properties: {info: {id, parentID}}}}),
    turn: (id, type) =>
      hooks.event({
        event: {type: 'session.status', properties: {sessionID: id, status: {type}}}
      }),
    edits: async id => {
      const call = {tool: 'write', sessionID: id};
      try {
        await hooks['tool.execute.before'](call, {args: {filePath: join(repo, 'a.md')}});
      } catch (error) {
        return {refusal: error.message};
      }
      const result = {output: ''};
      await hooks['tool.execute.after'](call, result);
      return {refusal: '', news: result.output.trim()};
    }
  };
};

const secondGlue = async (opts, repo) => {
  const sessions = {};
  const f = fakeContext({sessions});
  f.ctx.location = {directory: repo};
  await createPlugin(opts).setup(f.ctx);
  const told = {};
  f.ctx.session.instructions.entry.put = async ({sessionID, value}) => (told[sessionID] = value);
  let clock = 1000;
  const known = id => (sessions[id] ??= {id, location: {directory: repo}, time: {}});
  return {
    starts: async id => {
      Object.assign(known(id).time, {busy: ++clock, idle: ++clock});
      await f.hooks['session.prompt']({sessionID: id, prompt: {text: 'hi'}});
      return told[id];
    },
    agentOf: async (id, parentID) => {
      known(id).parentID = parentID;
      await f.hooks['session.prompt']({sessionID: id, prompt: {text: 'hi'}});
    },
    turn: async (id, type) => (known(id).time[type] = ++clock),
    edits: async id => {
      const event = {sessionID: id, action: 'edit', resources: ['a.md'], effect: 'allow'};
      await f.hooks['permission.evaluate'](event);
      if (event.effect === 'deny') return {refusal: event.message};
      const after = {sessionID: id, tool: 'write', status: 'completed', result: {content: ''}};
      await f.hooks['tool.execute.after'](after);
      return {refusal: '', news: after.result.content.trim()};
    }
  };
};

for (const [version, glue] of [
  [1, firstGlue],
  [2, secondGlue]
])
  test(`the real hooks through the glue: in OpenCode ${version}, an idle session hands its checkout over, and one at work keeps it`, async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'repo'));
    const key = `repo:github.com/example/repo@${host}:${repo}`;
    const server = await fakeServer(settingsRoute);
    const [one, two] = [S1, S2].map(holderOf);
    try {
      const opts = {env: hookEnv(home, server.base), run: realRun};
      const {starts, agentOf, turn, edits} = await glue(opts, repo);
      t.matchString(await starts(S1), /\[pc\] lease: .*claimed \(cwd\)/);
      t.equal(server.holderOf(key), one, 'the first session claims its checkout');
      const claim = server.requests.find(q => q.path === '/leases/claim');
      t.equal(claim?.json.ttlSeconds, 1200, "OpenCode's short lease");
      t.matchString(claim?.agent ?? '', /^program-clerk-plugin\/\d+\.\d+\.\d+ \(opencode\)$/);
      t.equal((await edits(S1)).refusal, '', 'and edits there');

      t.matchString(
        await starts(S2),
        new RegExp(
          `claimed \\(cwd\\) as ${two} \\(TTL 20m\\), handed over by ${one}, an idle session`
        ),
        'a second one takes it at its start, and is told from whom'
      );
      const {token, ...lease} = server.leases.get(key);
      t.deepEqual(
        [lease.holder, lease.holderKind, lease.rank, lease.takeoverAfter],
        [two, 'agent', 10, 3600],
        'as a claim of its own'
      );
      t.equal((await edits(S2)).refusal, '', 'its first edit goes through');

      const back = await edits(S1);
      t.equal(back.refusal, '', 'the person goes back to the first one, and edits');
      t.equal(server.holderOf(key), one);
      t.matchString(
        back.news,
        new RegExp(`while this session was idle, .* went to ${two}.*read one again`),
        'which learns that the files may have changed'
      );
      t.equal((await edits(S1)).news, '', 'once');

      await turn(S1, 'busy');
      const held = await edits(S2);
      t.matchString(
        held.refusal,
        new RegExp(`^Edit blocked: .* is held by ${one}, another session .* at work now`),
        'a session at work keeps its checkout'
      );
      t.matchString(held.refusal, /Once its turn ends, your next edit\s+here goes through/);
      await agentOf(CHILD, S1);
      await turn(CHILD, 'busy');
      await turn(S1, 'idle');
      t.matchString((await edits(S2)).refusal, /at work now/, 'and while its agent works');
      t.equal(server.holderOf(key), one);
      await turn(CHILD, 'idle');
      t.equal((await edits(S2)).refusal, '', "and hands it over once the agent's turn ends");
      t.equal(server.holderOf(key), two);

      const other = await glue(opts, repo);
      const third = 'ses_dddd4444beef';
      await turn(S2, 'idle');
      t.matchString(
        await other.starts(third),
        new RegExp(`held by ${two} \\(cwd, .*SUBORDINATE`),
        'another OpenCode takes nothing: it can not tell whether the holder is idle'
      );
      t.matchString(
        (await other.edits(third)).refusal,
        new RegExp(`^Edit blocked: .* is held by ${two}\\.`)
      );
    } finally {
      await server.close();
      removeAll(home);
    }
  });

test('a session that starts while another is at work is told when its edits go through', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer(settingsRoute);
  try {
    const {starts, turn, edits} = await firstGlue(
      {env: hookEnv(home, server.base), run: realRun},
      repo
    );
    await starts(S1);
    await turn(S1, 'busy');
    const lines = await starts(S2);
    t.matchString(
      lines,
      new RegExp(
        `held by ${holderOf(S1)}, another session .* at work now.*your first edit after that`
      )
    );
    t.doesNotMatchString(lines, /SUBORDINATE/, 'since the lines stay for the whole session');
    await turn(S1, 'idle');
    t.equal((await edits(S2)).refusal, '');
  } finally {
    await server.close();
    removeAll(home);
  }
});

/** Collects what `createPlugin`'s OpenCode 1 part shows, as its client would. */
const firstScreen = (fails = false) => {
  const toasts = [];
  const showToast = async ({body}) => {
    if (fails) throw new Error('no terminal');
    toasts.push(body);
  };
  return {toasts, client: {tui: {showToast}}};
};
const created = (id, directory) => ({
  event: {type: 'session.created', properties: {info: {id, directory}}}
});
const NEEDS = {
  brief: {
    code: 0,
    stdout: JSON.stringify({context: '[pc] no key: the steps\n', screen: 'Pair it.'})
  },
  'lease-claim': {code: 0, stdout: '[pc] lease: none\n'}
};

test('OpenCode 1: what a person must act on shows on their screen, once a session', async t => {
  const {toasts, client} = firstScreen();
  const hooks = await createPlugin({run: recorder(NEEDS).run}).server({directory: '/w', client});
  await hooks.event(created(S1, '/w'));
  const out = {system: []};
  await hooks['experimental.chat.system.transform']({sessionID: S1}, out);
  t.deepEqual(out.system, ['[pc] lease: none\n[pc] no key: the steps'], 'the model has the lines');
  t.deepEqual(toasts, [toastOf('Pair it.')]);

  const quiet = firstScreen();
  const calm = await createPlugin({run: recorder().run}).server({
    directory: '/w',
    client: quiet.client
  });
  await calm['experimental.chat.system.transform']({sessionID: S1}, {system: []});
  t.deepEqual(quiet.toasts, [], 'nothing where nothing waits for them');

  const failed = {system: []};
  const broken = await createPlugin({run: recorder(NEEDS).run}).server({
    directory: '/w',
    client: firstScreen(true).client
  });
  await broken['experimental.chat.system.transform']({sessionID: S1}, failed);
  t.equal(failed.system.length, 1, 'a screen that fails keeps nothing from the model');

  const none = firstScreen();
  const run = async () => ({failed: 'spawn node ENOENT'});
  const noNode = await createPlugin({run}).server({directory: '/w', client: none.client});
  await noNode['experimental.chat.system.transform']({sessionID: S1}, {system: []});
  t.deepEqual(none.toasts, [toastOf(ON_SCREEN.noNode)], 'no node at all');
});

test("OpenCode 2: the server's part sends it to the terminal that has the session open", async t => {
  const f = fakeContext({sessions: {[S1]: {id: S1, location: {directory: '/loc'}}}});
  const handlers = [];
  f.ctx.rpc = {
    register: async definition => ({
      events: {
        emit: async (name, data) => {
          for (const [rpc, on, handle] of handlers)
            if (rpc === definition.id && on === name) handle({data});
        }
      }
    })
  };
  const terminalOf = route => {
    const shown = [];
    const rpc = ({id}) => ({events: {on: (name, handle) => handlers.push([id, name, handle])}});
    screenPart.setup({
      client: {rpc},
      ui: {router: {current: () => route}, toast: {show: toast => shown.push(toast)}}
    });
    return shown;
  };
  const open = terminalOf({type: 'session', sessionID: S1});
  const others = [terminalOf({type: 'session', sessionID: S2}), terminalOf({type: 'home'})];
  await createPlugin({run: recorder(NEEDS).run}).setup(f.ctx);
  for (const text of ['hi', 'again'])
    await f.hooks['session.prompt']({sessionID: S1, prompt: {text}});
  t.deepEqual(open, [toastOf('Pair it.')], 'once');
  t.deepEqual(others, [[], []], "in no other session's terminal");
  t.equal(f.entries[0].value, '[pc] lease: none\n[pc] no key: the steps');

  const old = fakeContext({sessions: {[S1]: {id: S1, location: {directory: '/loc'}}}});
  await createPlugin({run: recorder(NEEDS).run}).setup(old.ctx);
  await old.hooks['session.prompt']({sessionID: S1, prompt: {text: 'hi'}});
  t.equal(old.entries.length, 1, 'with no way to a screen, the model still has the lines');

  const {exports: parts} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  t.ok(existsSync(new URL(`../${parts['./tui']}`, import.meta.url)), 'the package names that part');
});

test('the start hooks say what the person must act on', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  let current = {holder: 'elsewhere/0a1b2c3d', holderKind: 'agent'};
  const server = await fakeServer({
    ...settingsRoute,
    'GET /system/resume-brief': {status: 401, body: {error: 'no', code: 'unauthorized'}},
    'POST /leases/claim': () => ({
      status: 409,
      body: {error: 'held', code: 'leaseHeld', details: {current}}
    })
  });
  const payload = {session_id: S1, cwd: repo};
  const answer = async (name, env, more = {}) => {
    const r = await runHook(`${name}.mjs`, {...payload, ...more}, env, ['--harness=opencode']);
    return JSON.parse(r.stdout);
  };
  try {
    const noKey = hookEnv(home, null, {PROGRAM_CLERK_URL: server.base});
    const env = hookEnv(home, server.base);
    let r = await answer('brief', noKey);
    t.equal(r.screen, ON_SCREEN.noKey(harnessOf(['--harness=opencode'])));
    t.ok(
      r.context.startsWith('[pc] ') && r.context.includes('key.mjs'),
      'the line has the command'
    );
    r = await answer('brief', env);
    t.equal(r.screen, ON_SCREEN.refusedKey);

    r = await answer('lease-claim', env);
    t.equal(r.screen, ON_SCREEN.heldBySession('elsewhere/0a1b2c3d'));
    t.ok(r.context.startsWith('[pc] lease: '));
    current = {holder: 'pat', holderKind: 'human'};
    t.equal((await answer('lease-claim', env)).screen, ON_SCREEN.heldByPerson('pat'));
    current = {holder: holderOf(S2), holderKind: 'agent'};
    r = await answer('lease-claim', env, {beside: [{id: S2, idle: false}]});
    t.equal(r.screen, ON_SCREEN.atWork);

    const noGit = {...env};
    for (const name of Object.keys(noGit)) if (/^path$/i.test(name)) delete noGit[name];
    noGit.PATH = join(home, 'no-git');
    t.equal((await answer('lease-claim', noGit)).screen, ON_SCREEN.noGit);
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('a claim refused for a lost token, or for any reason but a holder, shows nothing', t => {
  const current = {holder: holderOf(S1), holderKind: 'agent'};
  const text = JSON.stringify({code: 'claimTokenMismatch', details: {current}});
  t.equal(heldOnScreen({status: 409, text}), '');
  t.equal(heldOnScreen({status: 409, text: '{}'}), '');
  t.equal(heldOnScreen({status: 409, text: 'not JSON'}), '');
  t.equal(heldOnScreen({status: 200, text: '{}'}), '');
  t.equal(heldOnScreen({status: 500, text: ''}), '');
});

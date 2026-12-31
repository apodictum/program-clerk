// With the payloads Copilot CLI 1.0.124 sent its probe.

import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import test from 'tape-six';
import {copilotAgent, copilotFile} from '../copilot-agents.mjs';
import {holderOf, sessionOf, sessionTagOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {hasText} from '../plugins/program-clerk/scripts/lib/copilot-home.mjs';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {
  fakeServer,
  hookEnv,
  host,
  makeRepo,
  NO_HOME,
  removeAll,
  runHook,
  scratch,
  writeProgram
} from './helpers.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PACKAGE = join(ROOT, 'copilot/program-clerk');
const COPILOT = ['--harness=copilot'];
const HOOKS = join(PACKAGE, 'com.github.copilot/hooks/hooks.json');
const GATE = 'node scripts/hooks/lease-gate.mjs --harness=copilot';
const OWN = 'node scripts/hooks/own-scripts.mjs --harness=copilot';
const S1 = '685e22c7-01ad-4185-953e-191688d8d2cc';
const S2 = 'e8e158ab-f23e-466c-9faf-16bd7d45a304';

const toolCall = (sessionId, cwd, toolName, toolArgs) => ({
  sessionId,
  timestamp: 1796865953208,
  cwd,
  toolCallId: 'custom_call_33f6dcd6646b49b8b6f15eba288eb650',
  toolName,
  toolArgs
});

const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch', ''].join('\n');

test("Copilot's adapter: an apply_patch's files, an edit's path, and Copilot's own answers", t => {
  const copilot = harnessOf(COPILOT);
  t.equal(copilot.name, 'copilot');
  const cwd = resolve('/w');
  t.deepEqual(
    copilot.payload(toolCall(S1, cwd, 'apply_patch', patch('*** Add File: note.txt', '+hi'))),
    {session_id: S1, cwd, tool_name: 'apply_patch', editTargets: [join(cwd, 'note.txt')]},
    'a file the patch adds, from the folder'
  );
  t.deepEqual(
    copilot.payload(
      toolCall(
        S1,
        cwd,
        'apply_patch',
        patch(
          '*** Update File: a.txt',
          '*** Move to: sub/b.txt',
          '@@',
          '-hi',
          '+bye',
          '*** Delete File: c.txt',
          '*** Update File: a.txt'
        )
      )
    ).editTargets,
    [join(cwd, 'a.txt'), join(cwd, 'sub/b.txt'), join(cwd, 'c.txt')],
    'every file a patch updates, moves to, or deletes, once'
  );
  const absolute = resolve('/elsewhere/x.md');
  t.deepEqual(
    copilot.payload(toolCall(S1, cwd, 'apply_patch', patch(`*** Add File: ${absolute}`)))
      .editTargets,
    [absolute],
    'a path the patch names whole'
  );
  for (const tool of ['create', 'edit', 'str_replace_editor']) {
    t.deepEqual(
      copilot.payload(toolCall(S1, cwd, tool, {path: 'a.md'})).editTargets,
      [join(cwd, 'a.md')],
      `${tool} by its path`
    );
  }
  t.deepEqual(
    copilot.payload(toolCall(S1, cwd, 'bash', {command: 'echo hi > a.md'})).editTargets,
    [],
    'a shell call is no edit'
  );
  t.deepEqual(
    copilot.payload({sessionId: S1, cwd, reason: 'complete'}),
    {session_id: S1, cwd, tool_name: '', reason: 'complete', editTargets: []},
    "a session's end keeps its reason"
  );
  t.deepEqual(copilot.payload({}), {session_id: '', cwd: '', tool_name: '', editTargets: []});
  t.deepEqual(copilot.editTools, ['apply_patch', 'create', 'edit', 'str_replace_editor']);
  t.equal(
    copilot.context('SessionStart', '[pc] a line\n'),
    '{"additionalContext":"[pc] a line\\n"}'
  );
  t.equal(copilot.context('PostToolUse', 'news'), '{"additionalContext":"news"}');
  t.equal(copilot.context('PreToolUse', 'news'), '', 'a pre-tool hook answers only a refusal');
  t.equal(copilot.context('SessionStart', ''), '');
  t.deepEqual(copilot.deny('blocked'), {
    stdout: '{"permissionDecision":"deny","permissionDecisionReason":"blocked"}',
    stderr: '',
    exitCode: 0
  });
  t.deepEqual(
    [copilot.toolsReadKeyFile, copilot.renewsKey, copilot.backgroundHooks, copilot.pairsByPrompt],
    [true, true, false, false],
    "the package's bridge reads the key file; no background hook; no /pc pair"
  );
  t.equal(copilot.lease.ttlSeconds, undefined, 'released at session end');
});

test("Copilot's sessions: COPILOT_AGENT_SESSION_ID names one to scripts, as its hooks' sessionId", t => {
  t.equal(sessionOf({...NO_HOME, COPILOT_AGENT_SESSION_ID: S1}), S1);
  t.equal(sessionTagOf(S1), '685e22c7');
  t.notEqual(holderOf(S1), holderOf(S2));
});

test("Copilot's hooks file in the package runs the plugin's hooks from the package's root", t => {
  const {version, hooks, ...others} = JSON.parse(readFileSync(HOOKS, 'utf8'));
  t.equal(version, 1);
  t.deepEqual(others, {});
  t.deepEqual(Object.keys(hooks).sort(), [
    'postToolUse',
    'preToolUse',
    'sessionEnd',
    'sessionStart'
  ]);
  const {preToolUse, ...rest} = hooks;
  for (const handler of Object.values(rest).flat()) {
    const {type, exec, args, cwd, timeoutSec, ...rest} = handler;
    const own = args[0] === 'scripts/hooks/own-scripts.mjs';
    t.deepEqual(rest, own ? {matcher: 'bash'} : {}, 'no other field');
    t.deepEqual([type, exec, cwd, timeoutSec], ['command', 'node', '${COPILOT_PLUGIN_ROOT}', 5]);
    const script = /^scripts\/hooks\/([a-z-]+\.mjs)$/.exec(args[0])?.[1];
    t.ok(script && existsSync(join(PACKAGE, 'scripts/hooks', script)), args[0]);
    t.deepEqual(
      args.slice(1).filter(arg => !arg.startsWith('--whose=') && arg !== '--after'),
      COPILOT
    );
  }
  t.ok(existsSync(join(PACKAGE, 'scripts/hooks/lease-gate.mjs')));
  t.deepEqual(
    preToolUse,
    [
      {
        type: 'command',
        bash: `${GATE} || true`,
        powershell: `${GATE}; exit 0`,
        cwd: '${COPILOT_PLUGIN_ROOT}',
        timeoutSec: 5,
        matcher: harnessOf(COPILOT).editTools.join('|')
      },
      {
        type: 'command',
        bash: `${OWN} || true`,
        cwd: '${COPILOT_PLUGIN_ROOT}',
        timeoutSec: 5,
        matcher: ['bash', ...harnessOf(COPILOT).editTools].join('|')
      }
    ],
    "each runs through a shell that exits 0 when node fails, since Copilot refuses a call whose pre-tool hook fails: the gate on the adapter's edit tools, and the plugin's question on those and Bash"
  );
});

test(
  "Copilot's gate line exits 0 when node is missing or fails, and passes a refusal on",
  {skip: process.platform === 'win32'},
  t => {
    const {bash} = JSON.parse(readFileSync(HOOKS, 'utf8')).hooks.preToolUse[0];
    const dir = scratch();
    const withNode = (name, body) => {
      mkdirSync(join(dir, name));
      writeProgram(join(dir, name, 'node'), `#!/bin/sh\n${body}\n`);
      return join(dir, name);
    };
    const refusal = '{"permissionDecision":"deny","permissionDecisionReason":"held"}';
    const lineIn = path => {
      const {status, stdout} = spawnSync('/bin/bash', ['-c', bash], {
        cwd: PACKAGE,
        env: {PATH: path},
        // Bash reads ~/.bashrc, and the PATH it sets, when its input is a socket, as Node's pipe is.
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8'
      });
      return [status, stdout];
    };
    try {
      t.deepEqual(lineIn(join(dir, 'no-node')), [0, ''], 'no node on the PATH');
      t.deepEqual(lineIn(withNode('fails', 'exit 1')), [0, ''], 'a node that fails');
      t.deepEqual(lineIn(withNode('refuses', `printf '%s' '${refusal}'`)), [0, refusal]);
    } finally {
      removeAll(dir);
    }
  }
);

test('the marketplace Copilot reads before .claude-plugin names its own package', t => {
  const market = JSON.parse(readFileSync(join(ROOT, '.github/plugin/marketplace.json'), 'utf8'));
  const claude = JSON.parse(readFileSync(join(ROOT, '.claude-plugin/marketplace.json'), 'utf8'));
  t.deepEqual([market.name, market.owner], [claude.name, claude.owner]);
  t.deepEqual(
    market.plugins.map(plugin => [plugin.name, plugin.source]),
    [['program-clerk', './copilot/program-clerk']]
  );
  const json = name => JSON.parse(readFileSync(join(PACKAGE, name), 'utf8'));
  t.equal(json('plugin.json').name, market.plugins[0].name);
  // Copilot runs a package's root `hooks.json` beside the one of its own.
  t.deepEqual(readdirSync(PACKAGE).sort(), [
    'com.github.copilot',
    'mcp.json',
    'plugin.json',
    'scripts',
    'skills'
  ]);
  const {url} = JSON.parse(readFileSync(join(ROOT, 'plugins/program-clerk/.mcp.json'), 'utf8'))
    .mcpServers['program-clerk'];
  t.deepEqual(json('mcp.json').mcpServers, {
    'program-clerk': {
      type: 'stdio',
      command: 'node',
      args: ['${PLUGIN_ROOT}/scripts/mcp-bridge.mjs', ...COPILOT, '--toolset', url]
    }
  });
});

const fromPackage = name => pathToFileURL(join(PACKAGE, 'scripts/hooks', name)).href;

const settingsRoute = {
  'POST /notes/query': ({json}) =>
    json?.folder === 'program-clerk'
      ? {body: {folder: 'program-clerk', items: [], total: 0}}
      : {body: {items: []}}
};

test("the package's hooks with Copilot's payloads: the start's context, a second session refused", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const key = `repo:github.com/example/repo@${host}:${repo}`;
  const server = await fakeServer(settingsRoute);
  try {
    const env = hookEnv(home, server.base);
    const start = {sessionId: S1, timestamp: 1, cwd: repo, source: 'new', initialPrompt: 'hi'};
    let r = await runHook(fromPackage('lease-claim.mjs'), start, env, COPILOT);
    t.equal(server.holderOf(key), `${host}/685e22c7`, 'the first session claims its checkout');
    t.matchString(JSON.parse(r.stdout).additionalContext, /^\[pc\] lease: .*claimed \(cwd\)/);
    const claim = server.requests.find(q => q.path === '/leases/claim');
    t.equal(claim?.json.ttlSeconds, undefined, 'the server default, released at session end');
    t.matchString(claim?.agent, /^program-clerk-plugin\/\d+\.\d+\.\d+ \(copilot\)$/);

    const add = session =>
      toolCall(session, repo, 'apply_patch', patch('*** Add File: a.md', '+hi'));
    r = await runHook(fromPackage('lease-gate.mjs'), add(S2), env, COPILOT);
    t.deepEqual([r.code, r.stderr], [0, ''], 'refused by its answer, exit 0');
    const answer = JSON.parse(r.stdout);
    t.equal(answer.permissionDecision, 'deny');
    t.matchString(
      answer.permissionDecisionReason,
      new RegExp(`^Edit blocked: .* is held by ${host}/685e22c7\\.`)
    );
    r = await runHook(fromPackage('lease-gate.mjs'), add(S1), env, COPILOT);
    t.deepEqual([r.code, r.stdout], [0, ''], "the holder's own edit: no opinion");

    // An agent's calls carry an id of its own, and the one that started it, an agent's too when nested.
    const [agent, nested, shell] = [
      'ce733711-d601-45ae-9acb-d497001d0f10',
      '80257cbe-913f-454b-9611-b00ca03194fb',
      '0562b03e-1da7-4f3f-ac5c-43164b62c11c'
    ];
    const logOf = (session, rows, name = 'events.jsonl') => {
      const folder = join(home, 'copilot', 'session-state', session);
      mkdirSync(folder, {recursive: true});
      writeFileSync(join(folder, name), rows.map(row => JSON.stringify(row) + '\n').join(''));
    };
    logOf(S2, [{type: 'session.start', data: {sessionId: S2}}]);
    logOf(S1, [
      {type: 'session.start', data: {sessionId: S1}},
      {type: 'subagent.started', data: {agentName: 'general-purpose'}, agentId: agent},
      {
        type: 'session.usage_record',
        data: {usage: {accounting: {sourceSessionId: shell, sequence: 1}}},
        agentId: agent
      }
    ]);
    const inAgent = {...env, COPILOT_HOME: join(home, 'copilot')};
    const by = (id, parentAgentId) => ({...add(id), agentId: id, agentType: 'x', parentAgentId});
    for (const [id, parent, what] of [
      [agent, S1, 'an agent'],
      [nested, agent, "an agent's agent"]
    ]) {
      r = await runHook(fromPackage('lease-gate.mjs'), by(id, parent), inAgent, COPILOT);
      t.deepEqual([r.code, r.stdout], [0, ''], `an edit by ${what} of the holder's`);
    }
    r = await runHook(fromPackage('lease-gate.mjs'), by(agent, S2), inAgent, COPILOT);
    t.equal(JSON.parse(r.stdout).permissionDecision, 'deny', "another session's agent");
    t.equal(
      sessionOf({COPILOT_AGENT_SESSION_ID: shell, COPILOT_HOME: inAgent.COPILOT_HOME}),
      S1,
      "a script in an agent's shell, which names a third id"
    );
    t.equal(
      sessionOf({COPILOT_AGENT_SESSION_ID: nested, COPILOT_HOME: inAgent.COPILOT_HOME}),
      nested,
      'an id no log holds stands for itself'
    );
    // A long log goes on in a new file, and the agent works on.
    const early = 'b1f0c2d3-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
    logOf(S1, [{type: 'subagent.started', data: {}, agentId: early}], 'events.1.jsonl');
    logOf(S1, [{type: 'session.journal_link', data: {previousFile: 'events.1.jsonl'}}]);
    t.equal(
      sessionOf({COPILOT_AGENT_SESSION_ID: early, COPILOT_HOME: inAgent.COPILOT_HOME}),
      S1,
      "one whose start stands in the log's earlier file"
    );

    r = await runHook(
      fromPackage('lease-release.mjs'),
      {sessionId: S1, cwd: repo, reason: 'complete'},
      env,
      COPILOT
    );
    t.equal(server.holderOf(key), '', 'sessionEnd releases it');
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('a log is searched from its end, whatever stands at the edge of a block', t => {
  const home = scratch();
  const file = join(home, 'events.jsonl');
  const text = '"0562b03e-1da7"';
  try {
    for (const [before, after] of [
      ['', ''],
      ['é'.repeat(9), ''],
      ['', '\n{}\n'],
      ['{"a":1}\n', '\n{"b":"é"}\n']
    ]) {
      writeFileSync(file, before + text + after);
      const size = statSync(file).size;
      const missed = Array.from({length: size + 2}, (_, i) => i + 1).filter(
        block => !hasText(file, text, block)
      );
      t.deepEqual(missed, [], JSON.stringify([before, after]));
      t.notOk(hasText(file, '"0562b03e-1da8"', 4));
    }
    writeFileSync(file, '');
    t.notOk(hasText(file, text));
    t.notOk(hasText(join(home, 'none.jsonl'), text));
  } finally {
    removeAll(home);
  }
});

test("the plugin's agents in the package, in the form Copilot takes", t => {
  const source = join(ROOT, 'plugins/program-clerk/agents');
  const made = join(PACKAGE, 'com.github.copilot/agents');
  const names = readdirSync(source);
  t.deepEqual(readdirSync(made).sort(), names.map(copilotFile).sort(), 'run npm run packages');
  // A checkout on Windows has CRLF line ends.
  const textOf = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  const headOf = name => textOf(join(made, copilotFile(name))).split(/^---$/m)[1];
  for (const name of names) {
    const agent = textOf(join(source, name));
    t.equal(
      textOf(join(made, copilotFile(name))),
      copilotAgent(agent),
      `${name}: run npm run packages`
    );
    t.equal(
      copilotAgent(agent.replaceAll('\n', '\r\n')),
      copilotAgent(agent),
      'whatever the line ends it is made from'
    );
    const head = headOf(name);
    t.matchString(head, /^reasoningEffort: medium$/m, "Copilot's own name for it");
    t.doesNotMatchString(
      head,
      /^(?:model|effort|omitClaudeMd):|mcp__/m,
      "nothing of Claude Code's"
    );
  }
  const tools = [...headOf('sweep-tools.md').matchAll(/^  - (.+)$/gm)].map(match => match[1]);
  t.deepEqual(tools.slice(0, 3), ['Bash', 'Read', 'Write']);
  t.ok(
    tools.slice(3).every(name => /^program-clerk\/[a-z_]+$/.test(name)),
    "the account's tools by their server's name"
  );
  t.ok(tools.includes('program-clerk/split') && new Set(tools).size === tools.length);
});

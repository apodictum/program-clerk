// Copilot asks about each script call twice, so the plugin's hook asks once for all of them. The log rows
// are cut from Copilot CLI 1.0.125's.

import test from 'tape-six';
import {existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isOwnCommand, wordsOf} from '../plugins/program-clerk/scripts/lib/consent.mjs';
import {agentFolder, dropAgentFolder} from '../plugins/program-clerk/scripts/lib/sandbox.mjs';
import {canAsk, yieldsInCopilot} from '../plugins/program-clerk/scripts/lib/copilot-home.mjs';
import {
  SCRIPTS,
  hookEnv,
  makeRepo,
  removeAll,
  runHook,
  scratch,
  slashed,
  standInPs
} from './helpers.mjs';

// Copilot's shell on Windows is PowerShell, whose commands the hook leaves to Copilot.
const POSIX = {skip: process.platform === 'win32'};
const COPILOT = ['--harness=copilot'];
const S1 = '685e22c7-01ad-4185-953e-191688d8d2cc';
const S2 = 'e8e158ab-f23e-466c-9faf-16bd7d45a304';
const script = name => slashed(fileURLToPath(new URL(`${name}.mjs`, SCRIPTS)));

/** A hook's environment under a Copilot CLI started with `args`. */
const copilotEnv = (home, args = 'copilot') => {
  const {PATH, above} = standInPs(home);
  above(args);
  return hookEnv(home, null, {COPILOT_HOME: join(home, 'copilot'), PATH});
};

const system = content => ({type: 'system.message', data: {content}});
const SYSTEM = system('You are the GitHub Copilot CLI. You are an interactive tool.');
const HEADLESS = system(
  'You are the GitHub Copilot CLI. You are running in non-interactive mode and have no way to communicate with the user.'
);
const REWORDED = system('You are the GitHub Copilot CLI. Nobody is here.');
// What a person sends from the terminal has the id of their turn; what a headless run sends has none.
const TYPED = {type: 'user.message', data: {content: 'go', clientTurnId: 'a1'}};
const SENT = {type: 'user.message', data: {content: 'go'}};
// What they send while Copilot works has no id either.
const meanwhile = delivery => ({type: 'user.message', data: {content: 'and this', delivery}});
const RESUME = {type: 'session.resume', data: {}};
const allowAll = on => ({
  type: 'session.permissions_changed',
  data: {allowAllPermissions: on, allowAllPermissionMode: on ? 'on' : 'off'}
});
const mode = newMode => ({type: 'session.mode_changed', data: {newMode}});

const logOf = (home, session, rows, client = 'github/cli') => {
  const folder = join(home, 'copilot', 'session-state', session);
  mkdirSync(folder, {recursive: true});
  writeFileSync(join(folder, 'events.jsonl'), rows.map(row => JSON.stringify(row) + '\n').join(''));
  writeFileSync(join(folder, 'workspace.yaml'), `id: ${session}\nclient_name: ${client}\n`);
};

test('a command is read as the shell reads it, or not at all', t => {
  for (const [command, words] of [
    ['node "/a b/c.mjs" list  demo', ['node', '/a b/c.mjs', 'list', 'demo']],
    [
      `node c.mjs --title='It is; $(x) > y' --a="b"c`,
      ['node', 'c.mjs', '--title=It is; $(x) > y', '--a=bc']
    ],
    ['  node c.mjs\t', ['node', 'c.mjs']],
    [`node c.mjs ''`, ['node', 'c.mjs', '']]
  ])
    t.deepEqual(wordsOf(command), words, command);
  for (const command of [
    '',
    'node c.mjs > x',
    'node c.mjs 2>&1',
    'node c.mjs | tail',
    'node c.mjs; ls',
    'node c.mjs && ls',
    'node c.mjs &',
    'node c.mjs\nls',
    "node c.mjs 'a\nb'",
    'node $X',
    'node "$X"',
    'node "`x`"',
    'node `x`',
    'node "a\\"b"',
    'node a\\ b',
    'node "a!b"',
    'node ~/x',
    'node *.mjs',
    'node {a,b}',
    'node (x)',
    'node c.mjs # x',
    'node "c.mjs',
    "node c.mjs 'x"
  ])
    t.equal(wordsOf(command), null, JSON.stringify(command));
  const long = `node ${'a'.repeat(50_000)}`;
  t.equal(wordsOf(`${long}$`), null, 'a long one that fails, at once');
});

test("the plugin's own scripts, alone, on files the agent may read", POSIX, t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const temp = join(home, 'temp');
  const outside = join(home, 'outside');
  const sheets = join(home, 'cache', 'program-clerk', 'sweep', S1);
  // The same text names the sheet from the test's folder, and a file of the checkout from `deep`.
  const text = relative(process.cwd(), join(sheets, 'w.json'));
  const deep = join(repo, ...text.split(sep).flatMap(part => (part === '..' ? ['d'] : [])));
  for (const dir of [temp, outside, sheets, dirname(join(deep, text))])
    mkdirSync(dir, {recursive: true});
  for (const file of [
    join(repo, 'in.md'),
    join(temp, 'body.md'),
    join(outside, 'secret'),
    join(sheets, 'w.json'),
    join(deep, text)
  ])
    writeFileSync(file, 'x');
  writeFileSync(join(repo, 'plan.json'), JSON.stringify({summaryFile: join(outside, 'secret')}));
  symlinkSync(join(outside, 'secret'), join(temp, 'link.md'));
  symlinkSync(join(outside, 'gone'), join(temp, 'broken.md'));
  const env = {XDG_CACHE_HOME: join(home, 'cache')};
  const own = (command, cwd = repo) => isOwnCommand(command, {cwd, env, temp: [temp]});
  const queue = `node "${script('queue')}"`;
  for (const command of [
    `node "${script('digest')}"`,
    `${queue} list demo`,
    `${queue} file demo --title "A thing: one, two" --body-file ${temp}/body.md`,
    `${queue} file demo --title x --body-file=${temp}/body.md`,
    `${queue} file demo --title x --body-file in.md`,
    `node ${script('wrap')} ${temp}/body.md --slug a`,
    `node ${script('notes')} put topics/a.md --file in.md --title "A" --type permanent`,
    `node ${script('handoff')} who`,
    `node ${script('handoff')} verify h1 --file ${temp}/body.md --check "npm test" --exit 0`,
    `node ${script('sweep/triage')} show --worksheet=${sheets}/w.json`,
    `node ${script('sweep/triage')} show --worksheet=../cache/program-clerk/sweep/${S1}/w.json`,
    `node ${script('sweep/compact')} execute --plan=${sheets}/w.json`
  ])
    t.ok(own(command), command);
  for (const command of [
    `${queue} list demo > x`,
    `${queue} file demo --title x --body-file ${outside}/secret`,
    `${queue} file demo --title x --body-file=${outside}/secret`,
    `${queue} file demo --title x --body-file ../outside/secret`,
    `${queue} file demo --title x --body-file ${temp}/link.md`,
    `${queue} file demo --title x --body-file ${temp}/broken.md`,
    `node ${script('wrap')} /etc/passwd`,
    `node ${script('notes')} put topics/a.md --file ${outside}/secret --title A --type permanent`,
    `node ${script('key')} show`,
    `node ${script('mcp-headers')}`,
    `node ${script('hooks/brief')}`,
    `node ${script('handoff')} remove ${repo}`,
    `node ${script('handoff')} verify h1 --from ${repo} --check "npm test" --exit 0`,
    `node ${script('handoff')} verify h1 --file ${outside}/secret --check "npm test" --exit 0`,
    `node ${script('sweep/sweep')} next --state=${temp}/body.md`,
    `node ${script('sweep/compact')} execute projects/x/logs --plan=plan.json`,
    `node ${script('sweep/compact')} release --plan ${temp}/body.md`,
    `node ${temp}/scripts/queue.mjs list demo`,
    `node --require ${temp}/body.md ${script('queue')} list demo`,
    `X=1 ${queue} list demo`,
    `env ${queue} list demo`,
    `nodejs ${script('queue')} list demo`,
    'node',
    ''
  ])
    t.notOk(own(command), command);
  t.notOk(own(`${queue} list demo`, outside), 'in no checkout');
  t.notOk(
    own(`node ${script('sweep/triage')} show --worksheet=${text}`, deep),
    "a sheet's path is read from the command's folder"
  );
  removeAll(home);
});

test('the hook may ask only where Copilot would put a question to the person', t => {
  const home = scratch();
  const env = {COPILOT_HOME: join(home, 'copilot')};
  const asks = (rows, client) => {
    logOf(home, S1, rows, client);
    return canAsk(S1, env);
  };
  for (const [rows, what] of [
    [[TYPED, SYSTEM], 'a terminal at its default'],
    [[mode('plan'), TYPED, SYSTEM], 'plan mode'],
    [[allowAll(true), TYPED, SYSTEM, allowAll(false)], 'allow-all, turned off again'],
    [[mode('autopilot'), TYPED, SYSTEM, mode('interactive')], 'autopilot, left again'],
    [[SENT, HEADLESS, RESUME, TYPED, SYSTEM], 'a headless session a person went on with'],
    [[TYPED, SYSTEM, {...SENT, agentId: S2}], "an agent's prompt after the person's"],
    [[TYPED, SYSTEM, {...SENT, data: {content: 'x', source: 'skill-queue'}}], "and a skill's text"],
    [[TYPED, SYSTEM, meanwhile('steering')], 'a message sent while Copilot works'],
    [[TYPED, SYSTEM, meanwhile('queued')], 'and one kept until it is done']
  ])
    t.ok(asks(rows), what);
  for (const [rows, what] of [
    [[SENT, HEADLESS], 'a headless run, where a question is a refusal'],
    [[SENT, REWORDED], 'one whose prompt says so in other words'],
    [[TYPED, HEADLESS], 'one whose message has an id'],
    [[TYPED, SYSTEM, RESUME, SENT, HEADLESS], "a headless run on a terminal's session"],
    [[TYPED, SYSTEM, RESUME, SENT, REWORDED], 'the same, in other words'],
    [[TYPED, SYSTEM, RESUME], 'one whose message is not in the log yet'],
    [[SENT, REWORDED, meanwhile('steering')], 'one sent a message while it works'],
    [[TYPED, SYSTEM, RESUME, meanwhile('queued')], 'one whose own first message is not there'],
    [[allowAll(true), TYPED, SYSTEM], 'allow-all, where nothing is asked'],
    [[TYPED, SYSTEM, mode('autopilot')], 'autopilot, where a question is a refusal too'],
    [[SYSTEM], 'a log with no message'],
    [[TYPED], 'a log with no prompt of the system'],
    [[], 'an empty log']
  ])
    t.notOk(asks(rows), what);
  t.notOk(asks([TYPED, SYSTEM], 'vscode-agent-host'), 'another client, not tried');
  t.notOk(canAsk(S2, env), 'no log');
  removeAll(home);
});

test("a rule of the person's that could name the scripts leaves them to Copilot", t => {
  const yields = args =>
    yieldsInCopilot({
      pid: 40,
      processOf: pid =>
        ({
          40: [30, 'S', 'bash -c node scripts/hooks/own-scripts.mjs --harness=copilot || true'],
          30: [20, 'Rl+', `/home/x/.local/lib/copilot-linux-x64/copilot${args}`],
          20: [1, 'Ssl+', `node /home/x/.local/bin/copilot${args}`]
        })[pid]
    });
  for (const args of [
    ' --deny-tool shell(node:*)',
    ' --deny-tool=shell(node)',
    ' --allow-all-tools --deny-tool shell --model x',
    ' --deny-tool write',
    ' --deny-tool=write(/tmp/a.json)',
    ' --deny-tool=shell(git push), shell(node:*)',
    ' --deny-tool shell(git push) shell(node)',
    ' --deny-tool shell(git push) --deny-tool=shell(node)',
    ' --deny-tool shell(*)',
    ' --deny-tool shell(git push) then list'
  ])
    t.ok(yields(args), args);
  for (const args of [
    '',
    ' --allow-tool shell(node:*)',
    ' --deny-url example.test',
    ' --deny-tool shell(git push)',
    ' --allow-all-tools --deny-tool=shell(git push), shell(rm:*) --model x',
    ' --deny-tool shell(git push) shell(rm) -p list'
  ])
    t.notOk(yields(args), args || 'no flag');
  const runtime = '/opt/code/resources/app/copilot-sdk-linux-x64/copilot-runtime --headless';
  for (const args of ['/opt/code/code', runtime])
    t.ok(yieldsInCopilot({pid: 9, processOf: () => [1, 'S', args]}), `another client: ${args}`);
  const noPs = () => {
    throw new Error('no ps');
  };
  t.ok(yieldsInCopilot({pid: 9, processOf: noPs}), 'where no process can be read');
});

test(
  'one question: a No leaves it to Copilot for the session, a Yes ends the questions',
  POSIX,
  async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'repo'));
    const env = copilotEnv(home);
    const command = `node "${script('queue')}" list demo`;
    let calls = 0;
    const call = (sessionId, more = {}) => ({
      sessionId,
      cwd: repo,
      toolCallId: `c${++calls}`,
      toolName: 'bash',
      toolArgs: {command, description: 'x'},
      ...more
    });
    const before = async payload => {
      const r = await runHook('own-scripts.mjs', payload, env, COPILOT);
      t.deepEqual([r.code, r.stderr], [0, '']);
      return r.stdout === '' ? null : JSON.parse(r.stdout);
    };
    const after = payload => runHook('own-scripts.mjs', payload, env, ['--after', ...COPILOT]);
    try {
      logOf(home, S1, [TYPED, SYSTEM]);
      logOf(home, S2, [TYPED, SYSTEM]);
      t.equal(
        await before(call(S1, {toolArgs: {command: 'ls'}})),
        null,
        "a command that isn't ours"
      );
      const asked = await before(call(S1));
      t.equal(asked.permissionDecision, 'ask');
      t.matchString(asked.permissionDecisionReason, /Program Clerk's scripts/);
      t.equal(await before(call(S1)), null, 'asked once a session, so a No stands');
      const other = call(S1);
      await after(other);
      t.equal(
        await before(call(S1)),
        null,
        "Copilot's own question, answered for one call, is no Yes to ours"
      );

      const second = call(S2);
      t.equal((await before(second)).permissionDecision, 'ask', 'the next session asks');
      const r = await after(second);
      t.deepEqual([r.code, r.stdout, r.stderr], [0, '', '']);
      for (const session of [S1, S2])
        t.deepEqual(
          await before(call(session)),
          {permissionDecision: 'allow'},
          'a Yes holds on the machine'
        );
      const agent = {agentId: 'ce733711-d601-45ae-9acb-d497001d0f10', parentAgentId: S1};
      t.deepEqual(
        await before(call(agent.agentId, agent)),
        {permissionDecision: 'allow'},
        "an agent's call"
      );
      t.equal(
        await before(call(S1, {toolArgs: {command: `${command} > x`}})),
        null,
        'with a redirect'
      );

      for (const more of [{shellId: 'a', mode: 'sync', initial_wait: 120}, {mode: 'async'}])
        t.equal(
          (await before(call(S1, {toolArgs: {command, ...more}})))?.permissionDecision,
          'allow',
          JSON.stringify(more)
        );
      for (const more of [{mode: 'async', detach: true}, {requestSandboxBypass: true}])
        t.equal(
          await before(call(S1, {toolArgs: {command, ...more}})),
          null,
          `a call that can leave Copilot's sandbox: ${JSON.stringify(more)}`
        );
      copilotEnv(home, 'copilot --deny-tool shell(node:*)');
      t.equal(await before(call(S1)), null, "none past the person's own rule");
      copilotEnv(home);

      const file = join(home, 'state', 'program-clerk', 'copilot-allowed');
      t.ok(existsSync(file) && readFileSync(file, 'utf8'));
      rmSync(file);
      t.equal(await before(call(S1)), null, 'taken back by removing the file');
    } finally {
      removeAll(home);
    }
  }
);

test('a headless run is never asked, and takes the Yes given before', POSIX, async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const env = copilotEnv(home);
  const payload = {
    sessionId: S1,
    cwd: repo,
    toolCallId: 'c1',
    toolName: 'bash',
    toolArgs: {command: `node ${script('digest')}`}
  };
  logOf(home, S1, [SENT, HEADLESS]);
  let r = await runHook('own-scripts.mjs', payload, env, COPILOT);
  t.deepEqual([r.code, r.stdout], [0, '']);
  mkdirSync(join(home, 'state', 'program-clerk'), {recursive: true});
  writeFileSync(join(home, 'state', 'program-clerk', 'copilot-allowed'), 'yes\n');
  r = await runHook('own-scripts.mjs', payload, env, COPILOT);
  t.deepEqual(JSON.parse(r.stdout), {permissionDecision: 'allow'});
  removeAll(home);
});

test(
  "a Yes covers the files the plugin's agents write in its own temp folders, and no other",
  POSIX,
  async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'repo'));
    const env = copilotEnv(home);
    const mine = agentFolder('', {COPILOT_AGENT_SESSION_ID: S1});
    const beside = scratch();
    const write = async (toolName, toolArgs) => {
      const payload = {sessionId: S1, cwd: repo, toolCallId: 'w1', toolName, toolArgs};
      const r = await runHook('own-scripts.mjs', payload, env, COPILOT);
      t.deepEqual([r.code, r.stderr], [0, '']);
      return r.stdout === '' ? null : JSON.parse(r.stdout).permissionDecision;
    };
    const adds = (...paths) =>
      [
        '*** Begin Patch',
        ...paths.flatMap(path => [`*** Add File: ${path}`, '+x']),
        '*** End Patch'
      ].join('\n');
    try {
      logOf(home, S1, [TYPED, SYSTEM]);
      const file = join(mine, 'findings.json');
      t.equal(await write('apply_patch', adds(file)), null, 'before any Yes, Copilot asks');
      mkdirSync(join(home, 'state', 'program-clerk'), {recursive: true});
      writeFileSync(join(home, 'state', 'program-clerk', 'copilot-allowed'), 'yes\n');
      mkdirSync(join(mine, 'scratch-1'));
      symlinkSync(home, join(mine, 'out'));
      symlinkSync(join(home, 'gone'), join(mine, 'broken'));
      symlinkSync(home, `${mine}-link`);
      for (const [tool, args] of [
        ['apply_patch', adds(file)],
        ['apply_patch', adds(file, join(mine, 'scratch-1', 'decisions.json'))],
        ['apply_patch', adds(join(mine, 'a folder yet to be made', 'b.json'))],
        ['create', {path: file, file_text: '{}'}],
        ['edit', {path: file, old_str: 'a', new_str: 'b'}]
      ])
        t.equal(await write(tool, args), 'allow', `${tool}: ${JSON.stringify(args).slice(0, 90)}`);
      for (const [tool, args] of [
        ['apply_patch', adds(file, join(repo, 'a.md'))],
        ['apply_patch', adds(file, 'a.md')],
        [
          'apply_patch',
          `*** Begin Patch\n*** Add File: ${file}\n+x\n  *** Add File: ${repo}/a.md\n+x\n*** End Patch`
        ],
        ['apply_patch', adds(`${mine}/../x.json`)],
        ['apply_patch', adds(join(mine, 'out', 'x.json'))],
        ['apply_patch', adds(join(mine, 'broken'))],
        ['apply_patch', adds(`${mine}-link/x.json`)],
        ['apply_patch', adds(`${mine}-none/x.json`)],
        ['apply_patch', adds(mine)],
        ['apply_patch', adds(join(beside, 'x.json'))],
        ['apply_patch', '*** Begin Patch\n*** End Patch'],
        ['create', {path: join(repo, 'a.md')}],
        ['create', {}]
      ])
        t.equal(await write(tool, args), null, `${tool}: ${JSON.stringify(args).slice(0, 120)}`);
    } finally {
      rmSync(`${mine}-link`, {force: true});
      dropAgentFolder(mine);
      removeAll(beside);
      removeAll(home);
    }
  }
);

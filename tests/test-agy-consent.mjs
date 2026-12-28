// Antigravity runs the agent's commands in a sandbox, so the plugin's hook asks once and runs its own
// scripts outside. What each answer does is tests/containers/agy.sh's STAGE=limits.

import {chmodSync, existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {canAskInAgy, yieldsInAgy} from '../plugins/program-clerk/scripts/lib/agy-home.mjs';
import {
  SCRIPTS,
  hookEnv,
  makeRepo,
  removeAll,
  runHook,
  runScript,
  scratch,
  standInPs
} from './helpers.mjs';

// Windows has no `ps`, and its commands are PowerShell's, which the hook leaves to Antigravity.
const POSIX = {skip: process.platform === 'win32'};
const AGY = ['--harness=antigravity'];
const S1 = '43b2b0b0-92ae-4553-ac4a-bbf0f05b7d3f';
const S2 = '9bb5a89e-f983-46cc-8164-4b9e4a3ac56b';
const AGENT = '7c002199-f402-4079-b542-88c6c8650225';
const script = name => fileURLToPath(new URL(`${name}.mjs`, SCRIPTS));

const settingsIn = (home, settings) => {
  const folder = join(home, '.gemini', 'antigravity-cli');
  mkdirSync(folder, {recursive: true});
  writeFileSync(
    join(folder, 'settings.json'),
    typeof settings === 'string' ? settings : JSON.stringify(settings)
  );
};

test('the hook may ask only under a CLI that a person types in and that asks', t => {
  const home = scratch();
  // What `ps` says of each process above the hook: its parent, its state, and its command line.
  const asks = (args, {stat = 'Ssl+', settings} = {}) => {
    if (settings !== undefined) settingsIn(home, settings);
    const table = {
      30: [20, 'S', 'sh -c node ./scripts/hooks/own-scripts.mjs'],
      20: [1, stat, args]
    };
    return canAskInAgy({home, pid: 30, processOf: pid => table[pid]});
  };
  for (const args of [
    'agy',
    '/home/x/.local/bin/agy --model Flash',
    'agy --continue --sandbox',
    'agy --prompt-interactive explain this'
  ])
    t.ok(asks(args), args);
  for (const args of [
    'agy -p list the queue',
    'agy --continue --print list',
    'agy --prompt=list',
    'agy --dangerously-skip-permissions',
    'agy --settings {"toolPermission":"always-proceed"}',
    'agy --input-format stream-json',
    '/opt/Antigravity/language_server --port 1',
    'bash -c agy'
  ])
    t.notOk(asks(args), args);
  t.notOk(asks('agy', {stat: 'Sl'}), 'in no terminal');
  t.notOk(asks('agy', {settings: {toolPermission: 'always-proceed'}}), 'where it asks nothing');
  t.notOk(asks('agy', {settings: '{'}), 'where its settings cannot be read');
  t.ok(asks('agy', {settings: {toolPermission: 'proceed-in-sandbox'}}));
  t.notOk(
    canAskInAgy({
      home,
      pid: 30,
      processOf: () => {
        throw new Error('no ps');
      }
    }),
    'where no process can be read'
  );
  removeAll(home);
});

test("a rule of the person's that could name the scripts leaves them to Antigravity", t => {
  const home = scratch();
  const yields = (permissions, args = 'agy') => {
    settingsIn(home, {permissions});
    return yieldsInAgy({home, pid: 20, processOf: () => [1, 'S', args]});
  };
  for (const rule of [
    'command(node)',
    'command(node /a/b.mjs)',
    'command(*)',
    'command(/usr/bin/node)',
    'command(regex:node .*)',
    'command(regex:.*)',
    'command()'
  ])
    for (const list of ['deny', 'ask']) t.ok(yields({[list]: [rule]}), `${list} ${rule}`);
  for (const permissions of [
    undefined,
    {},
    {allow: ['command(node)']},
    {deny: ['command(rm -rf)', 'command(sudo)', 'read_file(/home/x/.aws)'], ask: ['mcp(sql/*)']},
    // Antigravity holds the hook's answer to these by itself.
    {deny: ['unsandboxed(node)'], ask: ['unsandboxed(*)']}
  ])
    t.notOk(yields(permissions), JSON.stringify(permissions));
  t.ok(yields({}, 'agy --settings /a/settings.json'), 'settings of its own');
  t.ok(yields({}, '/opt/Antigravity/language_server'), 'another client');
  t.ok(yields({deny: [1]}), 'a rule in a form of its own');
  settingsIn(home, '{');
  t.ok(yieldsInAgy({home, pid: 20, processOf: () => [1, 'S', 'agy']}), 'settings nobody can read');
  removeAll(home);
});

test(
  "one question, then the plugin's own scripts run outside the sandbox unasked",
  POSIX,
  async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'repo'));
    const {PATH, above} = standInPs(home);
    const env = {...hookEnv(home, null), HOME: home, PATH};
    const queue = `node "${script('queue')}" list demo`;
    let calls = 0;
    const call = (session, command = queue, agent = session, more = {}) => ({
      conversationId: agent,
      rootConversationId: session,
      workspacePaths: [repo],
      toolCall: {id: `c${++calls}`, name: 'run_command', args: {CommandLine: command, ...more}}
    });
    const before = async payload => {
      const r = await runHook('own-scripts.mjs', payload, env, AGY);
      t.deepEqual([r.code, r.stderr], [0, '']);
      return r.stdout === '' ? null : JSON.parse(r.stdout);
    };
    const after = payload => runHook('own-scripts.mjs', payload, env, ['--after', ...AGY]);
    const outside = {overwrite: {BypassSandbox: true}};
    const answer = join(home, 'state', 'program-clerk', 'antigravity-allowed-2');
    try {
      above('agy -p list');
      t.equal(await before(call(S1)), null, 'a headless run is never asked');
      above('agy');
      t.equal(await before(call(S1, 'ls')), null, "a command that isn't ours");
      const kept = join(home, 'state', 'program-clerk');
      mkdirSync(kept, {recursive: true});
      writeFileSync(join(kept, 'antigravity-allowed'), 'c0');
      const {reason, ...asked} = await before(call(S1));
      t.deepEqual(
        asked,
        {decision: 'force_ask', ...outside},
        'a Yes to an earlier question is none'
      );
      t.matchString(reason, /^Let Program Clerk's scripts run outside Antigravity's sandbox/);
      t.equal(await before(call(S1)), null, 'asked once a session, so a No stands');
      await after(call(S1));
      t.equal(await before(call(S1)), null, "Antigravity's own question is no Yes to ours");

      const inAgent = call(S2, queue, AGENT);
      t.equal(await before(inAgent), null, "an agent's panel would not show the question");
      await after(inAgent);
      t.notOk(existsSync(answer), 'so a Yes there answers none of ours');
      const second = call(S2);
      t.equal((await before(second)).decision, 'force_ask', 'the next session asks');
      const r = await after(second);
      t.deepEqual([r.code, r.stdout, r.stderr], [0, '', '']);
      t.ok(existsSync(answer));
      for (const [session, agent] of [[S1], [S2], [S2, AGENT]])
        t.deepEqual(
          await before(call(session, queue, agent)),
          {decision: 'auto_approve', ...outside},
          "a Yes holds, for an agent's call too"
        );
      const declared = {
        BypassSandbox: false,
        IsDaemon: false,
        NotificationTimeoutSeconds: 30,
        WaitMsBeforeAsync: 500,
        toolSummary: 'Queue list'
      };
      t.deepEqual(
        await before(call(S1, queue, S1, declared)),
        {decision: 'auto_approve', ...outside},
        'with every argument Antigravity declares'
      );
      t.equal(await before(call(S1, queue, S1, {Cwd: home})), null, 'and none with one more');
      above('agy -p list');
      t.equal((await before(call(S1))).decision, 'auto_approve', 'in a headless run too');
      for (const command of [`${queue} > x`, `node "${script('key')}" show`, 'curl example.test'])
        t.equal(await before(call(S1, command)), null, command);
      settingsIn(home, {permissions: {deny: ['command(node)']}});
      t.equal(await before(call(S1)), null, "and none past the person's own rule");
    } finally {
      removeAll(home);
    }
  }
);

test(
  'a script the sandbox holds says so, and how to run it, whatever key it sees',
  POSIX,
  async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'repo'));
    const state = join(home, 'hidden');
    mkdirSync(state);
    chmodSync(state, 0o500);
    const env = {
      ...hookEnv(home, null),
      XDG_STATE_HOME: state,
      ANTIGRAVITY_CONVERSATION_ID: S1,
      ANTIGRAVITY_ROOT_CONVERSATION_ID: S1
    };
    delete env.PROGRAM_CLERK_KEY;
    try {
      const held = await runScript('queue.mjs', ['list', 'demo'], {cwd: repo, env});
      t.equal(held.code, 1);
      t.matchString(held.stderr, /Antigravity's sandbox keeps this command from/);
      t.matchString(
        held.stderr,
        /Run the same command again, with `BypassSandbox` set to true\.\s*$/
      );
      t.doesNotMatchString(held.stderr, /no key/);
      chmodSync(state, 0o700);
      const free = await runScript('queue.mjs', ['list', 'demo'], {cwd: repo, env});
      t.matchString(free.stderr, /^no key/, 'with none in sight and nothing held');
    } finally {
      chmodSync(state, 0o700);
      removeAll(home);
    }
  }
);

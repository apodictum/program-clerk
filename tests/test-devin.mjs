// With the payloads the Devin CLI 3000.17.16 sent its probe (tests/containers/devin.sh).

import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {holderOf, sessionOf, sessionTagOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {scriptsIn} from '../plugins/program-clerk/scripts/lib/session-name.mjs';
import {devinSkill} from '../devin-agents.mjs';
import {
  fakeServer,
  hookEnv,
  host,
  makeRepo,
  removeAll,
  runHook,
  runScript,
  scratch
} from './helpers.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PLUGIN = join(ROOT, 'plugins/program-clerk');
const PACKAGE = join(ROOT, 'devin/program-clerk');
const DEVIN = ['--harness=devin'];
// Session names the probe's sessions had, and one that shares the first one's first word.
const S1 = 'cliff-unicorn';
const S2 = 'legendary-citizen';
const S3 = 'legendary-mango';

const toolCall = (sessionId, tool_name, tool_input) => ({
  hook_event_name: 'PreToolUse',
  tool_name,
  tool_input,
  tool_use_id: 'call-26aed8bc-e760-4113-b12f-5a12c769a475',
  session_id: sessionId,
  prompt_id: '43d64c26-ec5a-416b-8241-eec0a9da4b1f'
});

test("Devin's adapter: a write's or an edit's file, the folder from its variable, JSON answers", t => {
  const devin = harnessOf(DEVIN);
  t.equal(devin.name, 'devin');
  const cwd = resolve('/w');
  const write = toolCall(S1, 'write', {content: 'hi\n', file_path: join(cwd, 'note.txt')});
  const saved = process.env.DEVIN_PROJECT_DIR;
  try {
    process.env.DEVIN_PROJECT_DIR = cwd;
    t.deepEqual(
      devin.payload(write),
      {...write, cwd, editTargets: [join(cwd, 'note.txt')]},
      "the payload names no folder, and Devin's variable does"
    );
    t.deepEqual(
      devin.payload(
        toolCall(S1, 'edit', {file_path: 'sub/a.md', old_string: 'hi', new_string: 'bye'})
      ).editTargets,
      [join(cwd, 'sub/a.md')],
      'a relative path from the folder'
    );
    t.deepEqual(
      devin.payload(toolCall(S1, 'exec', {command: 'echo hi > a.md'})).editTargets,
      [],
      'a shell call is no edit'
    );
    t.deepEqual(
      devin.payload(toolCall(S1, 'read', {file_path: join(cwd, 'a.md')})).editTargets,
      [],
      'a read is no edit'
    );
    t.deepEqual(
      devin.payload(
        toolCall(S1, 'notebook_edit', {
          cell_number: 0,
          edit_mode: 'replace',
          new_source: 'print("bye")',
          notebook_path: join(cwd, 'probe.ipynb')
        })
      ).editTargets,
      [join(cwd, 'probe.ipynb')]
    );
    const patch = `*** Begin Patch\n*** Update File: a.md\n@@\n-hi\n+bye\n*** Add File: ${join(cwd, 'b.md')}\n+hi\n*** End Patch`;
    for (const input of [{input: patch}, {command: patch}, {patch, workdir: cwd}, patch])
      t.deepEqual(
        devin.payload(toolCall(S1, 'apply_patch', input)).editTargets,
        [join(cwd, 'a.md'), join(cwd, 'b.md')],
        'each file the patch names, whichever field holds it'
      );
    t.deepEqual(devin.payload(toolCall(S1, 'apply_patch', {input: 7, x: null})).editTargets, []);
    delete process.env.DEVIN_PROJECT_DIR;
    t.equal(devin.payload({}).cwd, '', 'no folder is text');
  } finally {
    if (saved === undefined) delete process.env.DEVIN_PROJECT_DIR;
    else process.env.DEVIN_PROJECT_DIR = saved;
  }
  t.deepEqual(devin.editTools, ['write', 'edit', 'notebook_edit', 'apply_patch']);
  t.equal(
    devin.context('SessionStart', '[pc] a line\n'),
    '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"[pc] a line\\n"}}',
    'a plain answer never reaches the model'
  );
  t.equal(devin.context('PreToolUse', 'news'), '', 'a pre-tool hook answers only a refusal');
  t.deepEqual(devin.deny('blocked'), {stdout: '', stderr: 'blocked', exitCode: 2});
  t.deepEqual(
    [devin.toolsReadKeyFile, devin.renewsKey, devin.backgroundHooks, devin.pairsByPrompt],
    [true, true, false, false],
    'the tools are the bridge, which reads the key file; no background hook; no /pc pair'
  );
  t.equal(devin.lease.ttlSeconds, undefined, 'released at session end');
});

test("Devin's sessions: a name whole, since two names can share their first eight characters", t => {
  t.deepEqual([sessionTagOf(S1), sessionTagOf(S2), sessionTagOf(S3)], [S1, S2, S3]);
  t.equal(S2.slice(0, 8), S3.slice(0, 8));
  t.notEqual(holderOf(S2), holderOf(S3));
  t.equal(
    sessionTagOf('28c2fc5b-d435-4761-bf90-2306039c8e46'),
    '28c2fc5b',
    'a UUID keeps its head'
  );
});

const filesOf = dir =>
  readdirSync(dir, {recursive: true})
    .filter(name => statSync(join(dir, name)).isFile())
    .map(name => name.replace(/\\/g, '/'))
    .sort();

test("Devin's package names the bridge; its hooks are its own, one string each", t => {
  const manifest = JSON.parse(readFileSync(join(PACKAGE, '.devin-plugin/plugin.json'), 'utf8'));
  t.matchString(manifest.description, /^Connects Devin /);
  t.notOk('skills' in manifest, "the package's own skills/, Devin's default");
  const bridge = manifest.mcpServers['program-clerk'];
  t.equal(bridge.command, 'node');
  const [script, ...rest] = bridge.args;
  t.ok(existsSync(script.replace('${PLUGIN_ROOT}', PACKAGE)), "the bridge, in the package's copy");
  t.deepEqual(rest, ['--harness=devin', '--toolset', 'https://api.programclerk.dev/mcp']);
  t.deepEqual(
    readdirSync(PACKAGE).sort(),
    ['.devin-plugin', 'agents', 'hooks.json', 'scripts', 'skills'],
    'no AGENTS.md, which Devin injects as a rule, and no hooks/hooks.json, which it also runs'
  );

  const {hooks, ...others} = JSON.parse(readFileSync(join(PACKAGE, 'hooks.json'), 'utf8'));
  t.deepEqual(others, {});
  t.deepEqual(Object.keys(hooks).sort(), [
    'PermissionRequest',
    'PostToolUse',
    'PreToolUse',
    'SessionEnd',
    'SessionStart',
    'UserPromptSubmit'
  ]);
  t.deepEqual(
    hooks.PreToolUse.map(group => group.matcher),
    [`^(${harnessOf(DEVIN).editTools.join('|')})$`, '^(exec|write|edit)$'],
    'the gate matches the tools the adapter names, and no tool whose name holds one, as write_to_process'
  );
  const handlers = Object.values(hooks).flatMap(groups => groups.flatMap(group => group.hooks));
  for (const {type, command, timeout, ...rest} of handlers) {
    t.deepEqual(rest, {}, 'no other field: Devin drops a handler with `args`');
    t.equal(type, 'command');
    t.equal(timeout, 5, 'an explicit timeout');
    const name =
      /^node "\$\{PLUGIN_ROOT\}\/scripts\/hooks\/([a-z-]+\.mjs)"(?: --whose=(?:team|me)| --after)? --harness=devin$/.exec(
        command
      )?.[1];
    t.ok(name && existsSync(join(PACKAGE, 'scripts/hooks', name)), command);
  }
});

test("Devin's package's scripts and skills are the plugin's, byte for byte but for /sweep's own agent", t => {
  const SWEEP = 'sweep/SKILL.md';
  for (const folder of ['scripts', 'skills']) {
    const source = filesOf(join(PLUGIN, folder));
    t.deepEqual(filesOf(join(PACKAGE, folder)), source, `${folder}: run npm run packages`);
    const differ = source.filter(
      name =>
        existsSync(join(PACKAGE, folder, name)) &&
        !readFileSync(join(PLUGIN, folder, name)).equals(readFileSync(join(PACKAGE, folder, name)))
    );
    t.deepEqual(differ, folder === 'skills' ? [SWEEP] : [], `${folder}: run npm run packages`);
  }
  const [theirs, ours] = [PACKAGE, PLUGIN].map(root =>
    readFileSync(join(root, 'skills', SWEEP), 'utf8')
  );
  t.equal(theirs, devinSkill(ours), 'run npm run packages');
  const unix = ours.replaceAll('\r\n', '\n');
  t.equal(devinSkill(unix.replaceAll('\n', '\r\n')).replaceAll('\r\n', '\n'), devinSkill(unix));
  for (const name of filesOf(join(PACKAGE, 'skills')).filter(name => name.endsWith('SKILL.md'))) {
    const [, head] = readFileSync(join(PACKAGE, 'skills', name), 'utf8').split(/^---\r?$/m);
    t.doesNotMatchString(
      head,
      /^(?:agent|subagent|context|model):/m,
      `${name}: Devin would run it in an agent, which can start no other`
    );
  }
});

test("the plugin's hooks with Devin's payloads: the start's context, a second session refused", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer({'POST /notes/query': {body: {items: [], total: 0}}});
  try {
    const env = hookEnv(home, server.base, {DEVIN_PROJECT_DIR: repo});
    const start = {hook_event_name: 'SessionStart', source: 'startup', session_id: S1};
    let r = await runHook('lease-claim.mjs', start, env, DEVIN);
    const claim = server.requests.find(q => q.path === '/leases/claim');
    const {resource} = claim.json;
    t.equal(server.holderOf(resource), `${host}/${S1}`, 'the first session claims its checkout');
    t.matchString(
      JSON.parse(r.stdout).hookSpecificOutput.additionalContext,
      /^\[pc\] lease: .*claimed \(cwd\)/
    );
    t.equal(claim.json.ttlSeconds, undefined, 'the server default, released at session end');
    t.matchString(claim.agent, /^program-clerk-plugin\/\d+\.\d+\.\d+ \(devin\)$/);

    const write = session =>
      toolCall(session, 'write', {content: 'hi\n', file_path: join(repo, 'a.md')});
    r = await runHook('lease-gate.mjs', write(S2), env, DEVIN);
    t.deepEqual([r.code, r.stdout], [2, ''], 'refused by exit 2');
    t.matchString(r.stderr, new RegExp(`^Edit blocked: .* is held by ${host}/${S1}\\.`));
    r = await runHook('lease-gate.mjs', write(S1), env, DEVIN);
    t.deepEqual([r.code, r.stdout, r.stderr], [0, '', ''], "the holder's own edit: no opinion");

    r = await runHook(
      'lease-release.mjs',
      {hook_event_name: 'SessionEnd', reason: 'other', session_id: S1},
      env,
      DEVIN
    );
    t.equal(server.holderOf(resource), '', 'SessionEnd releases it');
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("a script in Devin's shell finds its session by the trace its start hook recorded", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer();
  // Two runs' traces, as the probe saw them: one value for a whole run, in its hooks and its shell.
  const T1 = '00-c888091628d69636aad91acbb3c8d7a7-140c6d79316f0c52-01';
  const T2 = '00-500577d5544ca6c1e79bb62f847c3c3e-8561faa593ca993f-01';
  const plain = hookEnv(home, server.base, {CLAUDE_CODE_SESSION_ID: ''});
  const env = trace => ({...plain, DEVIN_PROJECT_DIR: repo, DEVIN_TRACEPARENT: trace});
  const start = (session_id, source = 'startup') => ({
    hook_event_name: 'SessionStart',
    source,
    session_id
  });
  const who = async more =>
    (await runScript('handoff.mjs', ['who'], {cwd: repo, env: more})).stdout.trim();
  try {
    t.equal(sessionOf(env(T1)), '', 'no start recorded');
    await runHook('session-mark.mjs', start(S1), env(T1), DEVIN);
    t.equal(sessionOf(env(T1)), S1);
    t.matchString(await who(env(T1)), new RegExp(`${host}/${S1}\\b`));
    t.equal(sessionOf(env(T2)), '', "another run's trace");
    await runHook('session-mark.mjs', start(S1, 'resume'), env(T2), DEVIN);
    t.equal(sessionOf(env(T2)), S1, 'the run resumed');
    t.equal(sessionOf({...plain, DEVIN_TRACEPARENT: '../../x'}), '', 'no trace');

    await runHook('session-mark.mjs', start('aaaa1111-0000'), env(T1));
    t.equal(sessionOf(env(T1)), S1, "a claude run in Devin's shell names no session of Devin's");
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("a command's words that can name a script are found, each read once", t => {
  const cases = [
    ['node /p/scripts/queue.mjs list', ['/p/scripts/queue.mjs']],
    ['cd lib && node "../a b/x.mjs" who | head -1', ['b/x.mjs']],
    ['A=scripts/a.mjs node b.mjs;node c.mjs', ['scripts/a.mjs', 'b.mjs', 'c.mjs']],
    ['node a.mjs:b.mjsx a.mjs.bak a.mjs-old .mjs x.mjs.mjs', ['a.mjs', 'x.mjs.mjs']],
    ['npm test', []]
  ];
  for (const [command, paths] of cases) t.deepEqual(scriptsIn(command), paths, command);
  // A timing is asserted where it was measured.
  if (process.platform !== 'linux') return;
  const from = performance.now();
  scriptsIn(`echo ${'a'.repeat(1 << 16)}`);
  t.ok(performance.now() - from < 100, 'one long word');
});

test("after a /clear, a script of the plugin's is told its session, and no other command is", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer();
  const TRACE = '00-c888091628d69636aad91acbb3c8d7a7-140c6d79316f0c52-01';
  const env = hookEnv(home, server.base, {CLAUDE_CODE_SESSION_ID: '', DEVIN_PROJECT_DIR: repo});
  const given = async (tool_input, more = {}) => {
    const call = toolCall(S1, 'exec', tool_input);
    const r = await runHook('own-scripts.mjs', call, {...env, ...more}, DEVIN);
    t.equal(r.code, 0);
    return r.stdout && JSON.parse(r.stdout);
  };
  const script = join(PLUGIN, 'scripts', 'handoff.mjs').replace(/\\/g, '/');
  const updated = updatedInput => ({
    hookSpecificOutput: {hookEventName: 'PreToolUse', updatedInput}
  });
  const LONGEST = {timeout: 280_000};
  const named = more => updated({env: {...more, DEVIN_SESSION_ID: S1}});
  try {
    const answer = await given({command: `node "${script}" who`});
    t.deepEqual(answer, updated({...LONGEST, env: {DEVIN_SESSION_ID: S1}}));
    t.deepEqual(await given({command: `cd lib && node ${script} who | head -1`}), named());
    t.deepEqual(await given({command: `node ${script} who`, env: {A: '1'}}), named({A: '1'}));
    const none = {DEVIN_TRACEPARENT: TRACE};
    t.deepEqual(
      await given({command: `node ${script} who`}, none),
      updated(LONGEST),
      'the trace says it'
    );
    t.equal(await given({command: `node ${script} who`, shell_id: 'main'}), '', 'an open shell');
    t.equal(await given({command: 'node scripts/build.mjs && npm test'}), '');
    t.equal(await given({command: `cat ${script}.txt`}), '');
    t.equal(await given({}), '', 'no command');

    const {env: variables} = answer.hookSpecificOutput.updatedInput;
    const who = await runScript('handoff.mjs', ['who'], {cwd: repo, env: {...env, ...variables}});
    t.matchString(who.stdout, new RegExp(`${host}/${S1}\\b`));
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("the agent is told the plugin's folder as one of its skills comes in, and at no other time", async t => {
  const home = scratch();
  const env = hookEnv(home, null);
  const told = async payload => {
    const r = await runHook('skill-folder.mjs', {session_id: S1, ...payload}, env, DEVIN);
    t.deepEqual([r.code, r.stderr], [0, '']);
    return r.stdout && JSON.parse(r.stdout).hookSpecificOutput;
  };
  const typed = prompt => told({hook_event_name: 'UserPromptSubmit', prompt, source: 'user'});
  const loaded = skill =>
    told({hook_event_name: 'PostToolUse', tool_name: 'skill', tool_input: {skill}});
  const folder = PLUGIN.replace(/\\/g, '/');
  try {
    const {hookEventName, additionalContext} = await typed('/program-clerk:pc reflect');
    t.equal(hookEventName, 'UserPromptSubmit', 'Devin reads an answer that names its event alone');
    t.equal(
      additionalContext,
      `[pc] The person typed: /program-clerk:pc reflect\n[pc] Its part for reflect is ${folder}/skills/pc/references/reflect.md: read that, and follow it.\n[pc] Program Clerk's plugin is in ${folder}: write that folder wherever its skills say \${CLAUDE_PLUGIN_ROOT}. Run each of its scripts in a command of its own, with nothing before or after it: Devin asks the person about any other.\n`
    );
    t.doesNotMatchString(
      (await typed('/program-clerk:sweep enrich')).additionalContext,
      /Its part for/,
      "a pass's page is for the agent that runs it"
    );
    const long = (await typed(`/program-clerk:wrap a\nb ${'c'.repeat(5000)}`)).additionalContext;
    t.matchString(
      long,
      /^\[pc\] The person typed: \/program-clerk:wrap a b c{276}\n\[pc\] Program/
    );
    for (const name of ['wrap', 'program-clerk:pickup']) {
      const {hookEventName, additionalContext} = await loaded(name);
      t.equal(hookEventName, 'PostToolUse', name);
      t.matchString(additionalContext, /^\[pc\] Program Clerk's plugin is in /);
    }
    for (const prompt of ['go on', '/other:pc', 'run /program-clerk:pc', '/program-clerk:none'])
      t.equal(await typed(prompt), '', prompt);
    t.equal(await loaded('another'), '');
    t.equal(
      await told({hook_event_name: 'PostToolUse', tool_name: 'skill'}),
      '',
      'a list of skills'
    );
  } finally {
    removeAll(home);
  }
});

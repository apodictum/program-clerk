// Codex runs the agent's commands in a sandbox: no server, and no file written outside the checkout and
// the temp folder. State and cache folders that take no write stand in for it here; the real one is
// tests/containers/codex.sh's STAGE=limits.

import test from 'tape-six';
import {spawn} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import {runIn, runsDir} from '../plugins/program-clerk/scripts/lib/reflect-hold.mjs';
import {
  fakeServer,
  git,
  hookEnv,
  makeRepo,
  removeAll,
  runHook,
  runScript,
  scratch
} from './helpers.mjs';

const CODEX = ['--harness=codex'];
const S1 = '01a26266-946c-72c0-be25-e4cdbb666a05';
// Windows has no mode bits, and runs no planted shell script.
const POSIX = {skip: process.platform === 'win32'};

const stateIn = home => join(home, 'state', 'program-clerk');
const launcherIn = home => join(stateIn(home), 'run.mjs');

const runLauncher = (home, args, {cwd, env}) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [launcherIn(home), ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));
    child.on('error', reject);
    child.on('close', code => resolve({code, stdout, stderr}));
  });

// Where the scripts keep a session's worksheets.
const sheetIn = (home, name) => join(home, 'cache', 'program-clerk', 'sweep', S1) + `/${name}`;

const queueOf = {
  body: {
    items: [
      {
        path: 'projects/repo/queue/one.md',
        frontmatter: {title: 'One thing', type: 'queue-item', section: 'backlog'}
      }
    ],
    total: 1
  }
};

const foldersIn = dir => [
  dir,
  ...readdirSync(dir, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isDirectory())
    .map(entry => join(entry.parentPath, entry.name))
];

/** A Codex session open in a checkout, its start hook run. */
const open = async ({in: folder = '.', routes = {}} = {}) => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const cwd = join(repo, folder);
  mkdirSync(cwd, {recursive: true});
  const server = await fakeServer({'POST /notes/query': queueOf, ...routes});
  const env = hookEnv(home, server.base, {CODEX_SESSION_ID: S1});
  const start = (more = {}) =>
    runHook('session-mark.mjs', {session_id: S1, cwd, source: 'startup', ...more}, env, CODEX);
  await start();
  server.requests.length = 0;
  const locked = async fn => {
    const kept = [stateIn(home), join(home, 'cache')].flatMap(foldersIn);
    for (const dir of kept) chmodSync(dir, 0o500);
    try {
      return await fn();
    } finally {
      for (const dir of kept) chmodSync(dir, 0o700);
    }
  };
  const close = async () => {
    await server.close();
    removeAll(home);
  };
  return {home, repo, cwd, env, server, start, locked, close};
};

test(
  "a script in the sandbox stops at once, and names the launcher's command for it",
  POSIX,
  async t => {
    const s = await open();
    const sheet = sheetIn(s.home, 'sheet.json');
    mkdirSync(dirname(sheet), {recursive: true});
    const log = join(s.home, 'log.md');
    writeFileSync(sheet, JSON.stringify({mode: 'backfill', holder: 'h', items: []}));
    writeFileSync(log, '---\ntitle: A log\n---\nText.\n');
    const run = join(runsDir(s.env), '0123456789ab');
    mkdirSync(run, {recursive: true});
    const about = {session: S1, project: 'repo', started: new Date().toISOString(), readers: []};
    writeFileSync(join(run, 'run.json'), JSON.stringify(about));
    const memory = join(s.env.CLAUDE_CONFIG_DIR, 'projects', '-repo', 'memory', 'a.md');
    mkdirSync(dirname(memory), {recursive: true});
    writeFileSync(memory, 'A fact.\n');
    try {
      await s.locked(async () => {
        for (const [name, ...args] of [
          ['check'],
          ['digest'],
          ['handoff', 'who'],
          ['handoff', 'verify', 'id-1', `--file=${log}`, '--check=lint', '--exit=0'],
          ['lint'],
          ['notes', 'put', 'topics/a.md', '--file', memory, '--title', 'A', '--type', 'permanent'],
          ['queue', 'list', 'repo'],
          ['queue', 'take', 'repo', 'one.md'],
          ['reflect', 'start'],
          ['reflect', 'file', run],
          ['rules', 'show'],
          ['rules', 'memory', '1'],
          ['rules', 'memory-file', memory, '--as', 'stale'],
          ['rules-review', 'start'],
          ['rules-review', 'list', run],
          ['rules-review', 'file', run, 'none'],
          ['wrap', log, '--slug', 'a'],
          ['wrap', 'baseline'],
          ['sweep/compact', 'plan', 'queries'],
          ['sweep/enrich', 'prepare', '--limit=1'],
          ['sweep/enrich', 'show', `--worksheet=${sheet}`],
          ['sweep/retire', 'all'],
          ['sweep/sweep', 'begin'],
          ['sweep/triage', 'prepare', 'tagSuggestion', '--limit=1']
        ]) {
          const r = await runScript(`${name}.mjs`, args, {cwd: s.cwd, env: s.env});
          const said = `${r.stdout}${r.stderr}`;
          const command = `node ${launcherIn(s.home)} ${[name, ...args].join(' ')}`;
          t.notEqual(r.code, 0, `${name} fails`);
          t.ok(said.includes(`\n${command}\n`), `${command}: ${said.slice(0, 300)}`);
          t.ok(said.includes(`prefix_rule ["node","${launcherIn(s.home)}"]`), 'the rule to save');
        }
      });
      t.deepEqual(
        s.server.requests.map(r => r.path),
        [],
        'nothing was sent'
      );
      t.equal(runIn(run).found, undefined, 'and a run that filed nothing is as open as it was');
    } finally {
      await s.close();
    }
  }
);

test(
  'what the launcher does not run is asked for one time, with no rule to save',
  POSIX,
  async t => {
    const s = await open();
    const other = makeRepo(join(s.home, 'other'));
    try {
      await s.locked(async () => {
        for (const [cwd, name, ...args] of [
          [s.cwd, 'handoff', 'who', other],
          [s.cwd, 'handoff', 'attach', 'id-1'],
          [s.cwd, 'handoff', 'verify', 'id-1', '--from', other, '--check=lint', '--exit=0'],
          [s.cwd, 'sweep/enrich', 'prepare', '--limit=1', '--out=/tmp/x.json'],
          [other, 'check']
        ]) {
          const r = await runScript(`${name}.mjs`, args, {cwd, env: s.env});
          t.notEqual(r.code, 0);
          t.matchString(r.stderr, /sandbox.*require_escalated.*no prefix_rule/s, name);
          t.notOk(r.stderr.includes('run.mjs'), 'and the launcher is not named');
        }
      });
      rmSync(launcherIn(s.home));
      await s.locked(async () => {
        const r = await runScript('check.mjs', [], {cwd: s.cwd, env: s.env});
        t.matchString(
          r.stderr,
          /no prefix_rule/,
          'a session whose hooks never ran has no launcher'
        );
        t.matchString(r.stderr, /\/hooks/, 'and is told how to get one');
      });
    } finally {
      await s.close();
    }
  }
);

test('a script outside the sandbox, or in another agent, runs as ever', POSIX, async t => {
  const s = await open();
  try {
    let r = await runScript('queue.mjs', ['list', 'repo'], {cwd: s.cwd, env: s.env});
    t.equal(r.code, 0, r.stderr);
    t.matchString(r.stdout, /One thing/);
    const {CODEX_SESSION_ID: _, ...plain} = s.env;
    r = await s.locked(() =>
      runScript('queue.mjs', ['list', 'repo'], {cwd: s.cwd, env: {...plain, GROK_SESSION_ID: 'g'}})
    );
    t.equal(r.code, 0, 'a state folder that takes no write says nothing elsewhere');
    r = await s.locked(() => runScript('key-scan.mjs', [], {cwd: s.cwd, env: s.env}));
    t.deepEqual([r.code, r.stdout], [0, 'no issue keys in the last 500 commits\n'], r.stderr);
  } finally {
    await s.close();
  }
});

test("a session's start keeps the launcher in a sandboxed agent alone", async t => {
  const s = await open();
  try {
    t.matchString(readFileSync(launcherIn(s.home), 'utf8'), /program-clerk\/scripts\/run\.mjs/);
    rmSync(launcherIn(s.home));
    await runHook('session-mark.mjs', {session_id: 'aaaa1111beef', cwd: s.repo}, s.env);
    t.notOk(existsSync(launcherIn(s.home)), "Claude Code's start writes none");
  } finally {
    await s.close();
  }
});

test("the launcher runs the plugin's scripts in the checkout the session opened in", async t => {
  const s = await open({in: 'deep/er'});
  try {
    for (const cwd of [s.cwd, s.repo]) {
      const r = await runLauncher(s.home, ['queue', 'list', 'repo'], {cwd, env: s.env});
      t.equal(r.code, 0, r.stderr);
      t.matchString(r.stdout, /One thing/);
    }
    // As the skills write it, with the launcher put before the script; only its name counts.
    for (const script of [
      'queue.mjs',
      '/some/where/scripts/queue.mjs',
      'C:\\x\\scripts\\queue.mjs'
    ]) {
      const r = await runLauncher(s.home, [script, 'list', 'repo'], {cwd: s.cwd, env: s.env});
      t.matchString(r.stdout, /One thing/, script);
    }
    const r = await runLauncher(s.home, ['queue', 'lisst'], {cwd: s.cwd, env: s.env});
    t.equal(r.code, 1, "the script's own exit code");
    t.matchString(r.stderr, /unknown command: lisst/);
  } finally {
    await s.close();
  }
});

test('the launcher refuses every other folder, one that git takes for the checkout too', async t => {
  const s = await open();
  const nested = makeRepo(join(s.repo, 'nested'), null);
  const faked = makeRepo(join(s.home, 'faked'), null);
  git(faked, 'config', 'core.worktree', s.repo);
  t.equal(git(faked, 'rev-parse', '--show-toplevel').toLowerCase(), s.repo.toLowerCase());
  try {
    for (const cwd of [nested, faked, s.home]) {
      const r = await runLauncher(s.home, ['check'], {cwd, env: s.env});
      t.equal(r.code, 1, cwd);
      t.matchString(r.stderr, /the checkout the session opened in/);
      t.ok(r.stderr.includes(s.repo), 'which it names');
    }
    for (const id of ['01a26266-9a10-7c55-8d2e-55f0c4b1a7e9', '']) {
      const env = {...s.env, CODEX_SESSION_ID: id};
      const r = await runLauncher(s.home, ['check'], {cwd: s.repo, env});
      t.equal(r.code, 1, 'a session with no checkout on record');
    }
    t.deepEqual(s.server.requests, [], 'nothing ran');
  } finally {
    await s.close();
  }
});

test('the launcher runs a list of scripts, and none that writes where it is told', async t => {
  const s = await open();
  try {
    for (const args of [
      [],
      ['key', 'show'],
      ['forge', 'token', 'show', 'x'],
      ['mcp-headers'],
      ['mcp-bridge', 'http://127.0.0.1:9'],
      ['pair-listener'],
      ['run', 'check'],
      ['hooks/brief'],
      ['lib/check'],
      ['./check'],
      ['toString'],
      [join(s.home, 'scripts', 'key.mjs'), 'show'],
      [join(s.home, 'scripts', 'hooks', 'brief.mjs')],
      ['handoff', 'who', s.home],
      ['handoff', 'remove', s.home],
      ['sweep/enrich', 'prepare', '--out', join(s.home, 'x.json')],
      ['sweep/retire', 'all', `--out=${join(s.home, 'x.json')}`],
      ['sweep/sweep', 'next', `--state=${join(s.home, 'x.json')}`],
      ['sweep/enrich', 'show', `--worksheet=${join(s.home, 'x.json')}`],
      ['sweep/enrich', 'show', '--worksheet', join(s.home, 'x.json')],
      ['sweep/triage', 'show', `--worksheet=${sheetIn(s.home, '../../x.json')}`],
      ['sweep/triage', 'show', '--worksheet'],
      ['sweep/compact', 'execute', 'projects/x/logs', '--plan=plan.json'],
      ['sweep/compact', 'release', '--plan', join(s.home, 'x.json')]
    ]) {
      const r = await runLauncher(s.home, args, {cwd: s.cwd, env: s.env});
      t.deepEqual([r.code, r.stdout], [1, ''], args.join(' '));
      t.matchString(r.stderr, /^\[pc\] run\.mjs /);
    }
    const sub = join(s.repo, 'sub');
    const sheet = sheetIn(s.home, 'w.json');
    mkdirSync(sub);
    mkdirSync(dirname(sheet), {recursive: true});
    writeFileSync(sheet, '{}');
    const named = `--worksheet=${relative(sub, sheet)}`;
    const r = await runLauncher(s.home, ['sweep/triage', 'show', named], {cwd: sub, env: s.env});
    t.deepEqual(
      [r.code, r.stdout],
      [1, ''],
      'a path is read from the checkout, where the script runs'
    );
    t.matchString(r.stderr, /^\[pc\] run\.mjs /);
    t.deepEqual(s.server.requests, [], 'nothing ran');
  } finally {
    await s.close();
  }
});

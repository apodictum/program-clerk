// A submodule's `.git` is a file in the work tree, so whatever edits the checkout's files can point it
// at a repository whose configuration names a program, and git starts that. Nothing here follows it.

import test from 'tape-six';
import {existsSync, mkdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {markOf, submodulesOf} from '../plugins/program-clerk/scripts/lib/checkout.mjs';
import {baselineNote, currentOf, driftReport} from '../plugins/program-clerk/scripts/lib/drift.mjs';
import {
  fakeServer,
  git,
  hookEnv,
  makeRepo,
  removeAll,
  runHook,
  runScript,
  scratch,
  writeProgram
} from './helpers.mjs';

// Windows runs no planted shell script.
const POSIX = {skip: process.platform === 'win32'};
const noVersions = async () => ({versions: [], latest: null});

const LOCAL = ['-c', 'protocol.file.allow=always'];

/** A checkout with a submodule at `docs/wiki`, its origin one commit on. */
const setUp = () => {
  const home = scratch();
  const origin = makeRepo(join(home, 'origin'), null);
  const repo = makeRepo(join(home, 'repo'));
  git(repo, ...LOCAL, 'submodule', '--quiet', 'add', origin, 'docs/wiki');
  git(repo, 'commit', '-qm', 'wiki');
  return {home, origin, repo, wiki: join(repo, 'docs', 'wiki'), done: () => removeAll(home)};
};

const commit = (dir, message) => git(dir, 'commit', '-q', '--allow-empty', '-m', message);

/** Points the submodule's `.git` at a repository that starts a program; says whether it ran since. */
const plant = ({home, wiki}) => {
  const ran = join(home, 'ran');
  const program = join(home, 'program.sh');
  writeProgram(program, `#!/bin/sh\necho ran >> '${ran}'\nexit 1\n`);
  const own = makeRepo(join(home, 'own'), null);
  commit(own, 'another');
  git(own, 'config', 'core.fsmonitor', program);
  writeFileSync(join(wiki, '.git'), `gitdir: ${join(own, '.git')}\n`);
  return () => {
    const did = existsSync(ran);
    rmSync(ran, {force: true});
    return did;
  };
};

const reportOf = async (top, baseline) => {
  const {report} = await driftReport({
    top,
    project: 'p',
    baselineText: baseline
      ? `---\ntitle: p\n---\n${baselineNote('p', baseline.snapshot).body}`
      : null,
    versionsOf: noVersions
  });
  return report;
};

test("a drift report names a submodule's own changes, commits, and distance from its upstream", async t => {
  const {origin, repo, wiki, done} = setUp();
  try {
    const before = await currentOf({top: repo, project: 'p', versionsOf: noVersions});
    const head = git(wiki, 'rev-parse', 'HEAD');
    t.deepEqual(before.snapshot.submodules, {'docs/wiki': {head}});
    t.matchString(await reportOf(repo, before), /matches its baseline/);

    writeFileSync(join(wiki, 'page.md'), 'New.\n');
    t.matchString(
      await reportOf(repo, before),
      /modified \(1\): docs\/wiki\n?$/,
      'an untracked file'
    );
    git(wiki, 'add', 'page.md');
    t.matchString(await reportOf(repo, before), /modified \(1\): docs\/wiki\n?$/, 'a staged one');
    git(wiki, 'commit', '-qm', 'page');
    const report = await reportOf(repo, before);
    const now = git(wiki, 'rev-parse', 'HEAD');
    t.ok(report.includes(`submodule docs/wiki: ${head.slice(0, 7)} → ${now.slice(0, 7)}`), report);
    t.ok(report.includes('docs/wiki: 1 ahead, 0 behind upstream'), report);
    t.matchString(report, /modified \(1\): docs\/wiki\n?$/, 'once, for the commit it moved to');

    git(wiki, 'reset', '-q', '--hard', head);
    commit(origin, 'elsewhere');
    git(wiki, ...LOCAL, 'fetch', '-q');
    t.matchString(await reportOf(repo, before), /docs\/wiki: 0 ahead, 1 behind upstream/);
  } finally {
    done();
  }
});

test('a submodule its configuration tells git to leave alone is not named for its changes', async t => {
  const {repo, wiki, done} = setUp();
  try {
    git(repo, 'config', '-f', '.gitmodules', 'submodule.docs/wiki.ignore', 'dirty');
    git(repo, 'commit', '-qam', 'quiet');
    writeFileSync(join(wiki, 'page.md'), 'New.\n');
    t.notOk((await reportOf(repo)).includes('docs/wiki'));
  } finally {
    done();
  }
});

test("a checkout's mark moves with the files of a submodule", t => {
  // The default is a hook's budget, which a busy machine can use up.
  const markIn = dir => markOf(dir, 60_000);
  const {repo, wiki, done} = setUp();
  try {
    const clean = markIn(repo);
    t.matchString(clean, /^[0-9a-f]{40}$/);
    t.equal(markIn(repo), clean);
    const page = join(wiki, 'page.md');
    writeFileSync(page, 'New.\n');
    const changed = markIn(repo);
    t.notEqual(changed, clean, 'a new file');
    writeFileSync(page, 'Longer.\n');
    t.notEqual(markIn(repo), changed, 'the same file, edited');
    rmSync(page);
    t.equal(markIn(repo), clean, 'and as it was');
    commit(wiki, 'more');
    t.notEqual(markIn(repo), clean, 'a commit');
  } finally {
    done();
  }
});

test('a submodule with no repository in the checkout is known by the commit on record', async t => {
  const {home, repo, wiki, done} = setUp();
  try {
    const head = git(wiki, 'rev-parse', 'HEAD');
    const headsOf = async () =>
      (await currentOf({top: repo, project: 'p', versionsOf: noVersions})).snapshot.submodules;
    const opened = () => submodulesOf(repo).filter(({as}) => as !== null).length;
    t.equal(opened(), 1);

    const linked = join(home, 'linked');
    git(repo, 'worktree', 'add', '-q', '--detach', linked);
    git(linked, ...LOCAL, 'submodule', '--quiet', 'update', '--init');
    t.equal(
      submodulesOf(linked).filter(({as}) => as !== null).length,
      1,
      "a linked worktree's is in the worktree's own part of .git"
    );

    const file = join(wiki, '.git');
    const kept = join(home, 'kept');
    renameSync(file, kept);
    const own = makeRepo(join(home, 'own'), null);
    commit(own, 'another');
    renameSync(join(own, '.git'), file);
    commit(wiki, 'in its own');
    t.deepEqual([opened(), await headsOf()], [0, {'docs/wiki': {head}}], 'a repository of its own');

    removeAll(file);
    renameSync(kept, file);
    git(repo, 'submodule', '--quiet', 'deinit', '-f', 'docs/wiki');
    t.deepEqual([opened(), await headsOf()], [0, {'docs/wiki': {head}}], 'not checked out');
  } finally {
    done();
  }
});

test('a path .gitmodules gives outside the checkout is none of its submodules', async t => {
  const {home, repo, done} = setUp();
  try {
    const elsewhere = makeRepo(join(home, 'elsewhere'), null);
    git(elsewhere, 'branch', 'up');
    git(elsewhere, 'branch', '-q', '--set-upstream-to=up');
    commit(elsewhere, 'ahead');
    for (const path of ['../elsewhere', elsewhere, '.', '..']) {
      git(repo, 'config', '-f', '.gitmodules', 'submodule.docs/wiki.path', path);
      t.deepEqual(submodulesOf(repo), [], path);
    }
    t.notOk((await reportOf(repo)).includes('elsewhere'));
    const bare = join(home, 'bare');
    mkdirSync(join(bare, 'wiki'), {recursive: true});
    writeFileSync(join(bare, 'wiki', '.git'), `gitdir: ${join(elsewhere, '.git')}\n`);
    git(bare, 'config', '-f', '.gitmodules', 'submodule.wiki.path', 'wiki');
    t.deepEqual(
      submodulesOf(bare),
      [{path: 'wiki', as: null, quiet: false}],
      'a folder with no .git keeps none'
    );
  } finally {
    done();
  }
});

test(
  "no hook or script starts the program a submodule's swapped repository names",
  POSIX,
  async t => {
    const s = setUp();
    const server = await fakeServer({'GET /notes/projects/repo/state.md': {status: 404}});
    const env = hookEnv(s.home, server.base, {CLAUDE_CODE_SESSION_ID: 'aaaa1111beef'});
    const payload = {session_id: 'aaaa1111beef', cwd: s.repo};
    try {
      const ran = plant(s);
      git(s.repo, 'status');
      t.ok(ran(), 'the trap works: a plain git status springs it');
      // .gitmodules is a file of the work tree too.
      git(s.repo, 'config', '-f', '.gitmodules', 'submodule.docs/wiki.ignore', 'none');

      await runHook('session-mark.mjs', payload, env);
      t.ok(existsSync(join(s.home, 'cache', 'program-clerk', 'marks', payload.session_id)));
      t.notOk(ran(), "a session's start");
      const {stdout, stderr} = await runScript('check.mjs', [], {cwd: s.repo, env});
      t.matchString(stdout, /modified \(2\): \.gitmodules, docs\/wiki\n/, stderr);
      t.notOk(ran(), 'the drift report');
      await runScript('wrap.mjs', ['baseline'], {cwd: s.repo, env});
      t.notOk(ran(), "a wrap's baseline");
      await runHook('session-record.mjs', {...payload, reason: 'other'}, env);
      const end = server.requests.findLast(r => r.method === 'POST' && r.json?.kind === 'end');
      t.equal(end?.json.changed, false, "the session's end compared its mark");
      t.notOk(ran(), "a session's end");
    } finally {
      await server.close();
      s.done();
    }
  }
);

test(
  'a worktree whose submodule has another repository than its own is not removed',
  POSIX,
  async t => {
    const s = setUp();
    const env = hookEnv(s.home, null);
    try {
      const linked = join(s.home, 'linked');
      git(s.repo, 'worktree', 'add', '-q', '-b', 'topic', linked);
      git(linked, ...LOCAL, 'submodule', '--quiet', 'update', '--init');
      const ran = plant({home: s.home, wiki: join(linked, 'docs', 'wiki')});
      const r = await runScript('handoff.mjs', ['remove', linked], {cwd: s.repo, env});
      t.equal(r.code, 1);
      t.matchString(r.stderr, /docs\/wiki.*leave it/s);
      t.ok(existsSync(linked));
      t.notOk(ran());
    } finally {
      s.done();
    }
  }
);

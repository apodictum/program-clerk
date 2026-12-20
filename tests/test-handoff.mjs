import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {run} from '../plugins/program-clerk/scripts/lib/handoff-cli.mjs';
import {fakeServer, git, hookEnv, host, makeRepo, removeAll, scratch} from './helpers.mjs';

const sha256Of = text => createHash('sha256').update(text).digest('hex');
const SESSION = 'a1b2c3d4e5f6a7b8';

const setup = async (routes = {}) => {
  const home = scratch();
  const server = await fakeServer(routes);
  const env = hookEnv(home, server.base, {CLAUDE_CODE_SESSION_ID: SESSION});
  const lines = [];
  const handoff = argv => run([...argv, '--json'], {env, out: line => lines.push(line)});
  const last = () => JSON.parse(lines.at(-1));
  const done = async () => {
    await server.close();
    removeAll(home);
  };
  return {home, server, env, handoff, last, done};
};

const settings = leases => ({
  'POST /notes/query': {
    body: {items: [{path: '_admin/settings.md', frontmatter: {leases}}]}
  }
});

test("a filed body names the work and its checks, never the owner's apply or cleanup steps", t => {
  const reference = name =>
    readFileSync(
      new URL(`../plugins/program-clerk/skills/handoff/references/${name}`, import.meta.url),
      'utf8'
    );
  const body = reference('send.md')
    .split(/\r?\n(?=- `)/)
    .find(item => item.startsWith('- `body`'));
  t.matchString(
    body.replace(/\s+/g, ' '),
    /Name no command that applies the work or removes your worktree or branch/
  );
  const receive = reference('receive.md');
  t.ok(
    /`git apply`/.test(receive) && /handoff\.mjs" remove <worktree>/.test(receive),
    "the owner's reference says how"
  );
});

test("a reviewed pull request's handoff is done, its merge left to the person", t => {
  const receive = readFileSync(
    new URL('../plugins/program-clerk/skills/handoff/references/receive.md', import.meta.url),
    'utf8'
  );
  const done = receive.split(/\r?\n(?=- `)/).find(item => item.startsWith('- `done`'));
  const said = done.replace(/\s+/g, ' ');
  t.matchString(said, /pull or merge request that you reviewed/);
  t.matchString(said, /merge is left to them/);
});

test('who: the holder, the project, the role, and the lease in the account mode', async t => {
  const s = await setup(settings('repository'));
  try {
    const top = makeRepo(join(s.home, 'demo'));
    await s.handoff(['who', top]);
    t.deepEqual(s.last(), {
      holder: `${host}/${SESSION.slice(0, 8)}`,
      project: 'demo',
      repo: 'github.com/example/demo',
      to: 'repo:github.com/example/demo',
      lease: 'repo:github.com/example/demo',
      mode: 'repository',
      top
    });
  } finally {
    await s.done();
  }
});

test('who: in checkout mode the lease names the checkout, and the role stays the repository', async t => {
  const s = await setup(settings('checkout'));
  try {
    const top = makeRepo(join(s.home, 'demo'));
    await s.handoff(['who', top]);
    const me = s.last();
    t.equal(me.to, 'repo:github.com/example/demo');
    t.equal(me.lease, `repo:github.com/example/demo@${host}:${top}`);
  } finally {
    await s.done();
  }
});

const artifactRoutes = (store, answerSha = body => sha256Of(body)) => ({
  'PUT /handoffs/h1/artifact': ({body, url}) => {
    store.body = body;
    store.query = url.search;
    return {
      body: {status: 'ok', artifact: {ext: 'patch', bytes: body.length, sha256: answerSha(body)}}
    };
  },
  'GET /handoffs/h1/artifact': () => ({
    body: store.body,
    headers: {etag: `"${sha256Of(store.body)}"`, 'content-type': 'text/x-patch'}
  })
});

test('attach: a branch past its base, uploaded, its sha256 the server holds', async t => {
  const store = {};
  const s = await setup(artifactRoutes(store));
  try {
    const top = makeRepo(join(s.home, 'demo'));
    const base = git(top, 'rev-parse', 'HEAD');
    writeFileSync(join(top, 'a.txt'), 'hi\n');
    git(top, 'add', 'a.txt');
    git(top, 'commit', '-q', '-m', 'Added a.');
    await s.handoff(['attach', 'h1', '--from', top, '--base', base]);
    const sent = s.last();
    t.equal(sent.sha256, sha256Of(store.body));
    t.matchString(store.body, /^From [0-9a-f]{40} /, 'a format-patch');
    t.matchString(store.body, new RegExp(`base-commit: ${base}`), 'its base recorded');
    t.matchString(store.query, /ext=patch&actor=/, 'the holder as the actor');
  } finally {
    await s.done();
  }
});

test('attach: a server that holds other bytes, a refusal, and a patch past the cap are errors', async t => {
  const store = {};
  const s = await setup(artifactRoutes(store, () => 'not-the-same'));
  try {
    const file = join(s.home, 'w.patch');
    writeFileSync(file, 'From 0 Mon Sep 17 00:00:00 2001\n');
    await t.rejects(s.handoff(['attach', 'h1', '--file', file]), /the server holds sha256/);
    s.server.routes['PUT /handoffs/h1/artifact'] = {
      status: 400,
      body: {code: 'secretDetected', error: 'looks like a secret', details: {found: [{line: 1}]}}
    };
    await t.rejects(s.handoff(['attach', 'h1', '--file', file]), /secretDetected.*found/);
    writeFileSync(file, Buffer.alloc(10 * 1024 * 1024 + 1, 'a'));
    await t.rejects(s.handoff(['attach', 'h1', '--file', file]), /past the server's/);
  } finally {
    await s.done();
  }
});

test('fetch: the patch written to a file, checked against the server sha256', async t => {
  const store = {body: 'From 0 Mon Sep 17 00:00:00 2001\nSubject: x\n'};
  const s = await setup(artifactRoutes(store));
  try {
    const patches = join(s.home, 'cache', 'program-clerk', 'handoffs');
    mkdirSync(patches, {recursive: true});
    const [old, recent] = [join(patches, 'h0.patch'), join(patches, 'h2.patch')];
    writeFileSync(old, 'x');
    writeFileSync(recent, 'x');
    const weeksAgo = new Date(Date.now() - 8 * 864e5);
    utimesSync(old, weeksAgo, weeksAgo);
    await s.handoff(['fetch', 'h1']);
    const got = s.last();
    t.ok(existsSync(got.path), got.path);
    t.deepEqual([existsSync(old), existsSync(recent)], [false, true], 'a patch past a week goes');
    t.equal(readFileSync(got.path, 'utf8'), store.body);
    t.equal(got.sha256, sha256Of(store.body));
    s.server.routes['GET /handoffs/h1/artifact'] = {body: store.body, headers: {etag: '"0000"'}};
    await t.rejects(s.handoff(['fetch', 'h1', join(s.home, 'x.patch')]), /the server names 0000/);
  } finally {
    await s.done();
  }
});

// The server's own reading: a check that names its patch is compared with the one the handoff carries.
const verifyRoute = store => ({
  'POST /handoffs/verify': ({json}) => {
    const {id, ...check} = json;
    const mismatch = store.body === undefined ? null : check.testedSha256 !== sha256Of(store.body);
    (store.checks ??= []).push({...check, mismatch});
    return {body: {status: 'ok', handoff: {id, verifications: store.checks}}};
  }
});

test('verify: a check names the commit it ran on, and the patch by its own bytes', async t => {
  const store = {};
  const s = await setup({...artifactRoutes(store), ...verifyRoute(store)});
  const by = `${host}/${SESSION.slice(0, 8)}`;
  try {
    const top = makeRepo(join(s.home, 'demo'));
    const base = git(top, 'rev-parse', 'HEAD');
    writeFileSync(join(top, 'a.txt'), 'hi\n');
    git(top, 'add', 'a.txt');
    git(top, 'commit', '-q', '-m', 'Added a.');
    const from = ['--from', top, '--base', base];
    const passed = ['--check', 'npm test', '--exit', '0'];
    await s.handoff(['attach', 'h1', ...from]);
    await s.handoff(['verify', 'h1', ...from, ...passed]);
    const sha = git(top, 'rev-parse', 'HEAD');
    const testedSha256 = sha256Of(store.body);
    t.deepEqual(store.checks, [
      {check: 'npm test', sha, exit: 0, by, testedSha256, mismatch: false}
    ]);
    t.equal(s.last().mismatch, false, 'the patch of the commits is the one attached');

    await s.handoff(['fetch', 'h1']);
    const {path} = s.last();
    await s.handoff([
      'verify',
      'h1',
      '--from',
      top,
      '--file',
      path,
      '--check',
      'lint',
      '--exit',
      '2'
    ]);
    t.deepEqual([s.last().mismatch, store.checks.at(-1).exit], [false, 2], 'and so is its file');
    const copy = join(s.home, 'typed-again.patch');
    writeFileSync(copy, store.body.replace('hi', 'hi '));
    await s.handoff(['verify', 'h1', '--from', top, '--file', copy, ...passed]);
    t.equal(s.last().mismatch, true, 'a copy typed out again is not');
    t.matchString(s.last().next, /not the patch that the handoff carries/);

    writeFileSync(join(top, 'b.txt'), 'more\n');
    git(top, 'add', 'b.txt');
    git(top, 'commit', '-q', '-m', 'Added b.');
    await s.handoff(['verify', 'h1', ...from, ...passed]);
    t.equal(s.last().mismatch, true, 'nor is one with a commit made since');
  } finally {
    await s.done();
  }
});

test('verify: nothing is sent without a check, a status, and a session, and a refusal is said', async t => {
  const store = {body: 'From 0 Mon Sep 17 00:00:00 2001\n'};
  const s = await setup(verifyRoute(store));
  try {
    const top = makeRepo(join(s.home, 'demo'));
    const file = join(s.home, 'w.patch');
    writeFileSync(file, store.body);
    const of = ['verify', 'h1', '--from', top, '--file', file];
    for (const more of [[], ['--check', 'x'], ['--exit', '0'], ['--check', 'x', '--exit', 'ok']])
      await t.rejects(s.handoff([...of, ...more]), /usage/, more.join(' ') || 'neither');
    const whole = [...of, '--check', 'x', '--exit', '0'];
    const {CLAUDE_CODE_SESSION_ID: _, ...noSession} = s.env;
    await t.rejects(run(whole, {env: noSession}), /no id to sign/);
    t.equal(store.checks, undefined, 'and none was sent');
    s.server.routes['POST /handoffs/verify'] = {
      status: 409,
      body: {code: 'handoffResolved', error: 'h1 is done'}
    };
    await t.rejects(s.handoff(whole), /not recorded.*h1 is done/);
  } finally {
    await s.done();
  }
});

// A repository with a submodule, and a linked worktree of it whose submodule is checked out.
const withWorktree = () => {
  const home = scratch();
  const who = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
  const g = (dir, ...args) => git(dir, '-c', 'protocol.file.allow=always', ...who, ...args);
  const commit = (dir, name, text) => {
    writeFileSync(join(dir, name), text);
    g(dir, 'add', '.');
    g(dir, 'commit', '-q', '-m', name);
  };
  const lib = makeRepo(join(home, 'lib'), null);
  commit(lib, 'a.txt', 'a');
  const repo = makeRepo(join(home, 'repo'), null);
  g(repo, 'submodule', '--quiet', 'add', lib, 'parts/look');
  g(repo, 'commit', '-q', '-m', 'sub');
  const path = join(home, 'work');
  g(repo, 'worktree', 'add', '-q', path, '-b', 'topic');
  g(path, 'submodule', '--quiet', 'update', '--init');
  commit(path, 'work.txt', 'the work');
  const said = [];
  return {
    home,
    repo,
    path,
    look: join(path, 'parts', 'look'),
    said,
    g,
    commit,
    remove: (at = path) =>
      run(['remove', at], {env: {XDG_STATE_HOME: home}, out: line => said.push(line)}),
    trees: () => git(repo, 'worktree', 'list').split(/\r?\n/).length,
    branches: () => git(repo, 'branch', '--format=%(refname:short)').split(/\r?\n/)
  };
};

const moduleOf = w => join(w.repo, '.git', 'worktrees', 'work', 'modules', 'parts', 'look');

test("remove: a worktree with a submodule goes with its branch, and the owner's checkout is as it was", async t => {
  const w = withWorktree();
  const settings = () => git(w.repo, 'config', '--get-regexp', '^submodule');
  const before = [settings(), git(w.repo, 'submodule', 'status')];
  const tip = git(w.path, 'rev-parse', 'HEAD');
  try {
    t.ok(before[0].includes('submodule.parts/look.url'));
    await w.remove();
    t.notOk(existsSync(w.path));
    t.deepEqual([w.trees(), w.branches().includes('topic')], [1, false]);
    t.deepEqual([settings(), git(w.repo, 'submodule', 'status')], before);
    t.ok(existsSync(join(w.repo, 'parts', 'look', 'a.txt')));
    t.ok(w.said.join('\n').includes(tip.slice(0, 7)), "the branch's last commit, to find it by");
  } finally {
    removeAll(w.home);
  }
});

test('remove: nothing goes while something in the worktree is kept nowhere else', async t => {
  const w = withWorktree();
  const stays = async (expected, message) => {
    const e = await t.rejects(w.remove());
    t.matchString(e.message, expected, message);
    t.ok(existsSync(join(w.look, 'a.txt')) && w.branches().includes('topic'), `${message}: kept`);
  };
  try {
    writeFileSync(join(w.path, 'new.txt'), 'x');
    await stays(/changes.*new\.txt/s, 'an untracked file');
    rmSync(join(w.path, 'new.txt'));
    writeFileSync(join(w.look, 'a.txt'), 'changed');
    await stays(/changes.*parts\/look/s, 'a change in the submodule');
    w.g(w.look, 'stash', '-q');
    await stays(/parts\/look.*WIP/s, 'a stash in the submodule');
    w.g(w.look, 'stash', 'drop', '-q');

    w.commit(w.look, 'b.txt', 'only here');
    w.g(w.path, 'add', 'parts/look');
    w.g(w.path, 'commit', '-q', '-m', 'bump');
    t.equal(git(w.path, 'status', '--porcelain'), '', 'git sees nothing to lose');
    await stays(/parts\/look.*b\.txt/s, 'a commit the submodule has nowhere else');
    w.g(w.look, 'push', '-q', 'origin', 'HEAD:refs/heads/kept');

    w.g(w.repo, 'worktree', 'lock', w.path);
    await stays(/locked/, 'a locked worktree');
    w.g(w.repo, 'worktree', 'unlock', w.path);
    await w.remove();
    t.notOk(existsSync(w.path), 'once the commit is pushed and nothing holds it');
  } finally {
    removeAll(w.home);
  }
});

test('remove: a branch that drops the submodule still keeps its commits from going unseen', async t => {
  const w = withWorktree();
  try {
    w.commit(w.look, 'b.txt', 'only here');
    w.g(w.path, 'submodule', 'deinit', '-q', '-f', 'parts/look');
    w.g(w.repo, 'submodule', 'init', '-q');
    w.g(w.path, 'rm', '-q', 'parts/look');
    w.g(w.path, 'commit', '-q', '-m', 'dropped');
    t.notOk(existsSync(w.look));
    const e = await t.rejects(w.remove());
    t.matchString(e.message, /parts\/look.*b\.txt/s);
    w.g(
      w.repo,
      '--git-dir',
      moduleOf(w),
      '--work-tree',
      moduleOf(w),
      'push',
      '-q',
      'origin',
      'HEAD:refs/heads/kept'
    );
    await w.remove();
    t.deepEqual([existsSync(w.path), w.trees()], [false, 1]);
    t.ok(existsSync(join(w.repo, 'parts', 'look', 'a.txt')));
  } finally {
    removeAll(w.home);
  }
});

test('remove: a plain worktree, a detached one, and never a checkout that is no linked worktree', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'), null);
  const env = {XDG_STATE_HOME: home};
  const out = () => {};
  try {
    const path = join(home, 'plain');
    git(repo, 'worktree', 'add', '-q', path, '-b', 'topic');
    await run(['remove', path], {env, out});
    t.notOk(existsSync(path) || git(repo, 'branch').includes('topic'));
    git(repo, 'worktree', 'add', '-q', '--detach', path);
    await run(['remove', path], {env, out});
    t.notOk(existsSync(path));

    for (const at of [repo, join(repo, '.git'), home, join(home, 'none')]) {
      const e = await t.rejects(run(['remove', at], {env, out}));
      t.matchString(e.message, /no linked worktree/, at);
    }
    t.ok(existsSync(join(repo, '.git', 'HEAD')));
    git(repo, 'worktree', 'add', '-q', path, '-b', 'topic');
    mkdirSync(join(path, 'deep'));
    const e = await t.rejects(run(['remove', join(path, 'deep')], {env, out}));
    t.matchString(e.message, /no linked worktree/, 'a folder inside one');
    await t.rejects(run(['remove'], {env, out}), TypeError);
  } finally {
    removeAll(home);
  }
});

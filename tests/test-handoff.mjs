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
  const handoff = (argv, cwd = home) =>
    run([...argv, '--json'], {env, cwd, out: line => lines.push(line)});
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

// A handoff's patch, by its id: `store` holds the last one sent, and in `patches` each one's.
const artifactRoutes = (store, answerSha = sha256Of) => ({
  'PUT /handoffs/*': ({body, bytes, url}) => {
    Object.assign(store, {body, bytes, query: url.search});
    (store.patches ??= {})[url.pathname.split('/')[2]] = body;
    return {
      body: {status: 'ok', artifact: {ext: 'patch', bytes: bytes.length, sha256: answerSha(bytes)}}
    };
  },
  'GET /handoffs/*': () => {
    const held = store.bytes ?? Buffer.from(store.body);
    return {
      body: held,
      headers: {etag: `"${sha256Of(held)}"`, 'content-type': 'text/x-patch; charset=utf-8'}
    };
  }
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

test('a patch goes and comes back byte for byte, whatever its encoding', async t => {
  const store = {};
  const s = await setup(artifactRoutes(store));
  const caf = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
  try {
    const top = makeRepo(join(s.home, 'demo'));
    const base = git(top, 'rev-parse', 'HEAD');
    writeFileSync(join(top, 'latin1.txt'), caf);
    git(top, 'add', '.');
    git(top, 'commit', '-q', '-m', 'Added a file in Latin-1.');
    await s.handoff(['attach', 'h1', '--from', top, '--base', base]);
    t.ok(store.bytes.includes(caf), 'the commits');
    const {sha256} = s.last();
    s.server.routes['POST /handoffs/verify'] = {body: {handoff: {verifications: []}}};
    const check = ['--check', 'lint', '--exit', '0'];
    await s.handoff(['verify', 'h1', '--from', top, '--base', base, ...check]);
    t.equal(s.last().sha256, sha256, 'and the check names the same patch');

    const file = join(s.home, 'bom.patch');
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), caf]);
    writeFileSync(file, bom);
    await s.handoff(['attach', 'h1', '--file', file]);
    t.ok(store.bytes.equals(bom), 'a file');
    await s.handoff(['fetch', 'h1']);
    t.ok(readFileSync(s.last().path).equals(bom), 'and fetched');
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

// The create answers a key it has met with the handoff it made first, and another with one of its own id.
const handoffRoutes = store => ({
  ...artifactRoutes(store),
  'POST /handoffs': ({json}) => {
    const filed = (store.filed ??= new Map());
    const known = filed.get(json.idempotencyKey);
    const handoff = known ?? {id: `h${filed.size + 1}`, status: 'open', result: null, ...json};
    filed.set(json.idempotencyKey, handoff);
    return {body: {status: known ? 'existing' : 'created', handoff}};
  }
});

// A linked worktree with a commit that adds, changes, renames, and removes a file.
const withWork = home => {
  const target = makeRepo(join(home, 'demo'));
  for (const name of ['b', 'c', 'd'])
    writeFileSync(join(target, `${name}.txt`), `${name}\n`.repeat(9));
  git(target, 'add', '.');
  git(target, 'commit', '-q', '-m', 'Began.');
  const base = git(target, 'rev-parse', 'HEAD');
  const work = join(home, 'work');
  git(target, 'worktree', 'add', '-q', work, '-b', 'topic');
  writeFileSync(join(work, 'a b.txt'), 'hi\n');
  writeFileSync(join(work, 'b.txt'), 'changed\n');
  git(work, 'mv', 'c.txt', 'e.txt');
  git(work, 'rm', '-q', 'd.txt');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'Worked.');
  const body = join(home, 'body.md');
  const write = () => writeFileSync(body, 'Apply this.\n');
  write();
  return {target, base, work, body, write};
};

test('send: a handoff filed with its patch, whose fields come from the checkouts', async t => {
  const store = {};
  const s = await setup(handoffRoutes(store));
  try {
    const {target, base, work, body, write} = withWork(s.home);
    const argv = ['send', target, '--from', work, '--base', base, '--body-file', body];
    await s.handoff(argv);
    const [[key, sent]] = store.filed;
    t.deepEqual(
      [sent.project, sent.to, sent.kind, sent.body],
      ['demo', 'repo:github.com/example/demo', 'apply-patch', 'Apply this.\n']
    );
    t.deepEqual(sent.from, {host, session: SESSION.slice(0, 8)}, 'sent from no checkout');
    t.deepEqual(sent.touches.map(({kind, key, operation}) => [kind, key, operation]).toSorted(), [
      ['file', 'a b.txt', 'add'],
      ['file', 'b.txt', 'modify'],
      ['file', 'd.txt', 'remove'],
      ['file', 'e.txt', 'rename']
    ]);
    t.matchString(store.body, /^From [0-9a-f]{40} /);
    const {status, id, sha256} = s.last();
    t.deepEqual([status, id, sha256], ['created', 'h1', sha256Of(store.body)]);

    t.notOk(existsSync(body), 'a body in the temp folder goes once it is sent');
    write();
    await s.handoff(argv);
    t.equal(s.last().status, 'open', 'the same command files no second one');
    t.notOk('next' in s.last());
    t.deepEqual([...store.filed.keys()], [key]);
    write();
    await s.handoff([...argv, '--to', 'role:qa', '--kind', 'run-check'], work);
    const other = [...store.filed.values()].at(-1);
    t.equal(other.from.repo, 'github.com/example/demo', "the sender's own checkout");
    t.deepEqual([other.project, other.to, other.kind], ['demo', 'role:qa', 'run-check']);
    t.deepEqual([store.filed.size, s.last().id], [2, 'h2'], "another role's is its own");
    t.deepEqual(Object.keys(store.patches), ['h1', 'h2'], 'with a patch of its own');
  } finally {
    await s.done();
  }
});

test('send: a handoff its owner has answered says so, and what is left to do', async t => {
  const store = {};
  const s = await setup(handoffRoutes(store));
  const uploads = () => s.server.requests.filter(({method}) => method === 'PUT').length;
  try {
    const {target, base, work, body, write} = withWork(s.home);
    const argv = ['send', target, '--from', work, '--base', base, '--body-file', body];
    await s.handoff(argv);
    const [[key, sent]] = store.filed;

    s.server.routes['PUT /handoffs/h1/artifact'] = {status: 409, body: {code: 'handoffResolved'}};
    for (const [status, result, next] of [
      ['done', {summary: 'applied'}, /nothing left to send/],
      ['rejected', {reason: 'not wanted'}, /refused this work/]
    ]) {
      store.filed.set(key, {...sent, status, result});
      write();
      await s.handoff(argv);
      t.match(s.last(), {status, id: 'h1', result});
      t.matchString(s.last().next, next);
      t.equal(uploads(), 1, `nothing is uploaded to one that is ${status}`);
      t.notOk(existsSync(body), 'the body is spent');
    }
    write();
    const lines = [];
    await run(argv, {env: s.env, out: line => lines.push(line)});
    t.ok(lines.includes('result: {"reason":"not wanted"}'), 'the outcome shows as text too');

    delete s.server.routes['PUT /handoffs/h1/artifact'];
    store.filed.set(key, {...sent, status: 'returned'});
    write();
    await s.handoff(argv);
    t.match(s.last(), {status: 'returned', id: 'h1', sha256: sha256Of(store.body)});
    t.matchString(s.last().next, /handoff_get.*rework/);
  } finally {
    await s.done();
  }
});

test('send: nothing is filed without a patch or a body, and a refused patch names its handoff', async t => {
  const store = {};
  const s = await setup(handoffRoutes(store));
  try {
    const {target, base, work, body} = withWork(s.home);
    const argv = ['send', target, '--from', work, '--body-file', body];
    await t.rejects(s.handoff([...argv, '--base', 'topic']), /the patch is empty/);
    await t.rejects(s.handoff(['send', target, '--from', work, '--base', base]), /usage/);
    const {CLAUDE_CODE_SESSION_ID: _, ...noSession} = s.env;
    await t.rejects(run([...argv, '--base', base], {env: noSession}), /no id to sign/);
    t.equal(store.filed, undefined);

    s.server.routes['PUT /handoffs/h1/artifact'] = {
      status: 400,
      body: {code: 'secretDetected', error: 'looks like a secret', details: {found: [{line: 1}]}}
    };
    await t.rejects(
      s.handoff([...argv, '--base', base]),
      /h1 is filed without its patch.*secretDetected.*found/s
    );
    t.ok(existsSync(body), 'the body stays for the next try');
    const refused = await t.rejects(s.handoff([...argv, '--base', base]));
    t.matchString(
      refused.message,
      /changed patch.*`handoff\.mjs attach h1` with the same --from and --base/s,
      'and a changed patch has a command of its own, since `send` files another handoff for it'
    );
    delete s.server.routes['PUT /handoffs/h1/artifact'];
    writeFileSync(join(work, 'a b.txt'), 'hello\n');
    git(work, 'commit', '-q', '-a', '--amend', '--no-edit');
    await s.handoff([...argv, '--base', base]);
    t.deepEqual([s.last().id, Object.keys(store.patches)], ['h2', ['h2']], 'as it does here');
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

test('remove: a repository that the worktree holds and no .gitmodules lists keeps it', async t => {
  const w = withWorktree();
  const stays = async (expected, held) => {
    const e = await t.rejects(w.remove());
    t.matchString(e?.message ?? '', expected);
    t.ok(existsSync(held), held);
  };
  try {
    const inner = makeRepo(join(w.path, 'inner'), null);
    w.commit(inner, 'only.txt', 'only here');
    w.g(w.path, 'add', 'inner');
    w.g(w.path, 'commit', '-q', '-m', 'embedded');
    t.equal(git(w.path, 'status', '--porcelain'), '', 'git sees nothing to lose');
    await stays(/inner.*not the worktree's own/, join(inner, 'only.txt'));
    w.g(w.path, 'rm', '-q', '--cached', 'inner');
    w.g(w.path, 'commit', '-q', '-m', 'dropped');
    removeAll(inner);

    // A submodule of the submodule, with a change of its own.
    const deep = makeRepo(join(w.home, 'deep'), null);
    w.commit(deep, 'd.txt', 'd');
    w.g(w.look, 'submodule', '--quiet', 'add', deep, 'deep');
    w.g(w.look, 'commit', '-q', '-m', 'nested');
    w.g(w.look, 'push', '-q', 'origin', 'HEAD:refs/heads/nested');
    w.g(w.path, 'add', 'parts/look');
    w.g(w.path, 'commit', '-q', '-m', 'bump');
    const file = join(w.look, 'deep', 'd.txt');
    writeFileSync(file, 'changed');
    await stays(/changes.*parts\/look\/deep.*d\.txt/s, file);
    w.g(join(w.look, 'deep'), 'checkout', '-q', '--', 'd.txt');
    await w.remove();
    t.notOk(existsSync(w.path));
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

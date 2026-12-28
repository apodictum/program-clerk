import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {fakeServer, hookEnv, makeRepo, removeAll, runScript, scratch} from './helpers.mjs';

const SESSION = 'aaaa1111-0000-4000-8000-000000000000';

// An account with notes in `shop`, an address alone for `blog`, and none for the checkout's `fresh`.
const world = async () => {
  const home = scratch();
  const here = makeRepo(join(home, 'fresh'));
  const none = {status: 404, body: {code: 'notFound'}};
  const server = await fakeServer({
    'GET /notes/projects/': {body: {files: ['shop/', 'README.md']}},
    'GET /projects/addresses': {body: {items: [{identity: 'github.com/o/blog', name: 'blog'}]}},
    'POST /notes/query': {body: {items: [], total: 0}},
    'POST /resolve': {body: {items: [{filePath: null}]}},
    'GET /sections': {body: {items: [], total: 0}},
    'GET /notes/projects/shop/learnings.md': {body: '## A trap\n'},
    'GET /notes/*': none,
    'GET /data/*': none,
    'PUT /notes/*': {body: {}},
    'PUT /data/*': {body: {}},
    'POST /data/*': {body: {}}
  });
  const env = {...hookEnv(home, server.base), CLAUDE_CODE_SESSION_ID: SESSION};
  const writes = () =>
    server.requests
      .filter(q => q.method === 'PUT' || (q.method === 'POST' && q.path.startsWith('/data/')))
      .map(q => q.path);
  return {
    home,
    server,
    writes,
    run: (name, ...args) => runScript(name, args, {cwd: here, env}),
    done: async () => {
      await server.close();
      removeAll(home);
    }
  };
};

test('a command stops on a name the account lacks, and shows the close ones', async t => {
  const w = await world();
  const itemFile = join(w.home, 'item.md');
  writeFileSync(itemFile, 'Text.\n');
  const stackFile = join(w.home, 'stack.txt');
  writeFileSync(stackFile, 'title: S\nsummary: Two words.\n---\nBody.\n');
  for (const [script, ...args] of [
    ['queue.mjs', 'list', 'shpo'],
    ['queue.mjs', 'trackers', 'shpo'],
    ['queue.mjs', 'file', 'shpo', '--title', 'T', '--body-file', itemFile],
    ['sweep/retire.mjs', 'plan', 'shpo'],
    ['sweep/retire.mjs', 'archive-stack', 'shpo', '--file', stackFile]
  ]) {
    const r = await w.run(script, ...args);
    t.equal(r.code, 1, args.join(' '));
    t.matchString(r.stderr, /no project named "shpo".*Close names: shop/);
  }
  const filed = await w.run('queue.mjs', 'file', 'shpo', '--title', 'T', '--body', 'x');
  t.matchString(filed.stderr, /`--new`/, 'and says how to start one');
  t.deepEqual(w.writes(), [], 'nothing is written');
  await w.done();
});

test("a project with notes, one with an address alone, and the checkout's own pass", async t => {
  const w = await world();
  for (const name of ['shop', 'blog', 'fresh']) {
    const r = await w.run('queue.mjs', 'list', name);
    t.deepEqual([r.code, r.stdout.trim()], [0, '0 items'], name);
  }
  t.equal(w.server.projects.size, 0, 'a read records no address');
  const r = await w.run('queue.mjs', 'file', 'fresh', '--title', 'First', '--body', 'x');
  t.equal(r.code, 0, r.stderr);
  t.deepEqual([...w.server.projects.values()], ['fresh'], "the checkout's first write does");
  await w.done();
});

test('--new starts a project by its name', async t => {
  const w = await world();
  const r = await w.run('queue.mjs', 'file', 'idea', '--new', '--title', 'First', '--body', 'x');
  t.equal(r.code, 0, r.stderr);
  t.ok(w.writes().some(path => path.startsWith('/notes/projects/idea/queue/')));
  const bad = await w.run('queue.mjs', 'file', 'No Such', '--new', '--title', 'T', '--body', 'x');
  t.equal(bad.code, 1, 'never one that is no name');
  await w.done();
});

test("/wrap stops on a mistyped project, in --project or a mark's note", async t => {
  const w = await world();
  const file = join(w.home, 'log', 'log.txt');
  const write = (...marks) => {
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, ['title: T', 'summary: S.', ...marks, '---', 'Body.', ''].join('\n'));
  };
  write();
  const named = await w.run('wrap.mjs', file, '--project', 'shpo');
  t.equal(named.code, 1);
  t.matchString(named.stderr, /no project named "shpo".*`--new`.*Close names: shop/);
  write('used: projects/shpo/learnings.md ## A trap');
  const marked = await w.run('wrap.mjs', file, '--project', 'shop');
  t.equal(marked.code, 1);
  t.matchString(marked.stderr, /no project named "shpo"/);
  t.deepEqual(w.writes(), [], 'nothing is written');
  write('used: projects/shop/learnings.md ## A trap');
  const right = await w.run('wrap.mjs', file, '--project', 'shop');
  t.equal(right.code, 0, right.stderr);
  write();
  const fresh = await w.run('wrap.mjs', file, '--project', 'idea', '--new');
  t.equal(fresh.code, 0, fresh.stderr);
  await w.done();
});

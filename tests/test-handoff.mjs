// The `handoff` skill's script: who a session is to a checkout, and a patch moved to and from the
// server, its sha256 checked both ways.

import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync} from 'node:fs';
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
    body: {items: [{path: 'program-clerk/settings.md', frontmatter: {leases}}]}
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
  t.ok(/`git apply`/.test(receive) && /branch -D/.test(receive), "the owner's reference says how");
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

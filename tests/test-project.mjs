// A checkout's project found by its repository: teammates whose clones have folders of different
// names share one, a moved repository keeps its own, and an address is recorded before a first write.

import test from 'tape-six';
import {chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {delimiter, join} from 'node:path';
import {
  DEAD,
  fakeServer,
  hookEnv,
  makeRepo,
  removeAll,
  runHook,
  runScript,
  scratch
} from './helpers.mjs';
import {digestRun} from '../plugins/program-clerk/scripts/lib/digest-run.mjs';
import {call} from '../plugins/program-clerk/scripts/lib/http.mjs';
import {
  findProject,
  isUndecided,
  keptProject,
  loadFor,
  questionOf,
  recordProject
} from '../plugins/program-clerk/scripts/lib/project.mjs';

const SHOP = {identity: 'github.com/acme/shop', from: 'origin'};

const using = async fn => {
  const home = scratch();
  const server = await fakeServer({
    'GET /projects/shop/rules': {body: {text: "[pc] the shop's rules"}},
    'GET /projects/store/rules': {body: {text: "[pc] the store's rules"}},
    'POST /data/*': {body: {}},
    'PUT /data/*': {body: {}},
    'PUT /vault/*': {body: {}}
  });
  const env = hookEnv(home, server.base);
  const conn = {base: server.base, key: 'test-key'};
  const ask = (path, opts) => call(conn, path, {...opts, env});
  try {
    await fn({home, server, env, conn, ask});
  } finally {
    await server.close();
    removeAll(home);
  }
};

const asked = (server, path) => server.requests.filter(r => r.path === path).length;

test('a project is asked for, kept, and recorded once', async t =>
  using(async ({server, env, conn, ask}) => {
    t.equal(keptProject(conn, SHOP, env), null);
    const found = await findProject(conn, SHOP, ask, env);
    const shop = {...SHOP, name: 'shop', known: false, taken: null};
    t.deepEqual(found, shop);
    t.deepEqual(keptProject(conn, SHOP, env), shop);
    t.equal(asked(server, '/projects/record'), 0, 'a look records nothing');
    t.deepEqual(await recordProject(conn, found, ask, env), {...shop, known: true});
    const again = await findProject(conn, SHOP, ask, env);
    t.equal(again.known, true);
    await recordProject(conn, again, ask, env);
    t.equal(asked(server, '/projects/record'), 1, 'and a recorded address not again');

    const plain = {identity: 'My_App', from: 'folder'};
    const before = server.requests.length;
    t.equal((await findProject(conn, plain, ask, env)).name, 'my-app');
    t.equal(server.requests.length, before, 'a plain text is its own name');
    t.equal(await findProject(conn, {identity: 'メモ', from: 'folder'}, ask, env), null);
  }));

test('out of reach, the kept project answers, and never the folder', async t =>
  using(async ({env, conn, ask}) => {
    const dead = {...conn, base: DEAD};
    const askDead = (path, opts) => call(dead, path, {...opts, env});
    t.equal(await findProject(dead, SHOP, askDead, env), null, 'nothing kept');
    await findProject(conn, SHOP, ask, env);
    t.equal((await findProject(conn, SHOP, askDead, env)).name, 'shop');
    const failed = {identity: SHOP.identity, name: 'shop', known: false, taken: null};
    t.equal(await recordProject(conn, failed, askDead, env), null, 'a record that failed says so');
  }));

test('what begins under the kept name is read again when the server answers another', async t => {
  const names = [];
  const load = async name => {
    names.push(name);
    return name.toUpperCase();
  };
  const other = Promise.resolve({name: 'store'});
  t.equal((await loadFor({name: 'shop'}, Promise.resolve({name: 'shop'}), load)).loaded, 'SHOP');
  t.deepEqual(names.splice(0), ['shop'], 'once, when they agree');
  t.equal((await loadFor({name: 'shop'}, other, load)).loaded, 'STORE');
  t.deepEqual(names.splice(0), ['shop', 'store']);
  t.equal((await loadFor(null, Promise.resolve(null), load)).loaded, '', 'no project');
});

test('two clones of one repository are one project, and a change reaches the next start', async t =>
  using(async ({home, server, env}) => {
    const ann = makeRepo(join(home, 'shop'), 'git@github.com:acme/shop.git');
    const ben = makeRepo(join(home, 'shop-work'), 'https://github.com/Acme/Shop');
    const rules = async cwd => (await runHook('rules.mjs', {cwd}, env)).stdout;
    t.equal(await rules(ann), "[pc] the shop's rules\n");
    t.equal(await rules(ben), "[pc] the shop's rules\n");
    server.projects.set('github.com/acme/shop', 'store');
    t.equal(await rules(ben), "[pc] the store's rules\n", 'an admin moved the address');
  }));

const LOG = 'title: Built it\nsummary: Built.\n---\nDid it.\n';
const wrapIn = (cwd, home, env, args = []) => {
  const file = join(home, 'log.txt');
  writeFileSync(file, LOG);
  return runScript('wrap.mjs', [file, ...args], {
    cwd,
    env: {...env, CLAUDE_CODE_SESSION_ID: '0123abcd-0000'}
  });
};

test('a first /wrap records the address, and stops while another repository holds the name', async t =>
  using(async ({home, server, env}) => {
    const fresh = makeRepo(join(home, 'x'), 'git@github.com:acme/app.git');
    let r = await wrapIn(fresh, home, env);
    t.equal(r.code, 0, r.stderr);
    t.matchString(r.stdout, /^log: projects\/app\/data\/sessions\/logs\//);
    t.equal(server.projects.get('github.com/acme/app'), 'app');
    await wrapIn(fresh, home, env);
    t.equal(asked(server, '/projects/record'), 1);

    server.projects.set('github.com/oldco/shop', 'shop');
    const moved = makeRepo(join(home, 'y'), 'git@github.com:newco/shop.git');
    const before = server.requests.length;
    r = await wrapIn(moved, home, env);
    t.notEqual(r.code, 0);
    t.matchString(r.stderr, /nothing written: github\.com\/oldco\/shop is the project shop/);
    t.deepEqual(
      server.requests.slice(before).map(q => q.path),
      ['/projects/find'],
      'nothing written, nothing recorded'
    );
    server.projects.set('github.com/newco/shop', 'shop');
    r = await wrapIn(moved, home, env);
    t.matchString(r.stdout, /^log: projects\/shop\//, 'the person said the same project');
  }));

test("a session's end records a new project, and one that could not waits for the next start", async t =>
  using(async ({home, server, env}) => {
    const repo = makeRepo(join(home, 'shop'), 'git@github.com:acme/shop.git');
    const end = session_id => ({session_id, cwd: repo, reason: 'other'});
    const lines = () =>
      server.requests
        .filter(r => r.method === 'POST' && r.path.startsWith('/data/'))
        .map(r => r.path.split('/')[3]);
    // An end sends its line within its budget, or, when a slow runner's git took the budget, keeps
    // it on the machine for the next start: read it where it went.
    const pending = join(home, 'state', 'program-clerk', 'pending-end');
    const kept = () =>
      existsSync(pending)
        ? readdirSync(pending).map(name => JSON.parse(readFileSync(join(pending, name), 'utf8')))
        : [];
    await runHook('session-record.mjs', end('deadbeef-0001'), env);
    t.ok(
      server.projects.get('github.com/acme/shop') === 'shop' ||
        kept().some(k => k.project === 'shop' && k.known === false),
      'the end recorded it, or its line waits for the next start to'
    );
    t.deepEqual(
      [...lines(), ...kept().map(k => k.project)],
      ['shop'],
      "the line under the project's name"
    );

    const other = makeRepo(join(home, 'app'), 'git@github.com:acme/app.git');
    const record = server.routes['POST /projects/record'];
    server.routes['POST /projects/record'] = {status: 500, body: {}};
    const sentBefore = lines().length;
    await runHook('session-record.mjs', {...end('deadbeef-0002'), cwd: other}, env);
    t.equal(lines().length, sentBefore, 'no line under a name that is not recorded');
    t.match(
      kept().find(k => k.project === 'app'),
      {project: 'app', identity: 'github.com/acme/app', known: false}
    );

    server.routes['POST /projects/record'] = record;
    await runHook('session-mark.mjs', {session_id: 'deadbeef-0003', cwd: repo}, env);
    t.deepEqual(lines().sort(), ['app', 'shop'], 'the next start sends what waited');
    t.equal(server.projects.get('github.com/acme/shop'), 'shop', 'shop recorded by then');
    t.deepEqual(readdirSync(pending), []);
  }));

test("an undecided project's end waits on the machine, others go by it, and the person's word sends it", async t =>
  using(async ({home, server, env}) => {
    const lines = () =>
      server.requests
        .filter(r => r.method === 'POST' && r.path.startsWith('/data/'))
        .map(r => r.path.split('/')[3]);
    const pending = () => readdirSync(join(home, 'state', 'program-clerk', 'pending-end')).length;
    server.projects.set('github.com/oldco/shop', 'shop');
    const moved = makeRepo(join(home, 'shop'), 'git@github.com:newco/shop.git');
    const other = makeRepo(join(home, 'app'), 'git@github.com:acme/app.git');
    const start = id => runHook('session-mark.mjs', {session_id: id, cwd: moved}, env);
    await runHook('session-record.mjs', {session_id: 'aaaa0001', cwd: moved, reason: 'other'}, env);
    t.notOk(server.projects.has('github.com/newco/shop'), 'closing a session decides nothing');
    t.deepEqual([lines(), pending()], [[], 1]);

    const record = server.routes['POST /projects/record'];
    server.routes['POST /projects/record'] = {status: 500, body: {}};
    await runHook('session-record.mjs', {session_id: 'bbbb0002', cwd: other, reason: 'other'}, env);
    server.routes['POST /projects/record'] = record;
    await start('cccc0003');
    t.deepEqual([lines(), pending()], [['app'], 1], 'the other project is not held up');

    server.projects.set('github.com/newco/shop', 'shop');
    await start('dddd0004');
    t.deepEqual([lines(), pending()], [['app', 'shop'], 0]);
  }));

test('the question names both repositories and what each answer calls', t => {
  const undecided = {
    identity: 'github.com/newco/shop',
    name: 'newco-shop',
    known: false,
    taken: {name: 'shop', identity: 'github.com/oldco/shop'}
  };
  t.ok(isUndecided(undecided));
  t.notOk(isUndecided({...undecided, known: true}) || isUndecided({...undecided, taken: null}));
  const question = questionOf(undecided);
  t.matchString(question, /^github\.com\/oldco\/shop is the project shop, and this checkout is /);
  t.matchString(question, /record_project with identity github\.com\/newco\/shop and name shop/);
  t.matchString(question, /the identity alone, which makes it newco-shop/);
});

test('/pickup records a new project, and collects nothing while another repository holds its name', async t =>
  using(async ({home, server, env}) => {
    const STATE = {
      lint: {ok: true, total_issues: 0, checks: {}},
      workflow: {clarify_pending: 0},
      suggestions: {total: 0, by_kind: {}},
      stalls: null,
      store: null,
      disk: null,
      logs: []
    };
    server.routes['POST /system/resume-project'] = ({url}) => ({
      body: {
        ...STATE,
        project: {
          name: url.searchParams.get('project'),
          found: false,
          files: {},
          notices: [],
          logs: [],
          sessions: {recent: [], unlogged: []},
          changes: null,
          handoffs: {open: [], returned: [], claimed: 0}
        }
      }
    });
    server.routes['POST /notes/query'] = {body: {items: []}};
    const asked = [];
    const gh = async args => {
      asked.push(args.join(' '));
      return {code: null, out: '', err: 'x', missing: true};
    };
    const pickup = cwd => digestRun({cwd, env, gh, outageMs: 100});

    const fresh = makeRepo(join(home, 'app'), 'git@github.com:acme/app.git');
    let {digest} = await pickup(fresh);
    t.matchString(digest, /^# app$/m);
    t.equal(server.projects.get('github.com/acme/app'), 'app', 'recorded before it writes');
    t.ok(asked.splice(0).length > 0, 'GitHub is asked');

    server.projects.set('github.com/oldco/shop', 'shop');
    const moved = makeRepo(join(home, 'shop'), 'git@github.com:newco/shop.git');
    ({digest} = await pickup(moved));
    t.matchString(
      digest,
      /github\.com\/oldco\/shop is the project shop, and this checkout is github\.com\/newco\/shop/
    );
    t.notOk(server.projects.has('github.com/newco/shop'), 'the person says first');
    t.deepEqual(asked, [], 'and GitHub is not asked');

    server.projects.set('github.com/newco/shop', 'shop');
    ({digest} = await pickup(moved));
    t.matchString(digest, /^# shop$/m, 'the address added: the next /pickup is the project');
  }));

test("a log says whose it is, once a start has heard it, and a session's end names no one", async t =>
  using(async ({home, server, env}) => {
    const repo = makeRepo(join(home, 'shop'), 'git@github.com:acme/shop.git');
    const sent = () =>
      server.requests
        .filter(r => r.method === 'POST' && r.path.startsWith('/data/'))
        .map(r => ({kind: r.json.kind, person: r.json.person}));
    await wrapIn(repo, home, env);
    t.deepEqual(sent(), [{kind: 'log', person: undefined}], 'before any start');
    server.routes['GET /system/resume-brief'] = {
      body: {lint: {ok: true}, project: {name: 'shop'}, person: {id: 'u1', name: 'Ann'}}
    };
    await runHook('brief.mjs', {session_id: 'bbbb0002', cwd: repo}, env);
    await wrapIn(repo, home, env);
    await runHook('session-record.mjs', {session_id: 'bbbb0002', cwd: repo, reason: 'other'}, env);
    // A session's end sends its line within its budget, or keeps it on the machine for the next
    // start, as it promises: read it where it went.
    const pending = join(env.XDG_STATE_HOME, 'program-clerk', 'pending-end');
    const kept = existsSync(pending)
      ? readdirSync(pending).map(name => JSON.parse(readFileSync(join(pending, name), 'utf8')).line)
      : [];
    t.deepEqual(
      [...sent().slice(1), ...kept.map(line => ({kind: line.kind, person: line.person}))],
      [
        {kind: 'log', person: 'Ann'},
        {kind: 'end', person: undefined}
      ]
    );
  }));

if (process.platform !== 'win32') {
  test('an SSH alias is the host it stands for', async t =>
    using(async ({home, server, env}) => {
      const bin = join(home, 'bin');
      mkdirSync(bin);
      writeFileSync(
        join(bin, 'ssh'),
        '#!/bin/sh\n[ "$1" = -G ] && [ "$2" = github-work ] && echo "user git" && echo "hostname github.com"\n'
      );
      chmodSync(join(bin, 'ssh'), 0o755);
      const repo = makeRepo(join(home, 'x'), 'git@github-work:acme/shop.git');
      const path = `${bin}${delimiter}${process.env.PATH}`;
      const r = await runHook('rules.mjs', {cwd: repo}, {...env, PATH: path});
      t.equal(r.stdout, "[pc] the shop's rules\n");
      t.ok(server.requests[0].url.endsWith('identity=github.com%2Facme%2Fshop'));
    }));
}

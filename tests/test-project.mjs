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
    'PUT /notes/*': {body: {}}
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

const ends = server =>
  server.requests
    .filter(r => r.method === 'POST' && r.path.startsWith('/data/'))
    .map(r => r.path.split('/')[3]);
const pendingIn = home => readdirSync(join(home, 'state', 'program-clerk', 'pending-end')).length;

test("a session's end adds no project: its line waits until someone adds one", async t =>
  using(async ({home, server, env}) => {
    const repo = makeRepo(join(home, 'shop'), 'git@github.com:acme/shop.git');
    const end = session_id =>
      runHook('session-record.mjs', {session_id, cwd: repo, reason: 'other'}, env);
    const start = session_id => runHook('session-mark.mjs', {session_id, cwd: repo}, env);
    await end('deadbeef-0001');
    await end('aaaabbbb-0002');
    t.deepEqual([ends(server), pendingIn(home)], [[], 2]);
    const before = asked(server, '/projects/find');
    await start('deadbeef-0003');
    t.equal(asked(server, '/projects/find') - before, 1, 'one question for both lines');
    t.deepEqual([ends(server), pendingIn(home)], [[], 2], 'and a start adds none either');
    t.equal(server.projects.size, 0);

    server.projects.set('github.com/acme/shop', 'shop');
    await start('deadbeef-0004');
    t.deepEqual(
      [ends(server), pendingIn(home)],
      [['shop', 'shop'], 0],
      'the next start sends them'
    );
  }));

test("an undecided project's end waits on the machine, others go by it, and the person's word sends it", async t =>
  using(async ({home, server, env}) => {
    server.projects.set('github.com/oldco/shop', 'shop');
    server.projects.set('github.com/acme/app', 'app');
    const moved = makeRepo(join(home, 'shop'), 'git@github.com:newco/shop.git');
    const other = makeRepo(join(home, 'app'), 'git@github.com:acme/app.git');
    const start = id => runHook('session-mark.mjs', {session_id: id, cwd: moved}, env);
    await runHook('session-record.mjs', {session_id: 'aaaa0001', cwd: moved, reason: 'other'}, env);
    t.notOk(server.projects.has('github.com/newco/shop'), 'closing a session decides nothing');
    t.deepEqual([ends(server), pendingIn(home)], [[], 1]);

    const month = new Date().toISOString().slice(0, 7);
    const path = `POST /data/projects/app/data/sessions/${month}.jsonl`;
    server.routes[path] = {status: 500, body: {}};
    await runHook('session-record.mjs', {session_id: 'bbbb0002', cwd: other, reason: 'other'}, env);
    t.equal(pendingIn(home), 2, 'a line the server did not take waits too');
    delete server.routes[path];
    server.requests.length = 0;
    await start('cccc0003');
    t.deepEqual([ends(server), pendingIn(home)], [['app'], 1], 'the other project is not held up');

    server.projects.set('github.com/newco/shop', 'shop');
    await start('dddd0004');
    t.deepEqual([ends(server), pendingIn(home)], [['app', 'shop'], 0]);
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
      lint: {ok: true, totalIssues: 0, checks: {}},
      workflow: {clarifyPending: 0},
      suggestions: {total: 0, byKind: {}},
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

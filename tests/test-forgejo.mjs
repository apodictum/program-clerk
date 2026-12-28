import {Readable} from 'node:stream';
import test from 'tape-six';
import {readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {run} from '../plugins/program-clerk/scripts/lib/forge-cli.mjs';
import {
  forgeTokenOf,
  forgeTokensDirOf,
  instanceOf,
  saveForgeToken
} from '../plugins/program-clerk/scripts/lib/forge-tokens.mjs';
import {
  collectForgejo,
  forgejoLogin,
  giteaLogin,
  gtInstanceOf,
  gtReaderOf,
  readerOf
} from '../plugins/program-clerk/scripts/lib/forgejo.mjs';
import {removeAll, scratch} from './helpers.mjs';

const URL_ = 'https://git.example.com';
const API = `${URL_}/api/v1/`;
const TOKEN = ['fixture', 'token', String(Date.now())].join('-');
const NOW = Date.parse('2026-12-05T12:00:00Z');

const json = (body, {status = 200, link = ''} = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {'content-type': 'application/json;charset=utf-8', ...(link ? {link} : {})}
  });

/** A stand-in for fetch: each route answers, 404 elsewhere; every request kept with its headers. */
const httpStub = routes => {
  const calls = [];
  const http = async (target, init = {}) => {
    calls.push({target, init});
    const route = target.startsWith(API) ? target.slice(API.length) : target;
    const answer = routes[route.replace(/[?&](?:limit|page)=\d+/g, '')];
    if (answer === undefined)
      return json({message: 'The target couldn’t be found.'}, {status: 404});
    return typeof answer === 'function' ? answer(route) : json(answer);
  };
  return {http, calls};
};

test('an instance is a host, a port, or an address with its path; nothing else', t => {
  t.deepEqual(instanceOf('codeberg.org'), {host: 'codeberg.org', url: 'https://codeberg.org'});
  t.deepEqual(instanceOf('http://git.example.com:3000/'), {
    host: 'git.example.com',
    url: 'http://git.example.com:3000'
  });
  t.deepEqual(instanceOf('https://example.com/git'), {
    host: 'example.com',
    url: 'https://example.com/git'
  });
  t.equal(instanceOf('ftp://example.com'), null);
  t.equal(instanceOf('https://me:pw@example.com'), null);
  t.equal(instanceOf('https://example.com/?x=1'), null);
});

test('pages follow the next link on the same address alone, and a redirect or HTML is no answer', async t => {
  const {http, calls} = httpStub({
    'repos/o/r/issues': route =>
      route.includes('page=2')
        ? json([{number: 2}], {link: '<https://elsewhere.example/api/v1/x>; rel="next"'})
        : json([{number: 1}], {link: `<${API}repos/o/r/issues?page=2&limit=50>; rel="next"`}),
    moved: () =>
      new Response(null, {status: 302, headers: {location: 'https://elsewhere.example/'}}),
    wall: () =>
      new Response('<html>are you a robot?</html>', {headers: {'content-type': 'text/html'}}),
    empty: () => new Response(null, {status: 204})
  });
  const {api} = readerOf({url: URL_, token: TOKEN}, http);
  t.deepEqual(await api('repos/o/r/issues', {paginate: true}), [{number: 1}, {number: 2}]);
  t.ok(
    calls.every(c => c.target.startsWith(API)),
    'a link to another address is never followed'
  );
  t.ok(calls.every(c => c.init.headers.Authorization === `token ${TOKEN}`));
  t.ok(
    calls.every(c => c.init.redirect === 'manual'),
    'a redirect is never followed'
  );
  await t.rejects(api('moved'), /HTTP 302/);
  await t.rejects(api('wall'), /text\/html, not the API/);
  t.equal(await api('empty'), null, 'a 204 answers nothing');
  const err = await api('missing').catch(e => e);
  t.deepEqual([err.status, /HTTP 404/.test(err.message)], [404, true]);
});

test('the login: none saved, refused, or the name the token reads as', async t => {
  const home = scratch();
  try {
    const env = {XDG_STATE_HOME: home};
    t.deepEqual(await forgejoLogin('git.example.com', {env, http: httpStub({}).http}), {
      problem: 'missing',
      message: 'no token is saved for git.example.com'
    });
    saveForgeToken(instanceOf(URL_), TOKEN, env);
    const refused = await forgejoLogin('git.example.com', {
      env,
      http: httpStub({user: () => json({message: 'access token does not exist'}, {status: 401})})
        .http
    });
    t.equal(refused.problem, 'signed-out');
    t.deepEqual(
      await forgejoLogin('git.example.com', {env, http: httpStub({user: {login: 'me'}}).http}),
      {login: 'me'}
    );
  } finally {
    removeAll(home);
  }
});

const issue = (number, extra = {}) => ({
  number,
  title: `Issue ${number}`,
  body: `Body ${number}.`,
  state: 'open',
  user: {login: 'owner'},
  created_at: '2026-11-20T00:00:00Z',
  updated_at: '2026-11-21T00:00:00Z',
  comments: 0,
  labels: [{name: 'bug'}],
  assignees: [],
  pull_request: null,
  html_url: `${URL_}/org/app/issues/${number}`,
  ...extra
});

const routesOf = ({items = [], about = {}, extra = {}} = {}) => ({
  'repos/org/app': {
    full_name: 'org/app',
    private: false,
    owner: {login: 'org', visibility: 'public'},
    stars_count: 1,
    forks_count: 0,
    watchers_count: 1,
    open_issues_count: 1,
    default_branch: 'main',
    html_url: `${URL_}/org/app`,
    ...about
  },
  'repos/org/app/issues?state=open': items.filter(i => i.state === 'open'),
  [`repos/org/app/issues?state=all&since=${encodeURIComponent('2026-12-01T00:00:00.000Z')}`]: items,
  'repos/org/app/subscribers': [{login: 'org'}],
  'repos/org/app/releases?limit=30': [],
  'repos/org/app/commits/main/status': {state: '', statuses: []},
  ...extra
});

test('a repository read: a first look reads no comments, a second asks who a new author is', async t => {
  const home = scratch();
  try {
    const env = {XDG_STATE_HOME: home};
    saveForgeToken(instanceOf(URL_), TOKEN, env);
    const collect = (http, extra = {}) =>
      collectForgejo({
        path: 'org/app',
        host: 'git.example.com',
        project: 'app',
        login: 'org',
        http,
        env,
        now: NOW,
        ...extra
      });
    const first = httpStub(
      routesOf({
        items: [issue(1, {comments: 2})],
        extra: {
          [`repos/org/app/issues?state=all&since=${encodeURIComponent(new Date(NOW - 30 * 864e5).toISOString())}`]:
            [issue(1, {comments: 2})]
        }
      })
    );
    const entry = await collect(first.http);
    t.deepEqual(
      [entry.forge, entry.host, entry.firstRun, entry.snapshot.ci],
      ['forgejo', 'git.example.com', true, null]
    );
    t.deepEqual(entry.absent, ['advisories', 'discussions', 'alerts', 'reactions']);
    t.notOk(
      first.calls.some(c => c.target.includes('/comments')),
      'a first look reads no comments'
    );
    t.equal(entry.snapshot.items['1'].lastComment, null);

    const baseline = {...entry.snapshot, collectedAt: '2026-12-01T00:00:00.000Z'};
    const second = httpStub(
      routesOf({
        items: [
          issue(1, {comments: 3, updated_at: '2026-12-02T00:00:00Z'}),
          issue(2, {user: {login: 'guest'}, created_at: '2026-12-03T00:00:00Z'}),
          issue(3, {user: {login: 'member'}, created_at: '2026-12-03T00:00:00Z'}),
          issue(4, {
            user: {login: 'org'},
            created_at: '2026-12-03T00:00:00Z',
            pull_request: {merged: false, draft: true}
          })
        ],
        extra: {
          'repos/org/app/issues/1/comments': [
            {user: {login: 'guest'}, updated_at: '2026-12-02T00:00:00Z', body: 'Still broken.'}
          ],
          'repos/org/app/collaborators/member': () => new Response(null, {status: 204}),
          'orgs/org/members/guest': () => json({message: 'not a member'}, {status: 404})
        }
      })
    );
    const next = await collect(second.http, {baseline});
    const items = next.snapshot.items;
    t.deepEqual(
      [items['2'].association, items['3'].association, items['4'].association],
      ['NONE', 'COLLABORATOR', 'OWNER']
    );
    t.deepEqual(items['1'].lastComment, {
      author: 'guest',
      at: '2026-12-02T00:00:00Z',
      excerpt: 'Still broken.'
    });
    t.deepEqual([items['4'].isPr, items['4'].draft], [true, true]);
    t.deepEqual(next.events.map(e => e.kind).sort(), [
      'issue.comments',
      'issue.new',
      'issue.new',
      'pr.new'
    ]);
    t.notOk(
      second.calls.some(c => c.target.includes('/issues?state=open')),
      'with a baseline, the open list is not read'
    );
    const carried = await collect(httpStub(routesOf({items: []})).http, {baseline: next.snapshot});
    t.deepEqual(
      Object.keys(carried.snapshot.items).sort(),
      Object.keys(next.snapshot.items).sort(),
      'the open items that did not move are carried'
    );
    t.deepEqual(carried.events, []);
    const fresh = await collect(httpStub(routesOf({items: []})).http, {
      baseline: next.snapshot,
      fresh: true
    });
    t.deepEqual(
      Object.keys(fresh.snapshot.items),
      [],
      'a fresh read drops what the open list lacks'
    );
  } finally {
    removeAll(home);
  }
});

test("a commit's cancelled jobs read as cancelled, and a failed one as a failure", async t => {
  const home = scratch();
  try {
    const env = {XDG_STATE_HOME: home};
    saveForgeToken(instanceOf(URL_), TOKEN, env);
    const ciWith = async (state, statuses) => {
      const extra = {'repos/org/app/commits/main/status': {state, statuses}};
      const {http} = httpStub(routesOf({extra}));
      const where = {path: 'org/app', host: 'git.example.com', project: 'app', login: 'org'};
      return (await collectForgejo({...where, http, env, now: NOW})).snapshot.ci;
    };
    const status = (context, state, description) => ({context, status: state, description});
    const passed = status('linux', 'success', 'Successful in 3s');
    const failed = status('windows', 'failure', 'Failing after 3s');
    for (const said of ['Has been cancelled', 'Canceled after 0s']) {
      const mac = status('mac', 'failure', said);
      const ci = await ciWith('failure', [passed, mac]);
      t.deepEqual([ci.name, ci.conclusion], ['mac', 'cancelled'], said);
      const skipped = status('deploy', 'skipped', 'Has been skipped');
      const beside = await ciWith('failure', [skipped, mac]);
      t.deepEqual([beside.name, beside.conclusion], ['mac', 'cancelled'], 'beside a skipped one');
      const both = await ciWith('failure', [mac, failed]);
      t.deepEqual([both.name, both.conclusion], ['windows', 'failure']);
    }
    t.equal((await ciWith('success', [passed])).conclusion, 'success');
    t.equal(
      (await ciWith('pending', [status('mac', 'pending', 'Waiting to run')])).conclusion,
      null
    );
  } finally {
    removeAll(home);
  }
});

test('a repository not everyone can see is read only when opted in, and no token is an error entry', async t => {
  const home = scratch();
  try {
    const env = {XDG_STATE_HOME: home};
    const none = await collectForgejo({
      path: 'org/app',
      host: 'git.example.com',
      project: 'app',
      env,
      http: httpStub({}).http
    });
    t.matchString(none.error.message, /no token is saved for git\.example\.com/);
    saveForgeToken(instanceOf(URL_), TOKEN, env);
    const read = (about, extra = {}) =>
      collectForgejo({
        path: 'org/app',
        host: 'git.example.com',
        project: 'app',
        env,
        http: httpStub(routesOf({about})).http,
        now: NOW,
        ...extra
      });
    const isOptedIn = path => path === 'org/app';
    for (const [what, about] of [
      ['private', {private: true}],
      ["a private organization's", {owner: {login: 'org', visibility: 'private'}}],
      ['for signed-in people', {owner: {login: 'org', visibility: 'limited'}}]
    ]) {
      const skipped = await read(about);
      t.deepEqual([skipped.skipped, skipped.reason], [true, 'private'], what);
      t.equal((await read(about, {isOptedIn})).skipped, undefined, `${what}, opted in`);
    }
    const moved = await read({private: true, full_name: 'ann/app'}, {isOptedIn});
    t.deepEqual([moved.skipped, moved.repo], [true, 'ann/app'], 'one that moved is another');
    t.equal((await read({})).skipped, undefined, 'a public one needs none');
  } finally {
    removeAll(home);
  }
});

test('the token script saves, checks, lists, and removes a token, and never prints it', async t => {
  const home = scratch();
  try {
    const env = {XDG_STATE_HOME: home};
    const lines = [];
    const out = line => lines.push(line);
    const http = httpStub({user: {login: 'me'}}).http;
    const stdin = () => Readable.from([`${TOKEN}\n`]);
    await run(['token', 'set', 'http://git.example.com:3000'], {
      env,
      out,
      stdin: stdin(),
      ask: () => {},
      http: async (target, init) => http(target.replace('http://git.example.com:3000', URL_), init)
    });
    t.deepEqual(forgeTokenOf('git.example.com', env), {
      url: 'http://git.example.com:3000',
      token: TOKEN
    });
    const file = join(forgeTokensDirOf(env), 'git.example.com.json');
    if (process.platform !== 'win32') t.equal(statSync(file).mode & 0o777, 0o600);
    t.ok(readFileSync(file, 'utf8').includes(TOKEN));
    await run(['token', 'show'], {env, out, http});
    await run(['token', 'remove', 'git.example.com'], {env, out, http});
    await run(['token', 'remove', 'git.example.com'], {env, out, http});
    t.deepEqual(lines.slice(1), [
      'the token reads git.example.com as me',
      `tokens saved for git.example.com (${forgeTokensDirOf(env)})`,
      'removed the token for git.example.com',
      'no token saved for git.example.com'
    ]);
    t.matchString(lines[0], /^saved the token for http:\/\/git\.example\.com:3000 in /);
    t.notOk(
      lines.some(line => line.includes(TOKEN)),
      'no line holds the token'
    );
    await t.rejects(run(['token', 'set'], {env, out}), /usage: forge\.mjs/);
    await t.rejects(
      run(['token', 'set', 'codeberg.org'], {
        env,
        out,
        stdin: Readable.from(['two words\n']),
        ask: () => {},
        http
      }),
      /a token is one word/
    );
    saveForgeToken({host: 'git.example.com', url: URL_}, `${TOKEN}\nthe laptop's token`, env);
    t.equal(forgeTokenOf('git.example.com', env), null, 'a file with more than a token holds none');
    lines.length = 0;
    await run(['token', 'show', 'git.example.com'], {env, out, http});
    t.deepEqual(
      lines,
      ['no token saved for git.example.com'],
      'so no header is refused by its text'
    );
  } finally {
    removeAll(home);
  }
});

/** A stand-in for gt: `api` answers routes under the instance, with the headers on stderr. */
const gtStub = (routes, {accounts = [{host: URL_, active: true}], auth = 0} = {}) => {
  const calls = [];
  const gt = async args => {
    calls.push(args);
    if (args[0] === 'auth' && args.includes('--json'))
      return {code: 0, out: JSON.stringify(accounts), err: ''};
    if (args[0] === 'auth') return {code: auth, out: '', err: auth ? 'Error: not logged in' : ''};
    const target = args.at(-1);
    const route = target.startsWith(API) ? target.slice(API.length) : target;
    const answer = routes[route.replace(/[?&](?:limit|page)=\d+/g, '')];
    if (answer === undefined)
      return {
        code: 1,
        out: JSON.stringify({message: 'not found'}),
        err: `HTTP/1.1 404 Not Found\nError: not found (HTTP 404 GET /api/v1/${route})`
      };
    const {body, link = ''} = typeof answer === 'function' ? answer(route) : {body: answer};
    return {
      code: 0,
      out: JSON.stringify(body),
      err: `HTTP/1.1 200 OK${link ? `\nLink: ${link}` : ''}\n`
    };
  };
  return {gt, calls};
};

test('Gitea through gt: pages on its own instance, errors with their status, the instance by host', async t => {
  const {gt, calls} = gtStub({
    'repos/o/r/issues': route =>
      route.includes('page=2')
        ? {body: [{number: 2}], link: '<https://elsewhere.example/api/v1/x>; rel="next"'}
        : {body: [{number: 1}], link: `<${API}repos/o/r/issues?page=2&limit=50>; rel="next"`}
  });
  const {api} = gtReaderOf(gt, URL_);
  t.deepEqual(await api('repos/o/r/issues', {paginate: true}), [{number: 1}, {number: 2}]);
  t.ok(
    calls.every(args => args.slice(0, 4).join(' ') === `api --host ${URL_} -i`),
    'every call names the instance and asks for its headers'
  );
  t.ok(
    calls.every(args => args.at(-1).startsWith(API)),
    'a link off the instance is never followed'
  );
  const err = await api('repos/o/missing').catch(e => e);
  t.deepEqual([err.status, err.message], [404, 'not found']);

  const self = 'http://git.example.com:3000';
  t.equal(await gtInstanceOf('git.example.com', gtStub({}, {accounts: [{host: self}]}).gt), self);
  t.equal(await gtInstanceOf('other.example.com', gtStub({}, {accounts: [{host: self}]}).gt), null);
  t.equal(
    await gtInstanceOf('git.example.com', async () => ({code: 4, out: 'not json', err: ''})),
    null,
    'an answer that is not the list places nothing'
  );
  const login = gtStub({user: {login: 'me'}});
  t.deepEqual(await giteaLogin(URL_, login.gt), {login: 'me'});
  t.deepEqual(login.calls[0], ['auth', 'status', '--host', URL_]);
  t.equal((await giteaLogin(URL_, gtStub({}, {auth: 4}).gt)).problem, 'signed-out');
});

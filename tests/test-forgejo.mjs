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

// The query parameters a read adds as it pages or windows; a stub route is the rest.
const PARAMS = /[?&](?:(?:limit|page)=\d+|since=[^&]*)/g;

/** A stand-in for fetch: each route answers, 404 elsewhere; every request kept with its headers. */
const httpStub = routes => {
  const calls = [];
  const http = async (target, init = {}) => {
    calls.push({target, init});
    const route = target.startsWith(API) ? target.slice(API.length) : target;
    const answer = routes[route.replace(PARAMS, '')];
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

// An instance writes its links from the address it is configured with, whatever address it is read at.
const linkTo = page =>
  `<https://forge.example.org/api/v1/repos/o/r/issues?page=${page}&limit=50>; rel="next",<https://forge.example.org/api/v1/repos/o/r/issues?page=3&limit=50>; rel="last"`;
const pageOf = route => Number(/[?&]page=(\d+)/.exec(route)?.[1] ?? 1);

test('pages are asked for at the saved address, whatever a link says, and a redirect or HTML is no answer', async t => {
  const {http, calls} = httpStub({
    'repos/o/r/issues': route => {
      const page = pageOf(route);
      return json([{number: page}], page < 3 ? {link: linkTo(page + 1)} : {});
    },
    moved: () =>
      new Response(null, {status: 302, headers: {location: 'https://elsewhere.example/'}}),
    wall: () =>
      new Response('<html>are you a robot?</html>', {headers: {'content-type': 'text/html'}}),
    empty: () => new Response(null, {status: 204})
  });
  const {api} = readerOf({url: URL_, token: TOKEN}, http);
  t.deepEqual(await api('repos/o/r/issues', {paginate: true}), [
    {number: 1},
    {number: 2},
    {number: 3}
  ]);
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
  'repos/org/app/issues?state=all': items,
  'repos/org/app/subscribers': [{login: 'org'}],
  'repos/org/app/releases': [],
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
    const first = httpStub(routesOf({items: [issue(1, {comments: 2})]}));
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

/** `collect(routes, options)` of `org/app` with a saved token, and what was asked. */
const withApp = async body => {
  const home = scratch();
  try {
    const env = {XDG_STATE_HOME: home};
    saveForgeToken(instanceOf(URL_), TOKEN, env);
    const where = {path: 'org/app', host: 'git.example.com', project: 'app', login: 'org'};
    await body(async (routes, options = {}) => {
      const {http, calls} = httpStub(routes);
      return {...(await collectForgejo({...where, http, env, now: NOW, ...options})), calls};
    });
  } finally {
    removeAll(home);
  }
};
const BEFORE = '2026-12-01T00:00:00.000Z';
const down = () => json({message: 'Bad Gateway'}, {status: 502});

test('a thread list that fails leaves nothing to store, and a section keeps what was stored', t =>
  withApp(async collect => {
    const releases = [{id: 9, tag_name: '1.0.0', published_at: '2026-11-01T00:00:00Z'}];
    const extra = {'repos/org/app/releases': releases};
    const items = [issue(1)];
    const baseline = {...(await collect(routesOf({items, extra}))).snapshot, collectedAt: BEFORE};
    for (const [list, options] of [
      ['repos/org/app/issues?state=all', {}],
      ['repos/org/app/issues?state=open', {fresh: true}]
    ]) {
      const entry = await collect(routesOf({items, extra: {[list]: down}}), {baseline, ...options});
      t.deepEqual([entry.snapshot, entry.error?.status], [undefined, 502], list);
    }
    const partial = await collect(routesOf({extra: {'repos/org/app/releases': down}}), {baseline});
    t.deepEqual([partial.events, partial.snapshot.releases], [[], baseline.releases]);
  }));

test("times are kept in UTC, so a new thread is new whatever the server's zone", t =>
  withApp(async collect => {
    const at = '2026-12-27T17:00:00.000Z';
    const {snapshot: baseline} = await collect(routesOf(), {now: Date.parse(at)});
    // 17:38 in UTC.
    const time = '2026-12-27T12:38:11-05:00';
    const guest = {login: 'guest'};
    const items = [issue(7, {user: guest, created_at: time, updated_at: time, comments: 1})];
    const extra = {
      'repos/org/app/issues/7/comments': [
        {user: {login: 'east'}, updated_at: '2026-12-27T18:20:00+01:00', body: 'Earlier.'},
        {user: guest, updated_at: time, body: 'Later.'}
      ]
    };
    const now = Date.parse('2026-12-27T18:00:00Z');
    const next = await collect(routesOf({items, extra}), {baseline, now});
    t.deepEqual(
      next.events.map(e => e.kind),
      ['issue.new']
    );
    const record = next.snapshot.items['7'];
    t.deepEqual(
      [record.createdAt, record.updatedAt, record.lastComment, record.association],
      [
        '2026-12-27T17:38:11Z',
        '2026-12-27T17:38:11Z',
        {author: 'guest', at: '2026-12-27T17:38:11Z', excerpt: 'Later.'},
        'NONE'
      ]
    );
  }));

test("an organization's members are told to an outsider by its public list, where the check redirects", t =>
  withApp(async collect => {
    const {snapshot} = await collect(routesOf());
    const baseline = {...snapshot, collectedAt: BEFORE};
    const created_at = '2026-12-03T00:00:00Z';
    const items = ['guest', 'member'].map((login, i) => issue(i + 2, {user: {login}, created_at}));
    const redirect = login => () =>
      new Response(null, {
        status: 303,
        headers: {location: `${API}orgs/org/public_members/${login}`}
      });
    const extra = {
      'orgs/org/members/guest': redirect('guest'),
      'orgs/org/members/member': redirect('member'),
      'orgs/org/public_members/member': () => new Response(null, {status: 204})
    };
    const next = await collect(routesOf({items, extra}), {baseline});
    t.deepEqual(
      ['2', '3'].map(n => next.snapshot.items[n].association),
      ['NONE', 'MEMBER']
    );
    t.ok(
      next.calls.every(c => c.target.startsWith(API)),
      'asked for at the saved address'
    );
  }));

test('a list longer than the walk reads is said to be cut', t =>
  withApp(async collect => {
    const endless = () => json([issue(1)], {link: linkTo(2)});
    const extra = {'repos/org/app/issues?state=open': endless};
    const {errors, calls} = await collect(routesOf({extra}));
    t.deepEqual(errors, [
      {where: 'issues:open', status: null, message: 'only the first 50 were read'}
    ]);
    t.equal(calls.filter(c => c.target.includes('issues?state=open')).length, 50);
  }));

test('a first look asks at once for the pages that the open threads fill', t =>
  withApp(async collect => {
    const all = Array.from({length: 120}, (_, i) => issue(i + 1));
    const pages = [];
    let running = 0;
    let most = 0;
    const extra = {
      'repos/org/app/issues?state=open': async route => {
        const page = pageOf(route);
        pages.push(page);
        most = Math.max(most, ++running);
        await new Promise(resolve => setTimeout(resolve, 5));
        --running;
        const link = page < 3 ? linkTo(page + 1) : '';
        return json(all.slice((page - 1) * 50, page * 50), {link});
      }
    };
    // Its count of issues leaves the pull requests out.
    const about = {open_issues_count: 70, open_pr_counter: 50};
    const {snapshot} = await collect(routesOf({about, extra}));
    t.deepEqual([pages, most, Object.keys(snapshot.items).length], [[1, 2, 3], 3, 120]);
  }));

test('the most-commented of what moved are read first, up to the cap', t =>
  withApp(async collect => {
    const {snapshot} = await collect(routesOf());
    const items = Array.from({length: 20}, (_, i) => issue(i + 1, {comments: i + 1}));
    const next = await collect(routesOf({items}), {baseline: {...snapshot, collectedAt: BEFORE}});
    const read = next.calls
      .map(c => /issues\/(\d+)\/comments/.exec(c.target)?.[1])
      .filter(Boolean)
      .map(Number);
    t.deepEqual(
      read,
      Array.from({length: 15}, (_, i) => 20 - i)
    );
  }));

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
    'repos/o/r/issues': route => {
      const page = pageOf(route);
      return {body: [{number: page}], link: page < 3 ? linkTo(page + 1) : ''};
    }
  });
  const {api} = gtReaderOf(gt, URL_);
  t.deepEqual(await api('repos/o/r/issues', {paginate: true}), [
    {number: 1},
    {number: 2},
    {number: 3}
  ]);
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

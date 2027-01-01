import {existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync} from 'node:fs';
import {delimiter, join} from 'node:path';
import test from 'tape-six';
import {
  collectCheckout,
  digestRun,
  githubOf,
  prepareCollection,
  preparedDir,
  privateLine,
  takePrepared
} from '../plugins/program-clerk/scripts/lib/digest-run.mjs';
import {NO_KEY} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {projectState} from './containers/stand-in.mjs';
import {
  fakeServer,
  git,
  hookEnv,
  makeRepo,
  removeAll,
  scratch,
  waitFor,
  writeProgram
} from './helpers.mjs';

test('/pickup with no key anywhere says where to make one, not to type /pickup again', async t => {
  const home = scratch();
  const top = makeRepo(join(home, 'repo'));
  try {
    const error = await digestRun({cwd: top, env: hookEnv(home, null)}).then(
      () => null,
      e => e
    );
    t.equal(error?.message, NO_KEY);
    t.matchString(
      NO_KEY,
      /Keys page: type `\/pc pair` in Claude Code, or run `node ".*key\.mjs" pair` in a terminal/
    );
  } finally {
    removeAll(home);
  }
});

test("/pickup with a refused key links the Keys page on the app the server names, never on the API's host", async t => {
  const home = scratch();
  let server = await fakeServer({
    'POST /system/resume-project': {status: 401, body: {}},
    'GET /system/app': {body: {url: 'https://app.pc.example/'}}
  });
  // Outside a checkout, so no git read outlives the refusal.
  const refused = () =>
    digestRun({cwd: home, project: 'p', env: hookEnv(home, server.base), outageMs: 0}).then(
      () => null,
      e => e.message
    );
  try {
    let message = await refused();
    t.matchString(message, /^\[pc\] Program Clerk refused the key \(401\)/);
    t.ok(message.includes('(https://app.pc.example/ui/keys, a fresh sign-in)'), 'the app named');
    t.notOk(message.includes(server.base), "never the API's address");
    await server.close();
    server = await fakeServer({'POST /system/resume-project': {status: 401, body: {}}});
    message = await refused();
    t.ok(message.includes("the account's Keys page (a fresh sign-in)"), 'no app named: no link');
    t.notOk(message.includes(server.base), "never the API's address");
  } finally {
    await server.close();
    removeAll(home);
  }
});

const event = {kind: 'issue.new', repo: 'o/r', number: 1, title: 'New', url: 'u'};
const STORED = {repo: 'o/r', collectedAt: '2026-11-01T00:00:00Z', items: {}};

const entryOf = (extra = {}) => ({
  repo: 'o/r',
  project: 'p',
  firstRun: false,
  events: [event],
  summary: {events: 1},
  errors: [],
  snapshot: {repo: 'o/r', ci: {conclusion: 'success'}, items: {}},
  ...extra
});
const runOf = entry => ({
  collectedAt: '2026-11-17T10:00:00.000Z',
  mode: 'cwd',
  ghUser: 'me',
  repos: [entry],
  totals: {repos: 1, events: entry.events.length}
});
const preparedOf = (extra = {}) => ({
  project: 'p',
  comparedWith: STORED.collectedAt,
  run: runOf(entryOf(extra))
});

/** An API answering what a brief's GitHub step asks, each write recorded; `fail` names a path's start. */
const fakeApi = ({fail = null, stored = STORED} = {}) => {
  const writes = [];
  const bodies = {};
  const api = async (path, {method = 'GET', body} = {}) => {
    if (method !== 'GET') {
      writes.push(`${method} ${path}`);
      bodies[path] = body;
    }
    if (fail !== null && path.startsWith(fail)) return {status: 500, text: '{"code":"broken"}'};
    if (method === 'POST' && path === '/notes/query') return {status: 200, text: '{"items":[]}'};
    if (method === 'POST' && path === '/resolve') {
      return {status: 200, text: '{"items":[{"filePath":"projects/p/queue/_about.md"}]}'};
    }
    if (method === 'GET' && path === '/data/projects/p/data/github.json') {
      return stored === null
        ? {status: 404, text: '{}'}
        : {status: 200, text: JSON.stringify(stored)};
    }
    return {status: 200, text: '{}'};
  };
  return {api, writes, bodies};
};

const NO_TRACKERS = {trackers: []};

test('a new thread is filed, then the baseline committed and the run appended', async t => {
  const {api, writes, bodies} = fakeApi();
  const result = await githubOf({
    project: 'p',
    trackers: NO_TRACKERS,
    items: [],
    api,
    prepared: preparedOf()
  });
  t.deepEqual(writes, [
    'POST /resolve',
    'POST /notes/query',
    'PUT /notes/projects/p/queue/github-o-r-1-new.md',
    'PUT /data/projects/p/data/github.json',
    'POST /data/projects/p/data/github-runs/2026-11.jsonl'
  ]);
  t.deepEqual(result.filed, ['GitHub: o/r #1 New.']);
  t.equal(
    bodies['/notes/projects/p/queue/github-o-r-1-new.md']?.frontmatter?.section,
    'inbox',
    'an author GitHub names no association for files into the Inbox'
  );
  t.equal(result.problem, undefined);
  t.equal(result.repo, 'o/r');
  t.ok(result.brief.length > 0, 'what moved, in brief');
});

// Another collection moved the shared baseline past these before this /pickup ran.
const recorded = (events, mode = 'fleet') => ({
  collectedAt: '2026-11-16T10:00:00.000Z',
  mode,
  ghUser: 'me',
  repos: [{repo: 'o/r', project: 'p', events}]
});
const newPr = (number, title) => ({kind: 'pr.new', repo: 'o/r', number, title, author: 'ann'});
const MONTH = new Date().toISOString().slice(0, 7);
const SHOWN = {month: MONTH, lines: 0, own: null, at: '2026-11-15T09:00:00.000Z'};

const withRuns = (runs, {archived = [], runsFail = false} = {}) => {
  const base = fakeApi();
  const asked = [];
  const api = async (path, opts = {}) => {
    if (!opts.method && path.endsWith(`/github-runs/${MONTH}.jsonl`)) {
      return runsFail
        ? {status: 500, text: '{}'}
        : {status: 200, text: runs.map(r => `${JSON.stringify(r)}\n`).join('')};
    }
    if (path === '/notes/query' && opts.body?.folder === 'projects/p/queue-archive') {
      asked.push(opts.body.match.source);
      const total = archived.includes(opts.body.match.source) ? 1 : 0;
      return {status: 200, text: JSON.stringify({items: [], total})};
    }
    return base.api(path, opts);
  };
  return {...base, api, asked};
};
const snapshotWith = items => ({repo: 'o/r', ci: {conclusion: 'success'}, items});

test('what another collection recorded is shown with what this one found, and its new threads filed', async t => {
  const {api, writes, asked} = withRuns(
    [
      recorded([newPr(7, 'A fix'), newPr(8, 'Merged since'), newPr(9, 'Handled')]),
      recorded([newPr(10, "A teammate's /pickup filed it")], 'cwd')
    ],
    {archived: ['github o/r#9']}
  );
  const open = {state: 'open'};
  const result = await githubOf({
    project: 'p',
    trackers: NO_TRACKERS,
    items: [],
    api,
    shownOf: () => SHOWN,
    prepared: preparedOf({
      snapshot: snapshotWith({1: open, 7: open, 8: {state: 'merged'}, 9: open, 10: open})
    })
  });
  for (const title of ['A fix', 'Merged since', 'Handled', "A teammate's /pickup filed it", 'New'])
    t.ok(result.brief.includes(title), title);
  t.matchString(result.brief, /movement since 2026-11-15 09:00/, 'since this machine last looked');
  t.deepEqual(result.filed, ['GitHub: o/r #7 A fix.', 'GitHub: o/r #1 New.']);
  t.deepEqual(asked, ['github o/r#7', 'github o/r#9'], 'only a thread it would file is asked for');
  t.equal(result.problem, undefined);
  t.deepEqual(result.shown, {month: MONTH, lines: 2, own: '2026-11-17T10:00:00.000Z'});
  t.ok(writes.includes('POST /data/projects/p/data/github-runs/2026-11.jsonl'));
});

test('an advisory a sweep recorded is filed only when this collection may keep it', async t => {
  const advisory = id => ({kind: 'advisory.new', repo: 'o/r', id, summary: `Hole ${id}`});
  const [DRAFT, PUBLIC] = ['GHSA-aaaa-aaaa-aaaa', 'GHSA-bbbb-bbbb-bbbb'];
  const runs = [recorded([advisory(DRAFT), advisory(PUBLIC)])];
  const {api} = withRuns(runs);
  const result = await githubOf({
    project: 'p',
    trackers: NO_TRACKERS,
    items: [],
    api,
    shownOf: () => SHOWN,
    prepared: preparedOf({
      events: [],
      snapshot: {...snapshotWith({}), advisories: {[PUBLIC]: {state: 'published'}}}
    })
  });
  t.deepEqual(result.filed, [`GitHub: o/r ${PUBLIC} Hole ${PUBLIC}.`]);

  // With no forge asked, the stored view is the sweep's, which holds what it read.
  const advisories = {
    [DRAFT]: {publishedAt: null},
    [PUBLIC]: {publishedAt: '2026-11-10T00:00:00Z'}
  };
  const views = {github: viewOf('2026-11-16T10:00:00.000Z', {advisories})};
  const filedBy = async admin => (await elsewhere(views, {runs, admin}).read()).filed.length;
  t.equal(await filedBy(null), 1);
  t.equal(await filedBy(listing(['github.com/o/r'])), 2, 'an admin opted it in');
  t.equal(
    await filedBy({status: 500, text: '{}'}),
    1,
    'a list that could not be read opens nothing'
  );
});

test("another collection's record alone is shown, and the stored run keeps this one's events", async t => {
  const {api, writes} = withRuns([recorded([newPr(7, 'A fix')])]);
  const result = await githubOf({
    project: 'p',
    trackers: NO_TRACKERS,
    items: [{source: 'github o/r#7'}],
    api,
    shownOf: () => SHOWN,
    prepared: preparedOf({events: [], snapshot: snapshotWith({7: {state: 'open'}})})
  });
  t.ok(result.brief.includes('A fix'));
  t.deepEqual(result.filed, [], 'an open item mirrors it');
  t.notOk(
    writes.some(w => w.includes('github-runs')),
    'no event of its own, no run'
  );
});

test("other collections' records that can't be read are said, and shown by the next /pickup", async t => {
  const {api} = withRuns([], {runsFail: true});
  const result = await githubOf({
    project: 'p',
    trackers: NO_TRACKERS,
    items: [],
    api,
    shownOf: () => SHOWN,
    prepared: preparedOf()
  });
  t.matchString(result.problem, /^What other collections recorded .* could not be read: .*500/);
  t.ok(result.brief.includes('New'), "this one's own are shown");
  t.equal(result.shown, undefined);
});

// A project picked up by name from another folder: no checkout, so no forge is asked.
const elsewhere = (views, {runs = [], addresses = [], admin = null, ...options} = {}) => {
  const base = withRuns(runs, options);
  const api = async (path, opts = {}) => {
    if (admin !== null && opts.body?.folder === 'projects/p/_admin') return admin;
    const kind = /^\/data\/projects\/p\/data\/([a-z]+)\.json$/.exec(path)?.[1];
    if (!opts.method && kind !== undefined) {
      return kind in views
        ? {status: 200, text: JSON.stringify(views[kind])}
        : {status: 404, text: '{}'};
    }
    return base.api(path, opts);
  };
  const read = (extra = {}) =>
    githubOf({
      top: '',
      project: 'p',
      trackers: NO_TRACKERS,
      items: [],
      api,
      shownOf: () => SHOWN,
      identitiesOf: async () => addresses,
      ...extra
    });
  return {...base, read};
};
const viewOf = (collectedAt, extra = {}) => ({
  ...snapshotWith({7: {state: 'open', title: 'A fix', author: 'ann'}}),
  collectedAt,
  ...extra
});

test('with no checkout, the stored view is shown with what others recorded, and no forge asked', async t => {
  const {read, writes} = elsewhere(
    {github: viewOf('2026-11-16T10:00:00Z')},
    {runs: [recorded([newPr(7, 'A fix')])]}
  );
  const result = await read();
  t.equal(result.repo, 'o/r');
  t.equal(result.stored, true);
  t.equal(result.snapshot.collectedAt, '2026-11-16T10:00:00Z');
  t.matchString(result.brief, /movement since 2026-11-15 09:00\n.*new PR #7/);
  t.deepEqual(result.filed, ['GitHub: o/r #7 A fix.']);
  t.deepEqual(result.shown, {month: MONTH, lines: 1});
  t.equal(result.problem, undefined);
  t.notOk(
    writes.some(w => w.includes('/data/')),
    'the baseline and the runs stay as they were'
  );
});

test("with no checkout, the newest of the forges' stored views", async t => {
  const {read} = elsewhere({
    github: viewOf('2026-10-01T00:00:00Z'),
    gitlab: viewOf('2026-11-01T00:00:00Z', {repo: 'g/r', host: 'git.example.com'})
  });
  const result = await read({shownOf: () => ({...SHOWN, month: '2099-01'})});
  t.deepEqual([result.forge, result.repo, result.host], ['gitlab', 'g/r', 'git.example.com']);
});

test('with no checkout and nothing stored, a project on a forge is said never read', async t => {
  t.equal(await elsewhere({}).read(), null, 'a project with no repository has no such line');
  t.equal(await elsewhere({}, {addresses: ['git.example.com/o/r']}).read(), null);
  t.deepEqual(await elsewhere({}, {addresses: ['notes', 'github.com/o/r']}).read(), {
    problem:
      'GitHub o/r has no stored threads: /pickup in a checkout of it reads them and stores them.'
  });
});

test('with no checkout, an unread queue files nothing and leaves the records for the next /pickup', async t => {
  const {read, writes} = elsewhere(
    {github: viewOf('2026-11-16T10:00:00Z')},
    {runs: [recorded([newPr(7, 'A fix')])]}
  );
  const result = await read({items: null});
  t.equal(result.repo, 'o/r');
  t.deepEqual([result.filed, result.shown, writes], [[], undefined, []]);
});

test("a collaborator's new thread files where the tracker says, a stranger's into the Inbox", async t => {
  const {api, bodies} = fakeApi();
  const events = [
    {...event, association: 'COLLABORATOR'},
    {kind: 'issue.new', repo: 'o/r', number: 2, title: 'Odd', url: 'u2', association: 'NONE'}
  ];
  const result = await githubOf({
    project: 'p',
    trackers: NO_TRACKERS,
    items: [],
    api,
    prepared: preparedOf({events})
  });
  t.deepEqual(result.filed, ['GitHub: o/r #1 New.', 'GitHub: o/r #2 Odd.']);
  t.equal(bodies['/notes/projects/p/queue/github-o-r-1-new.md']?.frontmatter?.section, 'active');
  t.equal(bodies['/notes/projects/p/queue/github-o-r-2-odd.md']?.frontmatter?.section, 'inbox');
});

test('a filing that fails keeps the fresh view, says so, and advances nothing', async t => {
  const {api, writes} = fakeApi({fail: '/notes/projects/p/queue/github'});
  const result = await githubOf({
    project: 'p',
    trackers: NO_TRACKERS,
    items: [],
    api,
    prepared: preparedOf()
  });
  t.ok(!writes.some(w => w.includes('github.json') || w.includes('github-runs')));
  t.deepEqual(result.filed, []);
  t.matchString(
    result.problem,
    /^Filing github o\/r#1 failed: .*The GitHub baseline did not advance\.$/
  );
  t.equal(result.repo, 'o/r');
  t.equal(result.stored, undefined);
});

test('an unread queue files nothing and advances nothing, since a filing could overwrite an item', async t => {
  const {api, writes} = fakeApi();
  const result = await githubOf({
    project: 'p',
    trackers: NO_TRACKERS,
    items: null,
    api,
    prepared: preparedOf()
  });
  t.deepEqual(writes, []);
  t.matchString(result.problem, /not filed, since the queue is unread/);
});

test('a thread the tracker takes no intake from is not filed, and the baseline advances', async t => {
  const {api, writes} = fakeApi();
  const trackers = {trackers: [{kind: 'github', role: 'secondary', intake: 'none'}]};
  const result = await githubOf({project: 'p', trackers, items: [], api, prepared: preparedOf()});
  t.deepEqual(writes, [
    'PUT /data/projects/p/data/github.json',
    'POST /data/projects/p/data/github-runs/2026-11.jsonl'
  ]);
  t.deepEqual(result.filed, []);
});

test("a CI read that failed passes its reason on, and the other parts' failures do not", async t => {
  const {api} = fakeApi();
  const errors = [
    {where: 'releases', status: 502, message: 'Bad Gateway'},
    {where: 'ci', status: null, message: 'no run found on main for .github/workflows/t.yml'}
  ];
  const snapshot = {repo: 'o/r', ci: null, items: {}};
  const read = async extra =>
    githubOf({
      project: 'p',
      trackers: NO_TRACKERS,
      items: [],
      api,
      prepared: preparedOf({snapshot, ...extra})
    });
  t.equal((await read({errors})).ciError, errors[1].message);
  t.equal(
    (await read({errors})).problem,
    'Not read whole from GitHub: the releases (Bad Gateway). What was stored before stands in for the rest.'
  );
  const cut = {where: 'issues:open', status: null, message: 'only the first 5,000 were read'};
  t.matchString(
    (await read({errors: [cut]})).problem,
    /^Not read whole from GitHub: the open threads \(only the first 5,000 were read\)\./
  );
  const comments = {where: 'comments:#5', status: 502, message: 'Bad Gateway'};
  t.equal((await read({errors: [comments]})).problem, undefined, "an item's comments are no part");
  t.equal((await read({errors: errors.slice(0, 1)})).ciError, undefined);
});

test('GitHub refusing the repository falls back to the stored view, with a line', async t => {
  const {api, writes} = fakeApi();
  const prepared = preparedOf({error: {message: 'renamed'}});
  const result = await githubOf({project: 'p', trackers: NO_TRACKERS, items: [], api, prepared});
  t.equal(result.problem, 'GitHub answered: renamed');
  t.equal(result.stored, true);
  t.equal(result.snapshot.collectedAt, STORED.collectedAt);
  t.deepEqual(writes, [], 'nothing filed or committed');
});

test('threads filed together resolve and read the queue once, and none takes the name of another', async t => {
  const {api, writes, bodies} = fakeApi();
  const events = [2, 3, 4].map(number => ({...event, number, title: 'Same words'}));
  const result = await githubOf({
    project: 'p',
    trackers: NO_TRACKERS,
    items: [],
    api,
    prepared: preparedOf({events})
  });
  t.equal(result.problem, undefined);
  const at = n => `/notes/projects/p/queue/github-o-r-${n}-same-words.md`;
  t.deepEqual(writes.slice(0, 5), [
    'POST /resolve',
    'POST /notes/query',
    ...[2, 3, 4].map(n => `PUT ${at(n)}`)
  ]);
  t.deepEqual(
    [2, 3, 4].map(n => bodies[at(n)].frontmatter.sequence_key),
    [1, 2, 3]
  );
});

test('a prepared collection is not used once another has moved the baseline it was compared with', async t => {
  const moved = {...STORED, collectedAt: '2026-11-17T09:59:00.000Z'};
  for (const [what, options] of [
    ['moved', {stored: moved}],
    ['gone', {stored: null}],
    ['unread', {fail: '/data/projects/p/data/github.json'}]
  ]) {
    const {api, writes} = fakeApi(options);
    const context = {project: 'p', trackers: NO_TRACKERS, items: [], api};
    // With no checkout given, a collection made now finds no forge.
    t.equal(await githubOf({...context, prepared: preparedOf()}), null, what);
    t.deepEqual(writes, [], `${what}: nothing filed or stored`);
  }
});

test('a run not stored after the baseline moved is said as that', async t => {
  const {api, writes} = fakeApi({fail: '/data/projects/p/data/github-runs'});
  const result = await githubOf({
    project: 'p',
    trackers: NO_TRACKERS,
    items: [],
    api,
    prepared: preparedOf()
  });
  t.ok(writes.includes('PUT /data/projects/p/data/github.json'), 'the baseline was written');
  t.equal(
    result.problem,
    "What moved on GitHub could not be stored, so another machine's /pickup may not show it."
  );

  const refused = fakeApi();
  const unmoved = await githubOf({
    project: 'p',
    trackers: NO_TRACKERS,
    items: [],
    api: async (path, opts = {}) =>
      opts.method === 'PUT' && path.startsWith('/data/')
        ? {status: 500, text: '{}'}
        : refused.api(path, opts),
    prepared: preparedOf()
  });
  t.equal(unmoved.problem, 'The GitHub baseline did not advance.');
  t.notOk(
    refused.writes.some(w => w.includes('github-runs')),
    'and no run is stored of what the next one finds again'
  );
});

const ghStub = answers => async args => answers[args.join(' ')] ?? {code: 1, out: '', err: 'no'};

test('gh missing or signed out: a line naming the fix, beside the stored view', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@github.com:o/r.git');
    const missing = ghStub({
      'auth status --hostname github.com': {code: null, out: '', err: 'x', missing: true}
    });
    let result = await githubOf({
      top,
      project: 'p',
      trackers: NO_TRACKERS,
      items: [],
      api: fakeApi().api,
      gh: missing
    });
    t.equal(
      result.problem,
      'GitHub was not read: the gh command is not installed on this machine.'
    );
    t.equal(result.stored, true);
    const signedOut = ghStub({
      'auth status --hostname github.com': {code: 1, out: '', err: 'not logged in'}
    });
    result = await githubOf({
      top,
      project: 'p',
      trackers: NO_TRACKERS,
      items: [],
      api: fakeApi().api,
      gh: signedOut
    });
    t.equal(result.problem, 'gh has no valid login on this machine: run `gh auth login`.');
    result = await githubOf({
      top,
      project: 'p',
      trackers: NO_TRACKERS,
      items: [],
      api: fakeApi({stored: null}).api,
      gh: signedOut
    });
    t.equal(result.repo, undefined, 'no stored view either: the line alone');
  } finally {
    removeAll(dir);
  }
});

// What a checkout with this origin is told where `gh` is missing: only a GitHub remote asks for it.
const toldAt = async (origin, configure = () => {}) => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), origin);
    configure(top);
    const none = ghStub({});
    const result = await githubOf({
      top,
      project: 'p',
      trackers: NO_TRACKERS,
      items: [],
      api: fakeApi({stored: null}).api,
      gh: ghStub({
        'auth status --hostname github.com': {code: null, out: '', err: 'x', missing: true}
      }),
      glab: none,
      gt: none,
      env: hookEnv(dir, null)
    });
    return result?.problem;
  } finally {
    removeAll(dir);
  }
};
const GH_MISSING = 'GitHub was not read: the gh command is not installed on this machine.';

test("an origin in git's short form, or on GitHub's host for port 443, is read as the forge it leads to", async t => {
  const shorten = top => git(top, 'config', 'url.https://github.com/.insteadOf', 'gh:');
  t.equal(await toldAt('gh:o/r', shorten), GH_MISSING);
  t.equal(await toldAt('ssh://git@ssh.github.com:443/o/r.git'), GH_MISSING);
  t.equal(await toldAt('/srv/git/r.git'), undefined, 'a path on this machine has no forge');
});

if (process.platform !== 'win32') {
  test('an origin on an SSH alias is read as the forge it stands for, its path as written', async t => {
    const dir = scratch();
    const {PATH} = process.env;
    try {
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      writeProgram(
        join(bin, 'ssh'),
        '#!/bin/sh\n[ "$1" = -G ] && [ "$2" = github-work ] && echo "hostname github.com"\n'
      );
      process.env.PATH = `${bin}${delimiter}${PATH}`;
      const asked = [];
      const gh = async args => {
        asked.push(args.join(' '));
        return {code: 0, out: '{"login":"me"}', err: ''};
      };
      await githubOf({
        top: makeRepo(join(dir, 'r'), 'git@github-work:Owner/Repo.git'),
        project: 'p',
        trackers: NO_TRACKERS,
        items: [],
        api: fakeApi().api,
        gh
      });
      t.ok(asked.includes('api --hostname github.com repos/Owner/Repo'), asked.join('\n'));
    } finally {
      process.env.PATH = PATH;
      removeAll(dir);
    }
  });
}

test('the sign-in, the opt-in, and the baseline are asked for together', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@github.com:o/r.git');
    const asked = [];
    const base = fakeApi().api;
    const api = (path, opts) => (asked.push(path), base(path, opts));
    const seen = [];
    const gh = async args => {
      if (args[0] === 'auth')
        seen.push(
          await waitFor(
            () =>
              asked.includes('/notes/query') && asked.includes('/data/projects/p/data/github.json'),
            500
          )
        );
      return {code: 1, out: '', err: 'not logged in'};
    };
    const result = await githubOf({top, project: 'p', trackers: NO_TRACKERS, items: [], api, gh});
    t.deepEqual(seen, [true], 'while the CLI still answers');
    t.equal(result.problem, 'gh has no valid login on this machine: run `gh auth login`.');
  } finally {
    removeAll(dir);
  }
});

test("a CLI's sign-in is asked about once a collection, by whatever needs it", async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@git.example.com:org/app.git');
    const context = {top, project: 'p', trackers: NO_TRACKERS, items: [], api: fakeApi().api};
    const env = hookEnv(dir, null);
    const asked = [];
    const cli = (name, answer) => async args => {
      asked.push([name, ...args].join(' '));
      return answer(args);
    };
    const no = () => ({code: 1, out: '', err: 'no'});
    const accounts = JSON.stringify([{host: 'https://git.example.com', active: true}]);
    const gt = cli('gt', args => {
      if (args[0] === 'auth')
        return {code: 0, out: args.includes('--json') ? accounts : '', err: ''};
      return args.at(-1).endsWith('/user')
        ? {code: 0, out: '{"login":"me"}', err: ''}
        : {code: 1, out: '{"message":"gone"}', err: 'HTTP 500'};
    });
    await githubOf({...context, gh: cli('gh', no), glab: cli('glab', no), gt, env});
    const signIns = asked.filter(line => / auth status/.test(line));
    t.deepEqual(signIns, [
      'gh auth status --hostname git.example.com',
      'glab auth status --hostname git.example.com',
      'gt auth status --json host,active',
      'gt auth status --host https://git.example.com'
    ]);
  } finally {
    removeAll(dir);
  }
});

test('a checkout with no GitHub remote has no GitHub part', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), null);
    const result = await githubOf({
      top,
      project: 'p',
      trackers: NO_TRACKERS,
      items: [],
      api: fakeApi().api,
      gh: ghStub({})
    });
    t.equal(result, null);
  } finally {
    removeAll(dir);
  }
});

test('a private repository no admin opted in is not read, and a line says how an admin opts it in', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@github.com:o/r.git');
    const gh = ghStub({
      'auth status --hostname github.com': {code: 0, out: '', err: ''},
      'api --hostname github.com user': {code: 0, out: '{"login":"me"}', err: ''},
      'api --hostname github.com repos/o/r': {
        code: 0,
        out: '{"full_name":"o/r","private":true,"default_branch":"main"}',
        err: ''
      }
    });
    const result = await githubOf({
      top,
      project: 'p',
      trackers: NO_TRACKERS,
      items: [],
      api: fakeApi().api,
      gh
    });
    t.deepEqual(result, {problem: privateLine('o/r', 'p')});
    t.matchString(
      result.problem,
      /To have it read, an admin lists github\.com\/o\/r under private_repositories: in projects\/p\/_admin\/settings\.md/
    );
    const prepared = await githubOf({
      project: 'p',
      trackers: NO_TRACKERS,
      items: [],
      api: fakeApi().api,
      prepared: {project: 'p', skipped: true, private: 'o/r'}
    });
    t.deepEqual(
      prepared,
      {problem: privateLine('o/r', 'p')},
      'a collection made ahead says the same'
    );
  } finally {
    removeAll(dir);
  }
});

/** A stand-in for glab on one GitLab project, `group/shop`, with every list empty but `lists`. */
const glabFor = (about, {auth = {code: 0, out: '', err: ''}, lists = {}} = {}) => {
  const calls = [];
  const glab = async args => {
    calls.push(args.join(' '));
    if (args[0] === 'auth') return auth;
    const route = args.at(-1);
    if (route === 'user') return {code: 0, out: '{"username":"me"}', err: ''};
    if (route === `projects/${encodeURIComponent('group/shop')}`)
      return {code: 0, out: JSON.stringify(about), err: ''};
    const list = lists[/^projects\/7\/(\w+)/.exec(route)?.[1]] ?? [];
    return {code: 0, out: JSON.stringify(list), err: ''};
  };
  return {glab, calls};
};
const SHOP = {
  id: 7,
  path_with_namespace: 'group/shop',
  visibility: 'public',
  star_count: 0,
  forks_count: 0,
  defaultBranch: 'main',
  web_url: 'https://gitlab.com/group/shop'
};
const noGitlabBaseline =
  base =>
  async (path, opts = {}) =>
    path.endsWith('/gitlab.json') && (opts.method ?? 'GET') === 'GET'
      ? {status: 404, text: '{}'}
      : base(path, opts);

test('a collection prepared against the stored baseline, or against none, is used with no second one', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@gitlab.com:group/shop.git');
    const context = {top, project: 'p', trackers: NO_TRACKERS};
    for (const [stored, comparedWith] of [
      [{status: 404, text: '{}'}, null],
      [{status: 200, text: JSON.stringify({...STORED, repo: 'group/shop'})}, STORED.collectedAt]
    ]) {
      const base = fakeApi().api;
      const api = async (path, opts = {}) =>
        path.endsWith('/gitlab.json') && !opts.method ? stored : base(path, opts);
      const {glab} = glabFor(SHOP);
      const made = await collectCheckout({...context, api, gh: ghStub({}), glab});
      t.equal(made.comparedWith, comparedWith);
      const unasked = glabFor(SHOP);
      const prepared = JSON.parse(JSON.stringify({project: 'p', ...made}));
      const result = await githubOf({
        ...context,
        items: [],
        api,
        prepared,
        gh: ghStub({}),
        glab: unasked.glab
      });
      t.deepEqual([result.repo, result.problem], ['group/shop', undefined]);
      t.deepEqual(unasked.calls, [], 'glab is not asked again');
    }
  } finally {
    removeAll(dir);
  }
});

test("a GitLab checkout is read through glab, and its baseline kept as GitLab's", async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@gitlab.com:group/shop.git');
    const {api, writes} = fakeApi();
    const {glab, calls} = glabFor(SHOP);
    const result = await githubOf({
      top,
      project: 'p',
      trackers: NO_TRACKERS,
      items: [],
      api: noGitlabBaseline(api),
      gh: ghStub({}),
      glab
    });
    t.deepEqual(
      [result.forge, result.repo, result.firstRun, result.problem],
      ['gitlab', 'group/shop', true, undefined]
    );
    t.ok(writes.includes('PUT /data/projects/p/data/gitlab.json'));
    t.notOk(
      writes.some(w => w.includes('github')),
      "nothing is written as GitHub's"
    );
    t.ok(calls.every(c => c.includes('--hostname gitlab.com')));
  } finally {
    removeAll(dir);
  }
});

test('glab missing or signed out, and a self-managed host: a line naming the fix', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@gitlab.com:group/shop.git');
    const run = (glab, trackers = NO_TRACKERS, at = top) =>
      githubOf({
        top: at,
        project: 'p',
        trackers,
        items: [],
        api: fakeApi().api,
        gh: ghStub({}),
        glab,
        gt: async () => ({code: 1, out: '', err: ''}),
        env: {XDG_STATE_HOME: join(dir, 'state')}
      });
    let result = await run(
      glabFor(SHOP, {auth: {code: null, out: '', err: 'x', missing: true}}).glab
    );
    t.equal(
      result.problem,
      'GitLab was not read: the glab command is not installed on this machine.'
    );
    result = await run(glabFor(SHOP, {auth: {code: 1, out: '', err: 'no'}}).glab);
    t.equal(result.problem, 'glab has no valid login on this machine: run `glab auth login`.');
    const HOST = 'gitlab.example.com';
    const self = makeRepo(join(dir, 's'), `git@${HOST}:group/shop.git`);
    const declared = {trackers: [{kind: 'gitlab', ref: 'group/shop', host: HOST}]};
    result = await run(glabFor(SHOP, {auth: {code: 1, out: '', err: 'no'}}).glab, declared, self);
    t.equal(
      result.problem,
      `glab has no valid login for ${HOST} on this machine: run \`glab auth login --hostname ${HOST}\`.`
    );
    t.equal(
      (await run(glabFor(SHOP).glab, NO_TRACKERS, self)).forge,
      'gitlab',
      "the person's glab login places the host"
    );
    t.equal(
      await run(glabFor(SHOP, {auth: {code: 1, out: '', err: 'no'}}).glab, NO_TRACKERS, self),
      null,
      'a host neither declared nor signed in to is no forge'
    );
  } finally {
    removeAll(dir);
  }
});

test('a collection past the cap says so and names /pc collect; no cap waits it out', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@gitlab.com:group/shop.git');
    const {glab} = glabFor(SHOP);
    const slow = async args => (await new Promise(r => setTimeout(r, 30)), glab(args));
    const run = capMs =>
      githubOf({
        top,
        project: 'p',
        trackers: NO_TRACKERS,
        items: [],
        api: noGitlabBaseline(fakeApi().api),
        gh: ghStub({}),
        glab: slow,
        capMs
      });
    const stopped = await run(50);
    t.matchString(
      stopped.problem,
      /^GitLab could not be read in the 30 seconds \/pickup waits\. Run `\/pc collect` once: it reads with no time limit/
    );
    const waited = await run(Infinity);
    t.deepEqual([waited.forge, waited.problem], ['gitlab', undefined]);
  } finally {
    removeAll(dir);
  }
});

test("/pc collect's fresh run reads the open lists whole over a stored baseline", async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@gitlab.com:group/shop.git');
    const stored = {
      repo: 'group/shop',
      forge: 'gitlab',
      collectedAt: '2026-12-01T00:00:00.000Z',
      window: {openReadAt: '2026-10-01T00:00:00.000Z'},
      meta: {},
      items: {9: {state: 'open', title: 'Deleted', updatedAt: '2026-10-01T00:00:00Z'}}
    };
    const base = fakeApi().api;
    const api = async (path, opts = {}) =>
      path.endsWith('/gitlab.json') && (opts.method ?? 'GET') === 'GET'
        ? {status: 200, text: JSON.stringify(stored)}
        : base(path, opts);
    const run = async fresh => {
      const {glab, calls} = glabFor(SHOP);
      const result = await githubOf({
        top,
        project: 'p',
        trackers: NO_TRACKERS,
        items: [],
        api,
        gh: ghStub({}),
        glab,
        fresh
      });
      return {result, opened: calls.some(c => c.includes('state=opened'))};
    };
    const lean = await run(false);
    t.deepEqual([lean.opened, Boolean(lean.result.snapshot.items[9])], [false, true]);
    const fresh = await run(true);
    t.deepEqual([fresh.opened, fresh.result.snapshot.items[9]], [true, undefined]);
  } finally {
    removeAll(dir);
  }
});

test('a private_repositories setting in an ordinary note opens nothing, since any key can write it', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@gitlab.com:group/shop.git');
    const base = noGitlabBaseline(fakeApi().api);
    const api = async (path, opts = {}) =>
      path === '/notes/query' && opts.body?.folder === 'program-clerk'
        ? {
            status: 200,
            text: JSON.stringify({
              items: [
                {
                  path: 'program-clerk/settings.md',
                  frontmatter: {private_repositories: 'read'}
                }
              ]
            })
          }
        : base(path, opts);
    const result = await githubOf({
      top,
      project: 'p',
      trackers: NO_TRACKERS,
      items: [],
      api,
      gh: ghStub({}),
      glab: glabFor({...SHOP, visibility: 'private'}).glab
    });
    t.deepEqual(result, {problem: privateLine('group/shop', 'p', 'gitlab')});
  } finally {
    removeAll(dir);
  }
});

// The project's `_admin/settings.md`, the one note only an admin writes, answering `answer`.
const adminSettings =
  (base, answer) =>
  async (path, opts = {}) =>
    path === '/notes/query' && opts.body?.folder === 'projects/p/_admin'
      ? answer
      : base(path, opts);
const listing = list => ({
  status: 200,
  text: JSON.stringify({
    items: [{path: 'projects/p/_admin/settings.md', frontmatter: {private_repositories: list}}]
  })
});
const PRIVATE_SHOP = {...SHOP, visibility: 'private'};

const shopOf = async ({
  trackers = NO_TRACKERS,
  admin = null,
  about = PRIVATE_SHOP,
  lists = {},
  stored = {status: 404, text: '{}'}
} = {}) => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@gitlab.com:group/shop.git');
    const {api, writes} = fakeApi();
    const bodies = [];
    const base = async (path, opts = {}) => {
      if (typeof opts.body === 'string') bodies.push(opts.body);
      return path.endsWith('/gitlab.json') && !opts.method ? stored : api(path, opts);
    };
    const result = await githubOf({
      top,
      project: 'p',
      trackers,
      items: [],
      api: admin === null ? base : adminSettings(base, admin),
      gh: ghStub({}),
      glab: glabFor(about, {lists}).glab
    });
    return {
      result,
      collected: writes.includes('PUT /data/projects/p/data/gitlab.json'),
      bodies
    };
  } finally {
    removeAll(dir);
  }
};

test("a private repository a tracker entry names is not read without an admin's list, since any key can write the entry", async t => {
  const {result, collected} = await shopOf({
    trackers: {trackers: [{kind: 'gitlab', ref: 'group/shop'}]}
  });
  t.deepEqual(result, {problem: privateLine('group/shop', 'p', 'gitlab')});
  t.notOk(collected);
});

test("a private repository the project's _admin settings list is read, by its address in any form", async t => {
  for (const listed of ['gitlab.com/group/shop', 'https://GitLab.com/group/shop.git']) {
    const {result, collected} = await shopOf({admin: listing([listed])});
    t.deepEqual([result.forge, result.repo, result.problem], ['gitlab', 'group/shop', undefined]);
    t.ok(collected, listed);
  }
  const other = await shopOf({admin: listing(['gitlab.com/group/other'])});
  t.deepEqual(other.result, {problem: privateLine('group/shop', 'p', 'gitlab')}, 'another listed');
  const notList = await shopOf({admin: listing('gitlab.com/group/shop')});
  t.deepEqual(notList.result, {problem: privateLine('group/shop', 'p', 'gitlab')}, 'not a list');
});

test('an _admin settings read that fails is said for a private repository, and a public one is read anyway', async t => {
  const broken = {status: 500, text: '{"code":"broken"}'};
  const {result, collected} = await shopOf({admin: broken});
  t.notOk(collected);
  t.matchString(
    result.problem,
    /^GitLab group\/shop is private, and projects\/p\/_admin\/settings\.md, where an admin opts it in, could not be read just now \(.+\), so \/pickup reads nothing from it this time\.$/
  );
  t.equal(result.repo, undefined, 'with nothing stored, the line alone');

  const stored = {
    status: 200,
    text: JSON.stringify({
      ...snapshotWith({7: {state: 'open', title: 'A fix', author: 'ann'}}),
      repo: 'group/shop',
      collectedAt: STORED.collectedAt
    })
  };
  const kept = (await shopOf({admin: broken, stored})).result;
  t.equal(kept.problem, result.problem);
  t.deepEqual([kept.stored, kept.repo, kept.forge], [true, 'group/shop', 'gitlab']);
  const {result: out} = await shopOf({admin: listing([]), stored});
  t.deepEqual(out, {problem: privateLine('group/shop', 'p', 'gitlab')}, 'read, and not opted in');

  const open = await shopOf({admin: broken, about: SHOP});
  t.deepEqual([open.result.repo, open.result.problem], ['group/shop', undefined]);
  t.ok(open.collected);
});

test('what a public project shows to its own people alone is said by count and page, and kept in no note', async t => {
  const lists = {
    issues: [
      {
        iid: 6,
        title: 'Leaked token',
        state: 'opened',
        confidential: true,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z'
      }
    ]
  };
  const {result, collected, bodies} = await shopOf({about: SHOP, lists});
  t.equal(
    result.problem,
    "GitLab group/shop shows 1 confidential issue to its own people alone, so /pickup keeps nothing of it: see https://gitlab.com/group/shop. To share that with the whole account, an admin lists gitlab.com/group/shop under private_repositories: in projects/p/_admin/settings.md, in the app or by accepting an agent's proposal; the README shows the note."
  );
  t.ok(collected);
  t.notOk(bodies.some(body => /Leaked|confidential|withheld/.test(body)));
  const unread = await shopOf({about: SHOP, lists, admin: {status: 500, text: '{}'}});
  t.matchString(
    unread.result.problem,
    /: see https:\/\/gitlab\.com\/group\/shop\. Whether an admin opted it in could not be read just now \(.+\)\.$/
  );
  const open = await shopOf({about: SHOP, lists, admin: listing(['gitlab.com/group/shop'])});
  t.deepEqual(
    [open.result.problem, open.bodies.some(b => b.includes('Leaked'))],
    [undefined, true]
  );
});

/** What `takePrepared` answers for `prepared`, and whether the file was gone after. */
const taken = async (prepared, options = {}) => {
  const dir = scratch();
  try {
    if (prepared !== null) writeFileSync(join(dir, 's.json'), JSON.stringify(prepared));
    const took = await takePrepared('s', 'p', {dir, ...options});
    return {took, gone: !existsSync(join(dir, 's.json'))};
  } finally {
    removeAll(dir);
  }
};

test('a collection is taken once, whole, and only when it is fresh, this project’s, and good', async t => {
  const later = () => Date.now() + 3_600_000;
  for (const [what, prepared, options, expected] of [
    ['nothing prepared', null, {}, null],
    ['taken whole', preparedOf(), {}, preparedOf()],
    ['a skip is an answer', {project: 'p', skipped: true}, {}, {project: 'p', skipped: true}],
    ['an old one', preparedOf(), {now: later}, null],
    ['another project’s', {...preparedOf(), project: 'q'}, {}, null],
    ['one GitHub refused', preparedOf({error: {message: 'no'}}), {}, null],
    ['one gh could not make', {project: 'p', problem: 'signed-out'}, {}, null]
  ]) {
    t.deepEqual(await taken(prepared, options), {took: expected, gone: true}, what);
  }
});

test('a prepared collection that ran out of time is kept, so /pickup says so with no second wait', async t => {
  const home = scratch();
  const server = await fakeServer({
    'GET /data/*': {status: 404, body: {code: 'notFound'}}
  });
  try {
    const env = hookEnv(home, server.base);
    const cwd = makeRepo(join(home, 'busy'), 'git@github.com:example/busy.git');
    const asked = [];
    const gh = async args => {
      asked.push(args.join(' '));
      if (args[0] === 'auth') return {code: 0, out: '', err: ''};
      if (args.at(-1) === 'user') return {code: 0, out: '{"login":"me"}', err: ''};
      await new Promise(resolve => setTimeout(resolve, 60));
      return {code: 1, out: '', err: 'stopped'};
    };
    await prepareCollection({cwd, session: 's', env, gh, capMs: 20});
    asked.length = 0;
    const prepared = await takePrepared('s', 'busy', {dir: preparedDir(env)});
    t.deepEqual(prepared, {project: 'busy', stopped: true, kind: 'github'});
    const result = await githubOf({
      top: cwd,
      project: 'busy',
      trackers: NO_TRACKERS,
      items: [],
      api: fakeApi({stored: null}).api,
      prepared,
      gh
    });
    t.matchString(result.problem, /^GitHub could not be read in the 30 seconds \/pickup waits/);
    t.deepEqual(asked, []);
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('a brief waits for a running collection and takes it; a pid past the cap or dead means none', async t => {
  const dir = scratch();
  try {
    writeFileSync(join(dir, 's.pid'), '4242');
    let checks = 0;
    const alive = pid => {
      t.equal(pid, 4242);
      if (++checks < 3) return true;
      writeFileSync(join(dir, 's.json'), JSON.stringify(preparedOf()));
      return false;
    };
    t.deepEqual(await takePrepared('s', 'p', {dir, alive}), preparedOf());
    t.equal(checks, 3);
    let clock = Date.now();
    const now = () => (clock += 20_000);
    t.equal(await takePrepared('s', 'p', {dir, alive: () => true, now}), null, 'past the cap');
    t.equal(await takePrepared('s', 'p', {dir, alive: () => false}), null, 'died writing nothing');
  } finally {
    removeAll(dir);
  }
});

test('preparing writes one whole collection under the session, and clears what old sessions left', async t => {
  const home = scratch();
  const server = await fakeServer();
  try {
    const env = hookEnv(home, server.base);
    const dir = join(env.XDG_CACHE_HOME, 'program-clerk', 'pickup');
    mkdirSync(dir, {recursive: true});
    writeFileSync(join(dir, 'old.json'), '{}');
    writeFileSync(join(dir, 'recent.json'), '{}');
    const twoDaysAgo = new Date(Date.now() - 48 * 3_600_000);
    utimesSync(join(dir, 'old.json'), twoDaysAgo, twoDaysAgo);
    const repo = makeRepo(join(home, 'p'), null);
    await prepareCollection({cwd: repo, session: 's', env});
    t.deepEqual(readdirSync(dir).sort(), ['recent.json', 's.json']);
    t.deepEqual(JSON.parse(readFileSync(join(dir, 's.json'), 'utf8')), {
      project: 'p',
      skipped: true
    });
    t.deepEqual(
      server.requests.map(r => `${r.method} ${r.path}`),
      ['POST /notes/query'],
      'it only reads: no filing, no commit'
    );
  } finally {
    await server.close();
    removeAll(home);
  }
});

// An account's projects: two with notes, and one known by its address alone.
const projectRoutes = {
  'GET /notes/projects/': {
    body: {files: ['acme-billing-service/', 'project42/', 'stream-json/', '_about.md']}
  },
  'GET /projects/addresses': {
    body: {count: 1, items: [{identity: 'github.com/example/fresh', name: 'fresh'}]}
  },
  'POST /system/resume-project': ({url}) => {
    const name = url.searchParams.get('project');
    const state = projectState(name);
    return {body: {...state, project: {...state.project, found: name === 'project42'}}};
  }
};

const pickupIn = async (folder, project, routes = projectRoutes) => {
  const home = scratch();
  const cwd = join(home, folder);
  mkdirSync(cwd);
  const server = await fakeServer(routes);
  try {
    const answer = await digestRun({
      cwd,
      project,
      env: hookEnv(home, server.base),
      outageMs: 0
    }).then(
      ({digest}) => ({digest}),
      error => ({message: error.message})
    );
    const writes = server.requests.filter(
      r => r.method !== 'GET' && !/^\/(?:system\/resume-project|notes\/query)$/.test(r.path)
    );
    return {...answer, writes};
  } finally {
    await server.close();
    removeAll(home);
  }
};

test('/pickup with a name is for a project the account has: another name stops, with the close ones', async t => {
  let r = await pickupIn('srv', 'project42');
  t.ok(r.digest?.startsWith('# project42\n'), 'in a folder with no git');

  r = await pickupIn('srv', 'projct42');
  t.equal(
    r.message,
    'This account has no project named "projct42". Check the name, and type `/pickup` again with the right one. Close names: project42.'
  );
  t.deepEqual(r.writes, [], 'and nothing is written');
  r = await pickupIn('srv', 'json');
  t.ok(r.message?.endsWith('Close names: stream-json.'), 'a name that shares a word');
  r = await pickupIn('srv', 'Billing');
  t.ok(r.message?.endsWith('Close names: acme-billing-service.'), 'a part of a longer name');
  r = await pickupIn('srv', 'projekt-42');
  t.ok(r.message?.endsWith('Close names: project42.'), 'a name spelled another way');
  r = await pickupIn('srv', 'zebra');
  t.ok(r.message?.endsWith('with the right one.'), 'none close: none named');

  r = await pickupIn('srv', 'fresh');
  t.ok(r.digest?.includes('holds nothing for this project yet'), 'known by its address, no notes');

  r = await pickupIn('srv', 'projct42', {
    ...projectRoutes,
    'GET /projects/addresses': {status: 500, body: {}}
  });
  t.matchString(r.message ?? '', /^Nothing was found for "projct42", and the account's projects/);
});

test('/pickup reads what upkeep the project owes, and says it', async t => {
  const learnings = 'GET /notes/projects/project42/learnings.md';
  const {digest} = await pickupIn('srv', 'project42', {
    ...projectRoutes,
    [learnings]: {body: '## One lesson\n\nWhat it says.\n'}
  });
  t.matchString(digest, /\n## Upkeep\n.*Retirement has not run here, .*`\/sweep retire`\./);
  const {digest: none} = await pickupIn('srv', 'project42');
  t.notOk(/## Upkeep|could not be read/.test(none), 'none due, and every read answered');
});

test("/pickup with no name outside a checkout takes the folder's name when a project has it, else asks for one", async t => {
  let r = await pickupIn('project42');
  t.ok(r.digest?.startsWith('# project42\n'), 'a deployed copy with no git');
  r = await pickupIn('project42-prod');
  t.equal(
    r.message,
    'This folder is not a checkout, and this account has no project named "project42-prod". To pick up a project here, type `/pickup` with its name. Close names: project42.'
  );
  t.deepEqual(r.writes, []);
});

test("/pickup with another project's name reads and writes nothing of this checkout's", async t => {
  const home = scratch();
  const cwd = makeRepo(join(home, 'here'));
  const server = await fakeServer({
    ...projectRoutes,
    'GET /data/*': {status: 404, body: {code: 'notFound'}},
    'PUT /data/*': {body: {}},
    'POST /data/*': {body: {}}
  });
  const calls = [];
  const gh = async args => {
    calls.push(args.join(' '));
    return {code: null, out: '', err: 'x', missing: true};
  };
  const pickup = project =>
    digestRun({cwd, project, env: hookEnv(home, server.base), gh, outageMs: 0});
  const writes = () =>
    server.requests.filter(r => r.path.startsWith('/data/') && r.method !== 'GET');
  try {
    const {digest} = await pickup('project42');
    t.ok(digest.startsWith('# project42\n'));
    t.deepEqual(calls, [], "this checkout's forge is not asked");
    t.deepEqual(writes(), [], "and nothing is stored under the other project's name");
    t.matchString(digest, /no checkout of project42 is here/, 'so it has no drift to report');
    t.equal(server.projects.size, 0);

    server.projects.set('github.com/example/here', 'here');
    t.ok((await pickup('here')).digest.startsWith('# here\n'));
    t.ok(calls.length > 0, "the checkout's own name is the plain /pickup");
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('/pickup shows what a log left open when the newest one was written by a session already running', async t => {
  const home = scratch();
  const cwd = makeRepo(join(home, 'shop'));
  const logs = 'projects/shop/data/sessions/logs';
  const [plan, code] = [`${logs}/plan.markdown`, `${logs}/code.markdown`];
  const row = (kind, holder, more) => JSON.stringify({kind, holder, ...more});
  const records = [
    row('log', 'h/plan', {at: '2026-12-01T10:00:00Z', title: 'shop: the plan', body: plan}),
    row('log', 'h/code', {at: '2026-12-01T11:00:00Z', title: 'shop: the code', body: code}),
    row('end', 'h/code', {started: '2026-11-30T23:00:00Z', ended: '2026-12-01T11:05:00Z'})
  ];
  const server = await fakeServer({
    ...projectRoutes,
    'POST /system/resume-project': {
      body: {
        project: {
          found: true,
          name: 'shop',
          logs: [
            {title: 'shop: the code', summary: '', at: '2026-12-01T11:00:00Z', dataPath: code}
          ],
          sessions: {recent: [], unlogged: []},
          handoffs: {open: [], returned: []},
          notices: [],
          changes: null,
          files: {}
        }
      }
    },
    'GET /data/projects/shop/data/sessions/2026-12.jsonl': {body: records.join('\n')},
    [`GET /data/${plan}`]: {body: '## Open\n\n- Is the price final?\n'},
    [`GET /data/${code}`]: {body: '## Open\n\n- Merge the branch.\n'}
  });
  server.projects.set('github.com/example/shop', 'shop');
  const gh = async () => ({code: null, out: '', err: 'x', missing: true});
  try {
    const {digest} = await digestRun({cwd, env: hookEnv(home, server.base), gh, outageMs: 0});
    t.ok(
      digest.includes(
        'From the last log:\n- Merge the branch.\nFrom "shop: the plan", written while that session ran:\n- Is the price final?'
      ),
      digest
    );
    t.notOk(digest.includes('The logs beside the last one could not be read'), digest);
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('a /pickup asks for each path once, and for all it needs while the forge is still read', async t => {
  const home = scratch();
  const cwd = makeRepo(join(home, 'here'));
  const base = 'projects/shop';
  const log = `${base}/data/sessions/logs/x.markdown`;
  const month = `${base}/data/sessions/2026-12.jsonl`;
  const at = '2026-12-20T11:00:00Z';
  const {project} = projectState('shop');
  const item = {
    path: `${base}/queue/a.md`,
    title: 'a',
    frontmatter: {section: 'backlog', blocked_by: 'projects/farm/queue/well.md'}
  };
  const server = await fakeServer({
    ...projectRoutes,
    'POST /system/resume-project': {
      body: {
        project: {...project, found: true, logs: [{title: 't', summary: 's', at, dataPath: log}]}
      }
    },
    'POST /notes/query': ({json}) => ({
      body: {items: json.folder === `${base}/queue` ? [item] : []}
    }),
    'POST /resolve': ({json}) => ({body: {items: json.wikilinks.map(filePath => ({filePath}))}}),
    [`GET /notes/${base}/plans/`]: {body: {files: ['order.md']}},
    [`GET /notes/${base}/plans/order.md`]: {body: 'Do a.\n'},
    [`GET /notes/${base}/learnings.md`]: {body: '## A lesson\n'},
    'GET /sections': ({url}) => {
      const isPlans = url.searchParams.get('filePrefix') === `${base}/plans/`;
      const items = isPlans ? [{filePath: `${base}/plans/order.md`}] : [];
      return {body: {items, total: items.length}};
    },
    'GET /data': ({url}) => ({
      body: {items: month.startsWith(url.searchParams.get('prefix')) ? [{path: month}] : []}
    }),
    [`GET /data/${month}`]: {
      body: JSON.stringify({kind: 'log', holder: 'h/x', at, title: 't', body: log})
    },
    [`GET /data/${log}`]: {body: '## Open\n\n- One.\n'}
  });
  server.projects.set('github.com/example/here', 'shop');
  const reads = () => server.requests.map(({method, url}) => `${method} ${url}`);
  const needed = [
    `GET /data/${log}`,
    `GET /data/${month}`,
    `GET /notes/${base}/plans/order.md`,
    'POST /resolve'
  ];
  const early = [];
  const gh = async () => {
    early.push(await waitFor(() => needed.every(read => reads().includes(read)), 1500));
    return {code: null, out: '', err: 'x', missing: true};
  };
  try {
    const {digest} = await digestRun({cwd, env: hookEnv(home, server.base), gh, outageMs: 0});
    t.deepEqual(early, [true], reads().join('\n'));
    t.ok(digest.includes('- One.') && digest.includes('1 waits for another item'), digest);
    const gets = reads().filter(read => read.startsWith('GET '));
    t.deepEqual(gets, [...new Set(gets)]);
    t.notOk(
      gets.some(read => read.includes('feedback.md') || /filePrefix=[^&]*plans/.test(read)),
      'nor what tells a cited decision, which only a retirement run needs'
    );
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('a read of the digest that fails is said, never taken for none', async t => {
  const home = scratch();
  const cwd = makeRepo(join(home, 'shop'), null);
  const log = 'projects/shop/data/sessions/logs/x.markdown';
  const broken = {status: 500, body: {code: 'broken'}};
  const {project} = projectState('shop');
  const logs = [{title: 't', summary: 's', at: '2026-12-01T11:00:00Z', dataPath: log}];
  const server = await fakeServer({
    'POST /system/resume-project': {body: {project: {...project, found: true, logs}}},
    'POST /notes/query': ({json}) => ({
      body: {
        items:
          json.folder === 'projects/shop/queue'
            ? [{path: 'projects/shop/queue/a.md', title: 'a', frontmatter: {section: 'backlog'}}]
            : []
      }
    }),
    'GET /system/notices': broken,
    'GET /leases': broken,
    'GET /rules/me': broken,
    'GET /rules/team': broken,
    'GET /projects/shop/rules': broken,
    [`GET /data/${log}`]: broken,
    'GET /notes/projects/shop/plans/': {body: {files: ['order.md', 'other.md']}},
    'GET /notes/projects/shop/plans/order.md': broken,
    'GET /notes/projects/shop/plans/other.md': broken
  });
  const pickup = async () =>
    (await digestRun({cwd, env: hookEnv(home, server.base), outageMs: 0})).digest;
  try {
    const digest = await pickup();
    for (const [what, route] of [
      ['The notices', '/system/notices'],
      ['Who holds the queue items', '/leases?prefix=item%3Ashop%2F'],
      ["The person's rules", '/rules/me'],
      ["The team's rules", '/rules/team'],
      ["The project's rules", '/projects/shop/rules'],
      ['The last log', `/data/${log}`],
      ['The plan', '/notes/projects/shop/plans/order.md'],
      ['The plan', '/notes/projects/shop/plans/other.md']
    ])
      t.ok(digest.includes(`${what} could not be read: 500 on GET ${route}`), `${what}: ${route}`);
    t.ok(digest.includes('Ready to start, by priority and order:\n- a\n'), digest);

    server.routes['GET /notes/projects/shop/plans/order.md'] = {body: 'Do a.\n'};
    t.ok((await pickup()).includes("Ready to start, in the plan's order:\n- a\n"), 'one was read');

    server.routes['GET /notes/projects/shop/plans/'] = broken;
    t.ok(
      (await pickup()).includes(
        'The plans could not be read: 500 on GET /notes/projects/shop/plans/'
      )
    );
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("/pickup lists what is ready to start, in the plan's order, with what waits left out", async t => {
  const home = scratch();
  const cwd = makeRepo(join(home, 'here'));
  const item = (name, blocked_by) => ({
    path: `projects/shop/queue/${name}.md`,
    title: name,
    frontmatter: {title: `Do the ${name}`, section: 'backlog', filed: '2026-11-01', blocked_by}
  });
  const open = 'projects/farm/queue/well.md';
  const held = [item('gutter', [open]), item('shed', ['projects/farm/queue/closed.md'])];
  const server = await fakeServer({
    ...projectRoutes,
    'POST /system/resume-project': {
      body: {
        project: {
          found: true,
          name: 'shop',
          logs: [],
          sessions: {recent: [], unlogged: []},
          handoffs: {open: [], returned: []},
          notices: [],
          changes: null,
          files: {}
        }
      }
    },
    'POST /notes/query': ({json}) => ({
      body: {
        items: json.folder === 'projects/shop/queue' ? [...held, item('roof'), item('yard')] : []
      }
    }),
    'POST /resolve': ({json}) => ({
      body: {items: json.wikilinks.map(link => ({filePath: link === open ? open : null}))}
    }),
    'GET /leases': {
      body: {items: [{resource: 'item:shop/yard.md', holder: 'h/abc12345'}]}
    },
    'GET /notes/projects/shop/plans/': {body: {files: ['order.md', 'archive/']}},
    'GET /notes/projects/shop/plans/order.md': {
      body: '---\ncreated: 2026-12-01\n---\n## Arcs, in order\n\nDo the gutter, do the roof, do the shed.\n'
    }
  });
  server.projects.set('github.com/example/here', 'shop');
  const gh = async () => ({code: null, out: '', err: 'x', missing: true});
  const pickup = async () =>
    (await digestRun({cwd, env: hookEnv(home, server.base), gh, outageMs: 0})).digest;
  try {
    const digest = await pickup();
    t.ok(
      digest.includes(
        "Backlog: 4 items, the plan orders them; 1 waits for another item.\nReady to start, in the plan's order:\n- Do the roof\n- Do the shed\n"
      ),
      digest
    );
    server.routes['POST /resolve'] = {status: 500, body: {}};
    const unread = await pickup();
    t.ok(
      unread.includes(
        "; 2 wait for another item.\nReady to start, in the plan's order:\n- Do the roof\n"
      ),
      unread
    );
    t.matchString(unread, /Which items the Backlog's wait for could not be read/, 'and it says so');
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('/pickup shows what another collection recorded once on a machine, and its own run never again', async t => {
  const home = scratch();
  const cwd = makeRepo(join(home, 'here'));
  const collected = number => ({
    project: 'here',
    kind: 'github',
    comparedWith: null,
    run: {
      ...runOf({
        ...entryOf({
          events: [newPr(number, `Found by /pickup ${number}`)],
          snapshot: snapshotWith({})
        }),
        project: 'here'
      }),
      collectedAt: new Date().toISOString()
    }
  });
  const lines = [
    JSON.stringify({
      ...recorded([newPr(7, 'Before the last session')]),
      collectedAt: `${MONTH}-01T00:00:00.000Z`
    }),
    JSON.stringify({
      ...recorded([newPr(8, 'Recorded by a sweep')]),
      collectedAt: new Date().toISOString()
    })
  ];
  const runs = `/data/projects/here/data/github-runs/${MONTH}.jsonl`;
  const state = projectState('here');
  const ended = `${MONTH}-01T00:00:01Z`;
  const server = await fakeServer({
    ...projectRoutes,
    'POST /system/resume-project': {
      body: {
        ...state,
        project: {
          ...state.project,
          found: true,
          changes: {since: {ended, holder: 'h/s'}, notes: [], more: 0}
        }
      }
    },
    'POST /resolve': {body: {items: [{filePath: 'projects/here/queue/_about.md'}]}},
    'GET /data/*': ({url}) =>
      url.pathname === runs
        ? {body: lines.map(line => `${line}\n`).join('')}
        : {status: 404, body: {code: 'notFound'}},
    'PUT /data/*': {body: {}},
    'POST /data/*': ({url, body}) => {
      if (url.pathname === runs) lines.push(String(body).trim());
      return {body: {}};
    },
    'PUT /notes/*': {body: {}}
  });
  server.projects.set('github.com/example/here', 'here');
  const env = hookEnv(home, server.base);
  const pickup = async number => {
    mkdirSync(preparedDir(env), {recursive: true});
    writeFileSync(join(preparedDir(env), 's1.json'), JSON.stringify(collected(number)));
    return (await digestRun({cwd, session: 's1', env, outageMs: 0})).digest;
  };
  try {
    const first = await pickup(20);
    t.ok(first.includes('Recorded by a sweep') && first.includes('Found by /pickup 20'));
    t.notOk(first.includes('Before the last session'));
    const second = await pickup(21);
    t.ok(second.includes('Found by /pickup 21'));
    t.notOk(second.includes('Recorded by a sweep'), 'shown once');
    t.notOk(second.includes('Found by /pickup 20'), 'nor its own stored run');
  } finally {
    await server.close();
    removeAll(home);
  }
});

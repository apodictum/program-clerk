import test from 'tape-six';
import {renderBrief, digestOf} from '../plugins/program-clerk/scripts/lib/github.mjs';
import {collectProject, glabLogin} from '../plugins/program-clerk/scripts/lib/gitlab.mjs';
import {threadsToFile} from '../plugins/program-clerk/scripts/lib/digest.mjs';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const BEFORE = '2026-12-01T00:00:00.000Z';
const PATH = 'group/sub/shop';
const P = 'projects/42';
const FAILED_JOBS = `${P}/pipelines/9/jobs?scope=failed`;
const failedJob = (name, failure_reason, started_at = null) => ({
  name,
  failure_reason,
  started_at,
  status: 'failed',
  allow_failure: false
});
const WEB = `https://gitlab.com/${PATH}`;

// The query parameters a read adds as it pages or windows; a stub route is the rest.
const PARAMS = /[?&](?:per_page|page|updated_after)=[^&]*/g;

const ok = data => ({code: 0, out: JSON.stringify(data), err: ''});
const notFound = () => ({
  code: 1,
  out: JSON.stringify({message: '404 Not found'}),
  err: 'glab: 404 Not found (HTTP 404)'
});

/** A stand-in for glab: each route answers its data, or a function of the route; 404 elsewhere. */
const glabStub = (routes, {auth = ok('')} = {}) => {
  const calls = [];
  const glab = async args => {
    calls.push(args);
    if (args[0] === 'auth') return auth;
    const answer = routes[args.at(-1).replace(PARAMS, '')];
    if (answer === undefined) return notFound();
    return typeof answer === 'function' ? answer(args.at(-1)) : ok(answer);
  };
  return {glab, calls};
};

const author = (username, id) => ({id, username});
const issue = (iid, extra = {}) => ({
  iid,
  title: `Issue ${iid}`,
  description: `Body of ${iid}.`,
  state: 'opened',
  author: author('owner', 1),
  created_at: '2026-11-20T00:00:00Z',
  updated_at: '2026-11-21T00:00:00Z',
  user_notes_count: 0,
  upvotes: 0,
  downvotes: 0,
  labels: ['bug'],
  assignees: [{username: 'owner'}],
  web_url: `${WEB}/-/issues/${iid}`,
  ...extra
});
const mr = (iid, extra = {}) =>
  issue(iid, {
    title: `MR ${iid}`,
    draft: false,
    web_url: `${WEB}/-/merge_requests/${iid}`,
    ...extra
  });

const routesOf = ({issues = [], mrs = [], visibility = 'public', about = {}, extra = {}} = {}) => ({
  [`projects/${encodeURIComponent(PATH)}`]: {
    id: 42,
    path_with_namespace: PATH,
    visibility,
    star_count: 3,
    forks_count: 0,
    open_issues_count: issues.length,
    default_branch: 'main',
    web_url: WEB,
    ...about
  },
  [`${P}/issues?state=opened`]: issues.filter(i => i.state === 'opened'),
  [`${P}/issues`]: issues,
  [`${P}/merge_requests?state=opened`]: mrs.filter(m => m.state === 'opened'),
  [`${P}/merge_requests`]: mrs,
  [`${P}/forks?order_by=created_at&sort=desc`]: [],
  [`${P}/releases`]: [
    {
      tag_name: '1.4.0',
      name: 'Release 1.4.0',
      released_at: '2026-11-30T00:00:00Z',
      _links: {self: `${WEB}/-/releases/1.4.0`}
    }
  ],
  [`${P}/pipelines?ref=main`]: [
    {
      id: 9,
      status: 'failed',
      updated_at: '2026-12-04T00:00:00Z',
      web_url: `${WEB}/-/pipelines/9`
    }
  ],
  [FAILED_JOBS]: [failedJob('test', 'script_failure', '2026-12-04T00:00:00Z')],
  ...extra
});

const collect = (glab, extra = {}) =>
  collectProject({path: PATH, project: 'shop', login: 'owner', glab, now: NOW, ...extra});

test('a first collection keeps issues and merge requests apart, with every call at the host', async t => {
  const {glab, calls} = glabStub({
    ...routesOf({
      issues: [issue(5, {user_notes_count: 2})],
      mrs: [mr(5, {upvotes: 1})]
    })
  });
  const entry = await collect(glab);
  t.equal(entry.forge, 'gitlab');
  t.equal(entry.host, undefined, "gitlab.com is the forge's own host");
  t.deepEqual(entry.absent, ['advisories', 'discussions', 'watchers', 'vulnerabilities']);
  t.equal(entry.firstRun, true);
  t.deepEqual(entry.events, []);
  const {items} = entry.snapshot;
  t.deepEqual(Object.keys(items).sort(), ['!5', '5'], 'issue #5 and merge request !5 both kept');
  t.equal(items['5'].isPr, false);
  t.equal(items['5'].state, 'open');
  t.equal(items['5'].lastComment, null, 'a first collection reads no notes');
  t.equal(items['!5'].isPr, true);
  t.equal(items['!5'].reactions, 1, "the list's upvotes and downvotes");
  t.deepEqual(entry.snapshot.ci, {
    name: 'pipeline',
    status: 'failed',
    conclusion: 'failure',
    updatedAt: '2026-12-04T00:00:00Z',
    htmlUrl: `${WEB}/-/pipelines/9`
  });
  t.deepEqual(Object.keys(entry.snapshot.releases), ['1.4.0']);
  t.ok(
    calls.every(args => args.slice(0, 3).join(' ') === 'api --hostname gitlab.com'),
    'every call is a read naming its host'
  );
  t.notOk(
    calls.some(args => /\/notes|award_emoji/.test(args.at(-1))),
    'a first collection reads no notes, and no emoji at all'
  );
});

test('a second collection reports what moved, reads only moved items, and asks only new authors', async t => {
  const first = await collect(
    glabStub(
      routesOf({
        issues: [issue(5, {user_notes_count: 1})],
        mrs: [mr(5, {updated_at: '2026-11-22T00:00:00Z'})]
      })
    ).glab,
    {now: Date.parse(BEFORE)}
  );
  const {glab, calls} = glabStub({
    ...routesOf({
      issues: [
        issue(5, {user_notes_count: 1}),
        issue(6, {author: author('stranger', 9), created_at: '2026-12-03T00:00:00Z'})
      ],
      mrs: [
        mr(5, {state: 'merged', updated_at: '2026-12-02T00:00:00Z', user_notes_count: 1}),
        mr(7, {author: author('teammate', 3), created_at: '2026-12-04T00:00:00Z'})
      ]
    }),
    [`${P}/merge_requests/5/notes`]: [
      {author: author('owner', 1), updated_at: '2026-12-02T00:00:00Z', body: 'Merged.'},
      {system: true, author: author('bot', 8), updated_at: '2026-12-02T01:00:00Z', body: 'merged'}
    ],
    [`${P}/members/all/3`]: {id: 3, username: 'teammate'}
  });
  const entry = await collect(glab, {baseline: first.snapshot});
  const kinds = entry.events.map(e => `${e.kind} ${e.sigil ?? '#'}${e.number}`).sort();
  t.deepEqual(kinds, ['issue.new #6', 'pr.comments !5', 'pr.new !7', 'pr.state !5']);
  t.notOk(
    calls.some(args => args.at(-1).includes('issues/5/notes')),
    'an item that did not move is not read again'
  );
  t.deepEqual(
    calls.filter(args => args.at(-1).includes('/members/')).map(args => args.at(-1)),
    [`${P}/members/all/9`, `${P}/members/all/3`],
    "only a new thread's author is looked up"
  );
  t.equal(
    entry.snapshot.items['!5'].lastComment.excerpt,
    'Merged.',
    "a system note isn't a comment"
  );
  t.equal(entry.snapshot.items['!5'].ownerCommented, true);
  t.notOk(
    calls.some(args => args.at(-1).includes('state=opened')),
    'with a baseline, the open lists are not read'
  );
  const carried = await collect(glabStub(routesOf()).glab, {baseline: entry.snapshot});
  t.deepEqual(
    Object.keys(carried.snapshot.items).sort(),
    Object.keys(entry.snapshot.items).sort(),
    'the open items that did not move are carried'
  );
  t.deepEqual(carried.events, []);
  t.equal(entry.snapshot.items['6'].association, 'NONE');
  t.equal(entry.snapshot.items['!7'].association, 'MEMBER');

  const brief = renderBrief(digestOf([entry], {mode: 'cwd', ghUser: 'owner'}));
  t.matchString(brief, /MR !5 "MR 5" open → merged/);
  t.matchString(brief, /new MR !7 by teammate/);
  const filed = threadsToFile(entry.events, [], 'active', 'gitlab');
  t.deepEqual(
    filed.map(f => [f.source, f.section, f.title]),
    [
      [`gitlab ${PATH}#6`, 'inbox', `GitLab: ${PATH} #6 Issue 6.`],
      [`gitlab ${PATH}!7`, 'active', `GitLab: ${PATH} !7 MR 7.`]
    ],
    "a stranger's thread waits in the Inbox, a member's files where the tracker says"
  );
});

const optedIn = {isOptedIn: path => path === PATH};

test('a project that is not public is read only when opted in', async t => {
  const internal = glabStub(routesOf({visibility: 'internal'}));
  const skipped = await collect(internal.glab);
  t.deepEqual([skipped.skipped, skipped.reason], [true, 'private']);
  t.equal(internal.calls.length, 1, 'nothing past the project is read');
  const read = await collect(glabStub(routesOf({visibility: 'private'})).glab, optedIn);
  t.equal(read.skipped, undefined);
  t.equal(read.forge, 'gitlab');

  const moved = routesOf({visibility: 'private', about: {path_with_namespace: 'ann/shop'}});
  const elsewhere = await collect(glabStub(moved).glab, optedIn);
  t.deepEqual(
    [elsewhere.skipped, elsewhere.repo],
    [true, 'ann/shop'],
    'one that moved is held against its new address'
  );
});

test("a public project's confidential issues stay out until it is opted in", async t => {
  const routes = routesOf({
    issues: [
      issue(5),
      issue(6, {confidential: true, title: 'Leaked token'}),
      issue(7, {confidential: true, state: 'closed'})
    ]
  });
  const entry = await collect(glabStub(routes).glab);
  t.deepEqual(Object.keys(entry.snapshot.items), ['5']);
  t.deepEqual(entry.withheld, {what: '1 confidential issue', url: WEB});
  t.notOk(JSON.stringify([entry.snapshot, entry.events]).includes('Leaked token'));
  const read = await collect(glabStub(routes).glab, optedIn);
  t.deepEqual(Object.keys(read.snapshot.items), ['5', '6', '7']);
  t.equal(read.withheld, undefined);

  const before = await collect(glabStub(routesOf({issues: [issue(5), issue(6)]})).glab);
  const now = await collect(
    glabStub(
      routesOf({
        issues: [issue(6, {confidential: true, updated_at: '2026-12-04T00:00:00Z'})]
      })
    ).glab,
    {baseline: {...before.snapshot, collectedAt: BEFORE}}
  );
  t.deepEqual(Object.keys(now.snapshot.items), ['5'], 'one made confidential since leaves too');
  t.deepEqual(now.events, []);
});

test('an internal note is never quoted, nor an older comment in its place', async t => {
  const note = (body, updated_at, extra = {}) => ({
    body,
    updated_at,
    author: author('kim', 3),
    system: false,
    ...extra
  });
  const first = await collect(glabStub(routesOf({issues: [issue(5, {user_notes_count: 1})]})).glab);
  const moved = {user_notes_count: 2, updated_at: '2026-12-04T00:00:00Z'};
  const commentOf = async (notes, extra) => {
    const entry = await collect(
      glabStub(routesOf({issues: [issue(5, moved)], extra: {[`${P}/issues/5/notes`]: notes}})).glab,
      {baseline: {...first.snapshot, collectedAt: BEFORE}, ...extra}
    );
    return entry.snapshot.items['5'].lastComment?.excerpt;
  };
  const internal = {internal: true, confidential: true};
  const last = [
    note('Seen here too.', '2026-12-03T00:00:00Z'),
    note('The customer is Acme.', '2026-12-04T00:00:00Z', internal)
  ];
  t.equal(await commentOf(last), undefined);
  t.equal(await commentOf(last, optedIn), 'The customer is Acme.');
  const older = [
    note('The customer is Acme.', '2026-12-03T00:00:00Z', internal),
    note('Seen here too.', '2026-12-04T00:00:00Z')
  ];
  t.equal(await commentOf(older), 'Seen here too.');
});

test('a thread list that fails leaves nothing to store, and a section keeps what was stored', async t => {
  const first = await collect(glabStub(routesOf({issues: [issue(5)], mrs: [mr(8)]})).glab);
  const baseline = {...first.snapshot, collectedAt: BEFORE};
  const down = () => ({code: 1, out: '', err: 'glab: Bad Gateway (HTTP 502)'});
  for (const [list, options] of [
    [`${P}/issues`, {}],
    [`${P}/merge_requests`, {}],
    [`${P}/issues?state=opened`, {fresh: true}],
    [`${P}/merge_requests?state=opened`, {fresh: true}]
  ]) {
    const {glab} = glabStub(routesOf({issues: [issue(5)], mrs: [mr(8)], extra: {[list]: down}}));
    const entry = await collect(glab, {baseline, ...options});
    t.deepEqual([entry.snapshot, entry.error?.status], [undefined, 502], list);
  }
  const extra = {[`${P}/releases`]: down, [`${P}/pipelines?ref=main`]: down};
  const partial = await collect(glabStub(routesOf({extra})).glab, {baseline});
  t.deepEqual(partial.events, []);
  t.deepEqual(
    [partial.snapshot.releases, partial.snapshot.ci],
    [baseline.releases, baseline.ci],
    'as stored'
  );
});

test("times are kept in UTC, so a new issue is new whatever the instance's zone", async t => {
  const now = Date.parse('2026-12-05T10:00:00Z');
  const {snapshot: baseline} = await collect(glabStub(routesOf()).glab, {now});
  // 10:38 in UTC.
  const time = '2026-12-05T05:38:11.250-05:00';
  const issues = [issue(7, {created_at: time, updated_at: time})];
  const next = await collect(glabStub(routesOf({issues})).glab, {baseline});
  t.deepEqual(
    next.events.map(e => e.kind),
    ['issue.new']
  );
  const {createdAt, updatedAt} = next.snapshot.items['7'];
  t.deepEqual([createdAt, updatedAt], ['2026-12-05T10:38:11.250Z', '2026-12-05T10:38:11.250Z']);
});

test('a few calls run at once, and a new author is looked up once', async t => {
  const first = await collect(glabStub(routesOf({issues: [issue(5)], mrs: [mr(8)]})).glab);
  const created_at = '2026-12-03T00:00:00Z';
  const moved = {created_at, updated_at: created_at, user_notes_count: 1, author: author('kim', 9)};
  const issues = Array.from({length: 8}, (_, i) => issue(20 + i, moved));
  const extra = {[`${P}/members/all/9`]: {id: 9}};
  for (const {iid} of issues) extra[`${P}/issues/${iid}/notes`] = [];
  const {glab, calls} = glabStub(routesOf({issues, extra}));
  let running = 0;
  let most = 0;
  const slow = async args => {
    most = Math.max(most, ++running);
    await new Promise(resolve => setTimeout(resolve, 2));
    --running;
    return glab(args);
  };
  const entry = await collect(slow, {baseline: {...first.snapshot, collectedAt: BEFORE}});
  t.equal(most, 4);
  t.equal(calls.filter(args => args.at(-1).includes('/members/')).length, 1);
  t.deepEqual(
    issues.map(({iid}) => entry.snapshot.items[iid].association),
    issues.map(() => 'MEMBER')
  );
});

test('what a public project keeps for its members is not asked for, and leaves the baseline', async t => {
  const first = await collect(glabStub(routesOf({issues: [issue(5)], mrs: [mr(8)]})).glab);
  const routes = routesOf({
    issues: [issue(5)],
    mrs: [mr(8)],
    about: {
      issues_access_level: 'private',
      merge_requests_access_level: 'enabled',
      builds_access_level: 'private',
      releases_access_level: 'private'
    }
  });
  const {glab, calls} = glabStub(routes);
  const entry = await collect(glab, {baseline: {...first.snapshot, collectedAt: BEFORE}});
  t.deepEqual(Object.keys(entry.snapshot.items), ['!8']);
  t.deepEqual([entry.snapshot.ci, entry.snapshot.releases], [null, {}]);
  t.deepEqual(entry.withheld, {what: 'the issues, the pipelines, and the releases', url: WEB});
  t.notOk(calls.some(args => /\/(?:issues|pipelines|releases)/.test(args.at(-1))));
  const read = await collect(glabStub(routes).glab, optedIn);
  t.deepEqual(Object.keys(read.snapshot.items).sort(), ['!8', '5']);
});

test('a baseline that an older release or an opt-in wrote gives up its confidential issues once', async t => {
  const stored = await collect(
    glabStub(
      routesOf({issues: [issue(5), issue(6, {confidential: true}), issue(7, {state: 'closed'})]})
    ).glab,
    optedIn
  );
  const items = structuredClone(stored.snapshot.items);
  items['5'].lastComment = {author: 'kim', at: BEFORE, excerpt: 'The customer is Acme.'};
  const baseline = {...stored.snapshot, items, collectedAt: BEFORE};
  const CONFIDENTIAL = `${P}/issues?confidential=true`;
  const {glab, calls} = glabStub(
    routesOf({extra: {[CONFIDENTIAL]: [issue(6, {confidential: true})]}})
  );
  const asks = () => calls.filter(args => args.at(-1).includes('confidential=true')).length;
  const entry = await collect(glab, {baseline});
  t.deepEqual(Object.keys(entry.snapshot.items), ['5', '7']);
  t.equal(entry.snapshot.items['5'].lastComment, null, 'its last comment may be an internal note');
  t.equal(asks(), 1);
  await collect(glab, {baseline: entry.snapshot});
  t.equal(asks(), 1, 'and it is asked no more');
  const unread = await collect(glabStub(routesOf()).glab, {baseline});
  await collect(glab, {baseline: unread.snapshot});
  t.equal(asks(), 2, 'a read that failed is made again');
});

test('a self-managed instance is named on every call and in the entry', async t => {
  const HOST = 'gitlab.example.com';
  const {glab, calls} = glabStub(routesOf());
  const entry = await collect(glab, {host: HOST});
  t.equal(entry.host, HOST);
  t.equal(entry.snapshot.host, HOST);
  t.ok(calls.every(args => args.slice(1, 3).join(' ') === `--hostname ${HOST}`));
  const signIn = glabStub({user: {username: 'me'}});
  t.deepEqual(await glabLogin(signIn.glab, HOST), {login: 'me'});
  t.deepEqual(
    signIn.calls.map(args => args.join(' ')),
    [`auth status --hostname ${HOST}`, `api --hostname ${HOST} user`]
  );
  const out = glabStub({}, {auth: {code: 1, out: '', err: `${HOST} has not been authenticated`}});
  t.deepEqual(await glabLogin(out.glab, HOST), {
    problem: 'signed-out',
    message: `${HOST} has not been authenticated`
  });
});

test('a pipeline whose failed jobs no runner took has no result, and names them', async t => {
  const ciWith = async jobs => {
    const entry = await collect(glabStub(routesOf({extra: {[FAILED_JOBS]: jobs}})).glab);
    t.deepEqual(entry.errors, []);
    return entry.snapshot.ci;
  };
  const allowed = {
    ...failedJob('lint', 'script_failure', '2026-12-04T00:00:00Z'),
    allow_failure: true
  };
  for (const reason of [
    'stuck_or_timeout_failure',
    'stuck_pending_with_matching_runners',
    'stuck_pending_no_matching_runners',
    'no_matching_runner'
  ]) {
    const ci = await ciWith([failedJob('mac', reason), allowed]);
    t.deepEqual([ci.status, ci.conclusion, ci.unrun], ['incomplete', null, ['mac']], reason);
  }
  const stuck = failedJob('mac', 'stuck_or_timeout_failure');
  for (const [why, jobs] of [
    ['a job that ran too', [stuck, failedJob('test', 'script_failure', '2026-12-04T00:00:00Z')]],
    [
      'a job that stopped answering on its runner',
      [failedJob('mac', 'stuck_or_timeout_failure', '2026-12-04T00:00:00Z')]
    ],
    ['no compute minutes left', [failedJob('mac', 'ci_quota_exceeded')]],
    ['no failed job of its own', [allowed]],
    ['jobs past the page', Array.from({length: 100}, () => stuck)]
  ]) {
    const ci = await ciWith(jobs);
    t.deepEqual([ci.conclusion, ci.unrun], ['failure', undefined], why);
  }
});

test('no pipeline is no CI, and a failed read is a CI error, never a pipeline', async t => {
  const none = await collect(glabStub(routesOf({extra: {[`${P}/pipelines?ref=main`]: []}})).glab);
  t.equal(none.snapshot.ci, null);
  t.deepEqual(none.errors, []);
  const failed = await collect(
    glabStub(
      routesOf({
        extra: {
          [`${P}/pipelines?ref=main`]: () => ({code: 1, out: '', err: 'glab: HTTP 500'})
        }
      })
    ).glab
  );
  t.equal(failed.snapshot.ci, null);
  t.deepEqual(
    failed.errors.map(e => [e.where, e.status]),
    [['ci', 500]]
  );
  const gone = await collect(glabStub({}).glab);
  t.deepEqual([gone.error.status, gone.forge, gone.repo], [404, 'gitlab', PATH]);
});

test('a fresh collection reads the open lists whole and drops a deleted thread', async t => {
  const first = await collect(glabStub(routesOf({issues: [issue(5)]})).glab);
  const baseline = {
    ...first.snapshot,
    items: {...first.snapshot.items, 9: {...first.snapshot.items['5'], title: 'Deleted'}}
  };
  const carried = await collect(glabStub(routesOf({issues: [issue(5)]})).glab, {baseline});
  t.ok(carried.snapshot.items['9']);
  const {glab, calls} = glabStub(routesOf({issues: [issue(5)]}));
  const fresh = await collect(glab, {baseline, fresh: true});
  t.ok(
    calls.some(args => args.at(-1).includes('state=opened')),
    'the open lists are read'
  );
  t.equal(fresh.snapshot.items['9'], undefined, 'a thread the lists no longer have is dropped');
  t.equal(fresh.snapshot.window.openReadAt, fresh.collectedAt);
});

import test from 'tape-six';
import {
  appendRuns,
  collectRepo,
  commitBaseline,
  diff,
  digestOf,
  eventLine,
  excerptOf,
  ghLogin,
  latestComment,
  readBaseline,
  renderBrief,
  runGh,
  runRecord
} from '../plugins/program-clerk/scripts/lib/github.mjs';

const NOW = Date.parse('2026-11-16T12:00:00Z');
const BASE_TIME = '2026-11-10T00:00:00.000Z';
const R = 'repos/example/demo';
const WEB = 'https://github.com/example/demo';

// The query parameters a read adds as it pages or windows; a stub route is the rest.
const PARAMS = /[?&](?:per_page|page|since|after)=[^&]*/g;

const ok = data => ({code: 0, out: JSON.stringify(data), err: ''});
const httpError = (status, message) => ({
  code: 1,
  out: JSON.stringify({message, status: String(status)}),
  err: `gh: ${message} (HTTP ${status})`
});
const withHead = (data, next) => ({
  code: 0,
  out: `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n${next ? `Link: <https://api.github.com/${next}>; rel="next"\r\n` : ''}\r\n${JSON.stringify(data)}`,
  err: ''
});

/** A stand-in for gh: each route answers its data (or a function of the route), 404 elsewhere. */
const ghStub = (routes, {auth = ok('')} = {}) => {
  const calls = [];
  const gh = async args => {
    calls.push(args);
    if (args[0] === 'auth') return auth;
    const route = args[1] === 'graphql' ? 'graphql' : args.at(-1);
    const answer = routes[route.replace(PARAMS, '')];
    if (answer === undefined) return httpError(404, 'Not Found');
    if (typeof answer === 'function') return answer(route, args);
    return args[1] === '-i' ? withHead(answer) : ok(answer);
  };
  return {gh, calls};
};

const memoryApi = (files = {}, refuse = {}) => {
  const calls = [];
  const api = async (path, {method = 'GET', body, contentType} = {}) => {
    calls.push({path, method, body, contentType});
    const refused = refuse[`${method} ${path}`];
    if (refused !== undefined) return refused;
    if (method === 'GET')
      return path in files
        ? {status: 200, text: files[path]}
        : {status: 404, text: '{"code":"notFound"}'};
    files[path] = method === 'POST' ? (files[path] ?? '') + body : body;
    return {status: method === 'POST' ? 201 : 200, text: '{}'};
  };
  return {api, calls, files};
};

const TIP_RUNS = `${R}/actions/runs?branch=main&head_sha=tip`;

const quietRoutes = (meta = {}) => ({
  [R]: {
    full_name: 'example/demo',
    private: false,
    html_url: WEB,
    stargazers_count: 0,
    forks_count: 0,
    subscribers_count: 0,
    open_issues_count: 0,
    has_discussions: false,
    default_branch: 'main',
    ...meta
  },
  [`${R}/security-advisories`]: [],
  [`${R}/issues?state=open`]: [],
  [`${R}/issues?state=all`]: [],
  [`${R}/forks?sort=newest`]: [],
  [`${R}/subscribers`]: [],
  [`${R}/releases`]: [],
  [`${R}/dependabot/alerts?state=open`]: [],
  [`${R}/code-scanning/alerts?state=open`]: [],
  [`${R}/git/ref/heads/main`]: {object: {sha: 'tip'}},
  [TIP_RUNS]: {workflow_runs: []},
  [`${R}/actions/runs?branch=main`]: {workflow_runs: []},
  [`${R}/pulls?state=closed&base=main&sort=updated&direction=desc`]: [],
  [`${R}/actions/workflows`]: {total_count: 0, workflows: []}
});

const collect = (gh, extra = {}) =>
  collectRepo({
    owner: 'example',
    name: 'demo',
    project: 'demo',
    baseline: null,
    ghUser: 'owner',
    gh,
    now: NOW,
    ...extra
  });

test('runGh: the output, an exit code, and a missing executable', async t => {
  const node = process.execPath;
  t.deepEqual(await runGh(['-e', 'process.stdout.write(" hi\\n")'], {bin: node}), {
    code: 0,
    out: 'hi',
    err: ''
  });
  // exitCode, not exit(): an exit can cut off a piped write on Windows and macOS.
  const failed = await runGh(['-e', 'process.stderr.write("bad"); process.exitCode = 3'], {
    bin: node
  });
  t.equal(failed.code, 3);
  t.equal(failed.err, 'bad');
  t.notOk(failed.missing);
  const missing = await runGh(['--version'], {bin: 'pc-test-no-such-gh'});
  t.equal(missing.missing, true);
  t.equal(missing.code, null);
  t.matchString(missing.err, /not installed/);
});

test('ghLogin: a login, gh missing, gh signed out, and GitHub silent after a valid login', async t => {
  const {gh} = ghStub({user: {login: 'owner'}});
  t.deepEqual(await ghLogin(gh), {login: 'owner'});

  const missing = await ghLogin(args => runGh(args, {bin: 'pc-test-no-such-gh'}));
  t.equal(missing.problem, 'missing');
  t.matchString(missing.message, /not installed/);

  const signedOut = ghStub(
    {},
    {
      auth: {
        code: 1,
        out: '',
        err: 'You are not logged into any GitHub hosts. To log in, run: gh auth login\nmore'
      }
    }
  );
  t.deepEqual(await ghLogin(signedOut.gh), {
    problem: 'signed-out',
    message: 'You are not logged into any GitHub hosts. To log in, run: gh auth login'
  });

  const silent = ghStub({
    user: () => ({code: 1, out: '', err: 'error connecting to api.github.com'})
  });
  await t.rejects(ghLogin(silent.gh), /error connecting/);
});

// A timing is asserted where it was measured.
const LINUX = {skip: process.platform !== 'linux'};

test('an excerpt drops comments and keeps a link as its label, whatever is left open', t => {
  const cases = [
    ['<!-- a template -->\nThe parser stops.', 'The parser stops.'],
    ['See [the docs](https://example.com/a) and ![a shot](x.png).', 'See the docs and a shot.'],
    ['a ![b](c)![d](e) f', 'a bd f'],
    ['[[a](b) and [c] (d)', '[a and [c] (d)'],
    ['> **Note** [x](y', 'Note** [x](y'],
    ['<!-- never closed\n# Title', '<!-- never closed'],
    ['<!-->\nkept', '<!-->'],
    ['![an image\nThe next line.', 'The next line.'],
    ['<!---->\n\n', null]
  ];
  for (const [body, excerpt] of cases) t.equal(excerptOf(body), excerpt, body);
});

test('the newest comment alone is excerpted', t => {
  let reads = 0;
  const comment = at => ({
    updated_at: at,
    user: {login: 'a'},
    get body() {
      ++reads;
      return `Written ${at}.`;
    }
  });
  t.deepEqual(
    latestComment([comment('2026-01-01'), comment('2026-01-03'), comment('2026-01-02')]),
    {
      author: 'a',
      at: '2026-01-03',
      excerpt: 'Written 2026-01-03.'
    }
  );
  t.equal(reads, 1);
  t.equal(latestComment([]), null);
});

test('an excerpt reads a body once, whatever the body leaves open', LINUX, t => {
  const n = 1 << 17;
  const bodies = ['['.repeat(n), '<!--'.repeat(n / 4), '[a]('.repeat(n / 4), `${'['.repeat(n)}]`];
  for (const body of bodies) {
    const from = performance.now();
    excerptOf(body);
    t.ok(performance.now() - from < 100, `${body.slice(0, 8)} and on`);
  }
});

test('readBaseline: a stored snapshot, none, and a failure', async t => {
  const path = '/data/projects/demo/data/github.json';
  const {api} = memoryApi({[path]: '{"repo":"example/demo","items":{}}'});
  t.deepEqual(await readBaseline(api, 'demo'), {repo: 'example/demo', items: {}});
  t.equal(await readBaseline(api, 'other'), null);
  t.equal(await readBaseline(memoryApi({[path]: '[1]'}).api, 'demo'), null);

  const refused = memoryApi({}, {[`GET ${path}`]: {status: 500, text: 'boom'}});
  const error = await t.rejects(readBaseline(refused.api, 'demo'));
  t.equal(error?.status, 500);
  t.matchString(error?.message, /GET \/data\/projects\/demo\/data\/github\.json: 500/);
  await t.rejects(
    readBaseline(async () => null, 'demo'),
    /no answer/
  );
});

test('readBaseline: a snapshot stored in the old names reads in the new ones', async t => {
  const path = '/data/projects/demo/data/github.json';
  const old = {
    repo: 'example/demo',
    collected_at: '2026-11-01T00:00:00.000Z',
    window: {since: '2026-10-01T00:00:00.000Z', first_run: false},
    items: {5: {state: 'open', is_pr: true, last_comment: null, labels: ['github_actions']}},
    alerts: {code_scanning: {open: 1, by_severity: {high: 1}}}
  };
  const {api} = memoryApi({[path]: JSON.stringify(old)});
  t.deepEqual(await readBaseline(api, 'demo'), {
    repo: 'example/demo',
    collectedAt: '2026-11-01T00:00:00.000Z',
    window: {since: '2026-10-01T00:00:00.000Z', firstRun: false},
    items: {5: {state: 'open', isPr: true, lastComment: null, labels: ['github_actions']}},
    alerts: {codeScanning: {open: 1, bySeverity: {high: 1}}}
  });
});

test('a first run records the baseline and reports no events', async t => {
  const routes = quietRoutes({stargazers_count: 4, forks_count: 1});
  routes[`${R}/forks?sort=newest`] = [
    {owner: {login: 'alice'}, full_name: 'alice/demo', created_at: '2026-01-01T00:00:00Z'}
  ];
  // Every page names a next one, so the cap stops the walk.
  let pages = 0;
  routes[`${R}/code-scanning/alerts?state=open`] = route => {
    ++pages;
    return withHead(
      [{rule: {severity: 'warning'}}],
      `${route.replace(/&after=\d+$/, '')}&after=${pages}`
    );
  };
  const {gh, calls} = ghStub(routes);
  const entry = await collect(gh);

  t.equal(entry.firstRun, true);
  t.deepEqual(entry.events, []);
  t.deepEqual(entry.errors, []);
  t.equal(entry.collectedAt, '2026-11-16T12:00:00.000Z');
  t.deepEqual(Object.keys(entry), [
    'repo',
    'project',
    'firstRun',
    'collectedAt',
    'events',
    'summary',
    'errors',
    'snapshot'
  ]);
  t.deepEqual(Object.keys(entry.snapshot), [
    'repo',
    'htmlUrl',
    'ghUser',
    'collectedAt',
    'window',
    'meta',
    'advisories',
    'items',
    'discussions',
    'forks',
    'watchers',
    'stars',
    'releases',
    'alerts',
    'ci'
  ]);
  t.deepEqual(entry.snapshot.window, {
    since: '2026-10-17T12:00:00.000Z',
    firstRun: true,
    openReadAt: '2026-11-16T12:00:00.000Z'
  });
  t.deepEqual(entry.snapshot.forks, [
    {login: 'alice', fullName: 'alice/demo', createdAt: '2026-01-01T00:00:00Z'}
  ]);
  t.deepEqual(entry.snapshot.alerts, {
    dependabot: {open: 0, bySeverity: {}},
    codeScanning: {open: 20, bySeverity: {warning: 20}, truncated: true}
  });
  t.equal(pages, 20);
  t.equal(entry.snapshot.stars, null);
  t.equal(entry.snapshot.ci, null);
  t.deepEqual(entry.summary, {
    events: 0,
    byKind: {},
    openItems: 0,
    advisoriesWithoutCve: 0,
    stars: 4,
    forks: 1,
    commentScan: 'full'
  });
  t.ok(
    calls.some(
      args =>
        args.at(-1) ===
        `${R}/issues?state=all&since=2026-10-17T12%3A00%3A00.000Z&per_page=100&page=1`
    ),
    'the window of a first run reaches back sinceDays'
  );
  t.notOk(
    calls.some(args => args[1] === 'graphql'),
    'no discussions read without discussions'
  );
});

const adv = id => `${WEB}/security/advisories/${id}`;
const issueUrl = n => `${WEB}/issues/${n}`;

const storedItem = (number, title, extra) => ({
  isPr: false,
  title,
  excerpt: null,
  state: 'open',
  author: 'mallory',
  bot: false,
  association: 'NONE',
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  comments: 0,
  reviewComments: 0,
  reactions: 0,
  commentReactions: 0,
  lastComment: null,
  labels: [],
  assignees: [],
  ownerCommented: false,
  htmlUrl: issueUrl(number),
  ...extra
});

const baselineFixture = () => ({
  repo: 'example/demo',
  htmlUrl: WEB,
  ghUser: 'owner',
  collectedAt: BASE_TIME,
  window: {since: '2026-10-11T00:00:00.000Z', firstRun: true},
  meta: {
    stars: 10,
    forks: 2,
    watchers: 3,
    openIssues: 4,
    hasDiscussions: true,
    defaultBranch: 'main'
  },
  advisories: {
    'GHSA-aaaa-aaaa-aaaa': {
      cveId: null,
      state: 'published',
      severity: 'high',
      summary: 'Crash on deep input',
      publishedAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T00:00:00Z',
      htmlUrl: adv('GHSA-aaaa-aaaa-aaaa')
    },
    'GHSA-bbbb-bbbb-bbbb': {
      cveId: null,
      state: 'triage',
      severity: 'medium',
      summary: 'Slow on long keys',
      publishedAt: null,
      updatedAt: '2026-11-02T00:00:00Z',
      htmlUrl: adv('GHSA-bbbb-bbbb-bbbb')
    },
    'GHSA-cccc-cccc-cccc': {
      cveId: 'CVE-2026-1000',
      state: 'published',
      severity: 'low',
      summary: 'Leak',
      publishedAt: '2026-11-03T00:00:00Z',
      updatedAt: '2026-11-03T00:00:00Z',
      htmlUrl: adv('GHSA-cccc-cccc-cccc')
    }
  },
  items: {
    8: storedItem(8, 'Old', {state: 'closed', updatedAt: '2026-07-01T00:00:00Z'}),
    9: storedItem(9, 'Closed lately', {state: 'closed', updatedAt: '2026-10-01T00:00:00Z'}),
    10: storedItem(10, 'Will close', {
      comments: 1,
      updatedAt: '2026-11-08T00:00:00Z',
      lastComment: {author: 'mallory', at: '2026-11-02T00:00:00Z', excerpt: 'Thanks'}
    }),
    11: storedItem(11, 'Gets comments'),
    12: storedItem(12, 'Gets reactions', {reactions: 1}),
    13: storedItem(13, 'Will merge', {isPr: true, reviewComments: 1, draft: false}),
    14: storedItem(14, 'Edited', {state: 'closed', updatedAt: '2026-11-09T00:00:00Z'})
  },
  discussions: {
    5: {
      title: 'Roadmap',
      excerpt: 'What comes next.',
      closed: false,
      answered: null,
      author: 'owner',
      bot: false,
      category: 'Ideas',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z',
      comments: 0,
      reactions: 0,
      commentReactions: 0,
      lastComment: null,
      ownerCommented: false,
      ownerReacted: false,
      url: `${WEB}/discussions/5`
    }
  },
  forks: [
    {login: 'alice', fullName: 'alice/demo', createdAt: '2026-01-01T00:00:00Z'},
    {login: 'bob', fullName: 'bob/demo', createdAt: '2026-02-01T00:00:00Z'}
  ],
  watchers: ['owner', 'carol', 'dave'],
  stars: null,
  releases: {
    100: {
      tagName: '1.0.0',
      name: 'Release 1.0.0',
      draft: true,
      prerelease: false,
      publishedAt: null,
      htmlUrl: `${WEB}/releases/tag/1.0.0`
    }
  },
  alerts: {
    dependabot: {open: 1, bySeverity: {high: 1}},
    codeScanning: {open: 2, bySeverity: {warning: 2}}
  },
  ci: {
    name: 'CI',
    status: 'completed',
    conclusion: 'success',
    updatedAt: '2026-11-09T00:00:00Z',
    htmlUrl: `${WEB}/actions/runs/1`
  }
});

const apiIssue = (number, extra) => ({
  number,
  title: `Issue ${number}`,
  body: null,
  state: 'open',
  user: {login: 'mallory', type: 'User'},
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
  comments: 0,
  reactions: {total_count: 0},
  labels: [],
  assignees: [],
  html_url: issueUrl(number),
  ...extra
});
const comment = (login, body, at) => ({
  user: {login},
  body,
  updated_at: at,
  reactions: {total_count: 0}
});

const movedRoutes = () => ({
  ...quietRoutes({
    stargazers_count: 13,
    forks_count: 3,
    subscribers_count: 4,
    open_issues_count: 5,
    has_discussions: true
  }),
  [`${R}/security-advisories`]: [
    {
      ghsa_id: 'GHSA-aaaa-aaaa-aaaa',
      cve_id: 'CVE-2026-2000',
      state: 'published',
      severity: 'high',
      summary: 'Crash on deep input',
      published_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-12T00:00:00Z',
      html_url: adv('GHSA-aaaa-aaaa-aaaa')
    },
    {
      ghsa_id: 'GHSA-bbbb-bbbb-bbbb',
      cve_id: null,
      state: 'published',
      severity: 'medium',
      summary: 'Slow on long keys',
      published_at: '2026-11-13T00:00:00Z',
      updated_at: '2026-11-13T00:00:00Z',
      html_url: adv('GHSA-bbbb-bbbb-bbbb')
    },
    {
      ghsa_id: 'GHSA-cccc-cccc-cccc',
      cve_id: 'CVE-2026-1000',
      state: 'published',
      severity: 'low',
      summary: 'Leak',
      published_at: '2026-11-03T00:00:00Z',
      updated_at: '2026-11-14T00:00:00Z',
      html_url: adv('GHSA-cccc-cccc-cccc')
    },
    {
      ghsa_id: 'GHSA-dddd-dddd-dddd',
      cve_id: null,
      state: 'draft',
      severity: null,
      summary: 'New report',
      published_at: null,
      updated_at: '2026-11-15T00:00:00Z',
      html_url: adv('GHSA-dddd-dddd-dddd')
    }
  ],
  [`${R}/issues?state=open`]: [
    apiIssue(11, {title: 'Gets comments', comments: 2, updated_at: '2026-11-15T00:00:00Z'}),
    apiIssue(12, {title: 'Gets reactions', reactions: {total_count: 3}}),
    apiIssue(15, {
      title: 'Parser stops at depth 100',
      body: '<!-- template -->\r\nThe parser stops at [depth 100](https://example.com/x) and throws.',
      user: {login: 'nina', type: 'User'},
      author_association: 'CONTRIBUTOR',
      created_at: '2026-11-14T00:00:00Z',
      updated_at: '2026-11-14T00:00:00Z',
      labels: [{name: 'bug'}],
      assignees: [{login: 'owner'}]
    }),
    apiIssue(16, {
      title: 'Bump marked',
      user: {login: 'dependabot[bot]', type: 'Bot'},
      created_at: '2026-11-15T00:00:00Z',
      updated_at: '2026-11-15T00:00:00Z',
      pull_request: {merged_at: null},
      draft: false
    }),
    apiIssue(17, {
      title: 'Older, never seen',
      user: {login: 'oscar', type: 'User'},
      created_at: '2026-11-05T00:00:00Z',
      updated_at: '2026-11-15T00:00:00Z',
      comments: 1
    })
  ],
  [`${R}/issues?state=all`]: [
    apiIssue(10, {
      title: 'Will close',
      state: 'closed',
      comments: 1,
      updated_at: '2026-11-12T00:00:00Z'
    }),
    apiIssue(11, {title: 'Gets comments', comments: 2, updated_at: '2026-11-15T00:00:00Z'}),
    apiIssue(13, {
      title: 'Will merge',
      state: 'closed',
      pull_request: {merged_at: '2026-11-12T00:00:00Z'},
      draft: false,
      updated_at: '2026-11-12T00:00:00Z'
    }),
    apiIssue(14, {title: 'Edited', state: 'closed', updated_at: '2026-11-13T00:00:00Z'})
  ],
  [`${R}/issues/10/comments`]: [comment('mallory', 'Thanks', '2026-11-02T00:00:00Z')],
  [`${R}/issues/11/comments`]: [
    comment('owner', 'Looking.', '2026-11-14T00:00:00Z'),
    comment('ivan', 'Same here on Windows; trace attached below.', '2026-11-15T00:00:00Z')
  ],
  [`${R}/issues/13/comments`]: [],
  [`${R}/pulls/13/comments`]: [comment('mallory', 'nit', '2026-11-03T00:00:00Z')],
  [`${R}/issues/16/comments`]: [],
  [`${R}/pulls/16/comments`]: [],
  [`${R}/issues/17/comments`]: [
    comment('peggy', '> quoted\nIt fails for me too.', '2026-11-15T00:00:00Z')
  ],
  graphql: {
    data: {
      repository: {
        discussions: {
          pageInfo: {hasNextPage: false, endCursor: null},
          nodes: [
            {
              number: 5,
              title: 'Roadmap',
              url: `${WEB}/discussions/5`,
              body: 'What comes next.',
              createdAt: '2026-10-01T00:00:00Z',
              updatedAt: '2026-11-14T00:00:00Z',
              closed: false,
              isAnswered: null,
              author: {login: 'owner', __typename: 'User'},
              category: {name: 'Ideas'},
              reactions: {totalCount: 0},
              reactionGroups: [],
              comments: {
                totalCount: 1,
                nodes: [
                  {
                    updatedAt: '2026-11-14T00:00:00Z',
                    body: 'Streaming, please.',
                    author: {login: 'quinn'},
                    reactions: {totalCount: 0},
                    viewerDidAuthor: false,
                    replies: {totalCount: 0}
                  }
                ]
              }
            },
            {
              number: 6,
              title: 'How do I stream?',
              url: `${WEB}/discussions/6`,
              body: 'A question about streams.',
              createdAt: '2026-11-15T00:00:00Z',
              updatedAt: '2026-11-15T00:00:00Z',
              closed: false,
              isAnswered: false,
              author: {login: 'rita', __typename: 'User'},
              authorAssociation: 'NONE',
              category: {name: 'Q&A'},
              reactions: {totalCount: 0},
              reactionGroups: [{viewerHasReacted: false}],
              comments: {totalCount: 0, nodes: []}
            }
          ]
        }
      }
    }
  },
  [`${R}/forks?sort=newest`]: [
    {owner: {login: 'hank'}, full_name: 'hank/demo', created_at: '2026-11-13T00:00:00Z'},
    {owner: {login: 'gina'}, full_name: 'gina/demo', created_at: '2026-11-12T00:00:00Z'},
    {owner: {login: 'alice'}, full_name: 'alice/demo', created_at: '2026-01-01T00:00:00Z'}
  ],
  [`${R}/subscribers`]: [{login: 'owner'}, {login: 'carol'}, {login: 'erin'}, {login: 'frank'}],
  [`${R}/releases`]: [
    {
      id: 101,
      tag_name: '1.1.0-rc.1',
      name: null,
      draft: false,
      prerelease: true,
      published_at: '2026-11-15T00:00:00Z',
      html_url: `${WEB}/releases/tag/1.1.0-rc.1`
    },
    {
      id: 100,
      tag_name: '1.0.0',
      name: 'Release 1.0.0',
      draft: false,
      prerelease: false,
      published_at: '2026-11-12T00:00:00Z',
      html_url: `${WEB}/releases/tag/1.0.0`
    }
  ],
  [`${R}/dependabot/alerts?state=open`]: route =>
    /after=2/.test(route)
      ? withHead([{security_advisory: {severity: 'high'}}])
      : withHead(
          [{security_advisory: {severity: 'high'}}, {security_advisory: {severity: 'low'}}],
          `${R}/dependabot/alerts?state=open&per_page=100&after=2`
        ),
  [`${R}/code-scanning/alerts?state=open`]: [{rule: {severity: 'warning'}}],
  [`${R}/actions/runs?branch=main`]: {
    workflow_runs: [
      {
        event: 'dynamic',
        name: 'Dependabot Updates',
        status: 'completed',
        conclusion: 'success',
        created_at: '2026-11-15T12:00:00Z'
      },
      {
        id: 2,
        event: 'push',
        name: 'CI',
        status: 'completed',
        conclusion: 'failure',
        created_at: '2026-11-15T00:00:00Z',
        updated_at: '2026-11-15T00:00:00Z',
        html_url: `${WEB}/actions/runs/2`
      }
    ]
  },
  [`${R}/actions/runs/2/jobs`]: {
    total_count: 1,
    jobs: [{name: 'Tests', conclusion: 'failure', runner_id: 7}]
  }
});

test('a run against the baseline reports each family of events', async t => {
  const {gh, calls} = ghStub(movedRoutes());
  const entry = await collect(gh, {baseline: baselineFixture(), tracked: true});
  t.deepEqual(entry.errors, []);
  t.equal(entry.firstRun, false);
  t.deepEqual(
    entry.events.map(e => `${e.kind} ${e.number ?? e.id ?? e.login ?? ''}`.trimEnd()),
    [
      'advisory.cveAssigned GHSA-aaaa-aaaa-aaaa',
      'advisory.state GHSA-bbbb-bbbb-bbbb',
      'advisory.updated GHSA-cccc-cccc-cccc',
      'advisory.new GHSA-dddd-dddd-dddd',
      'issue.state 10',
      'issue.comments 11',
      'issue.reactions 12',
      'pr.state 13',
      'issue.updated 14',
      'issue.new 15',
      'pr.new 16',
      'issue.updated 17',
      'discussion.comments 5',
      'discussion.new 6',
      'fork.new hank',
      'fork.new gina',
      'fork.removed bob',
      'stars.count',
      'watcher.new erin',
      'watcher.new frank',
      'watcher.removed dave',
      'release.published 100',
      'release.new 101',
      'alerts.dependabot',
      'alerts.codeScanning',
      'ci.conclusion'
    ]
  );
  const byKey = Object.fromEntries(entry.events.map(e => [`${e.kind} ${e.number ?? ''}`, e]));
  t.deepEqual(byKey['issue.comments 11'], {
    kind: 'issue.comments',
    repo: 'example/demo',
    number: 11,
    title: 'Gets comments',
    author: 'mallory',
    bot: false,
    url: issueUrl(11),
    delta: 2,
    total: 2,
    lastComment: {
      author: 'ivan',
      at: '2026-11-15T00:00:00Z',
      excerpt: 'Same here on Windows; trace attached below.'
    }
  });
  t.deepEqual(byKey['issue.new 15'], {
    kind: 'issue.new',
    repo: 'example/demo',
    number: 15,
    title: 'Parser stops at depth 100',
    author: 'nina',
    bot: false,
    url: issueUrl(15),
    state: 'open',
    comments: 0,
    reactions: 0,
    excerpt: 'The parser stops at depth 100 and throws.',
    association: 'CONTRIBUTOR'
  });
  t.equal(
    byKey['discussion.new 6']?.association,
    'NONE',
    "a new discussion names its author's association"
  );
  t.equal(byKey['issue.updated 17'].note, 'not in baseline');
  t.equal(byKey['issue.updated 17'].lastComment.author, 'peggy');
  t.equal(byKey['issue.updated 14'].updatedAt, '2026-11-13T00:00:00Z');
  t.deepEqual([byKey['pr.state 13'].from, byKey['pr.state 13'].to], ['open', 'merged']);
  t.deepEqual([byKey['issue.reactions 12'].delta, byKey['issue.reactions 12'].total], [2, 3]);
  t.equal(byKey['pr.new 16'].bot, true);
  t.deepEqual(byKey['stars.count '], {
    kind: 'stars.count',
    repo: 'example/demo',
    from: 10,
    to: 13,
    delta: 3
  });
  t.deepEqual(byKey['alerts.dependabot '], {
    kind: 'alerts.dependabot',
    repo: 'example/demo',
    from: 1,
    to: 3,
    bySeverity: {high: 2, low: 1}
  });
  t.deepEqual(byKey['ci.conclusion '], {
    kind: 'ci.conclusion',
    repo: 'example/demo',
    from: 'success',
    to: 'failure',
    name: 'CI',
    url: `${WEB}/actions/runs/2`
  });

  const {items, discussions} = entry.snapshot;
  t.deepEqual(Object.keys(items), ['9', '10', '11', '12', '13', '14', '15', '16', '17']);
  t.deepEqual(Object.keys(items[16]), [...Object.keys(storedItem(16, 'x')), 'draft']);
  t.equal(items[11].ownerCommented, true);
  t.notOk(
    calls.some(args => args.at(-1).includes('/reactions')),
    'no reaction list is read: nothing reads who reacted'
  );
  t.equal(items[12].ownerCommented, false);
  t.equal(items[13].state, 'merged');
  t.equal(items[13].reviewComments, 1);
  t.deepEqual(items[15].labels, ['bug']);
  t.deepEqual(items[15].assignees, ['owner']);
  t.equal(items[15].association, 'CONTRIBUTOR', 'the record keeps the author association');
  t.equal(items[11].association, null, 'and none when GitHub sent none');
  t.equal(discussions[6].association, 'NONE');
  t.equal(discussions[6].ownerReacted, false);
  t.equal(discussions[5].lastComment.author, 'quinn');
  t.equal(entry.snapshot.window.since, BASE_TIME);
  t.deepEqual(Object.keys(entry.snapshot.releases), ['100', '101']);
  t.equal(entry.summary.openItems, 5);
  t.equal(entry.summary.advisoriesWithoutCve, 1);
  t.equal(entry.summary.events, 26);
  const asked = calls.map(args => args.at(-1)).find(route => route.includes('since='));
  const since = decodeURIComponent(/since=([^&]+)/.exec(asked)[1]);
  t.ok(since < BASE_TIME, 'the window asked for overlaps the last one');
  // gh api sends a POST for -X, --method, or --input, and for any field (-f, -F) on a REST route.
  t.ok(
    calls.every(args => !args.some(a => /^(?:-X|--method|--input)$/.test(a))),
    'no call names a method or a body'
  );
  t.ok(
    calls.every(
      args => args[1] === 'graphql' || !args.some(a => /^(?:-f|-F|--field|--raw-field)$/.test(a))
    ),
    'fields go only with the GraphQL query'
  );
  const query = calls.find(args => args[1] === 'graphql');
  t.notOk(/\bmutation\b/i.test(query.join(' ')), 'the GraphQL text is a query');
  t.ok(
    /\bauthorAssociation\b/.test(query.join(' ')),
    "the query asks a discussion's author association"
  );
});

const EVENT_CASES = [
  {
    kind: 'advisory.state',
    repo: 'owner/alpha',
    id: 'GHSA-bbbb-bbbb-bbbb',
    summary: 'Slow on long keys',
    severity: 'medium',
    from: 'triage',
    to: 'published'
  },
  {
    kind: 'advisory.cveAssigned',
    repo: 'owner/alpha',
    id: 'GHSA-aaaa-aaaa-aaaa',
    summary: 'Crash on deep input',
    severity: 'high',
    cveId: 'CVE-2026-2000'
  },
  {
    kind: 'pr.state',
    repo: 'owner/alpha',
    number: 16,
    title: 'Bump marked',
    author: 'dependabot[bot]',
    bot: true,
    from: 'open',
    to: 'merged'
  },
  {
    kind: 'issue.comments',
    repo: 'owner/alpha',
    number: 11,
    title: 'Gets comments',
    author: 'mallory',
    bot: false,
    delta: 1,
    total: 3,
    lastComment: {author: 'ivan', at: '2026-11-15T00:00:00Z', excerpt: 'Same here.'}
  },
  {
    kind: 'discussion.comments',
    repo: 'owner/alpha',
    number: 5,
    title: 'Roadmap',
    author: 'owner',
    bot: false,
    delta: 2,
    total: 2,
    lastComment: null
  },
  {
    kind: 'issue.reactions',
    repo: 'owner/alpha',
    number: 12,
    title: 'Gets reactions',
    author: 'mallory',
    bot: false,
    delta: -1,
    total: 2
  },
  {
    kind: 'pr.reactions',
    repo: 'owner/alpha',
    number: 13,
    title: 'Will merge',
    author: 'mallory',
    bot: false,
    delta: 3,
    total: 3
  },
  {
    kind: 'issue.updated',
    repo: 'owner/alpha',
    number: 17,
    title: 'Older, never seen',
    author: 'oscar',
    bot: false,
    excerpt: 'It fails on the second run.',
    note: 'not in baseline'
  },
  {kind: 'issue.updated', repo: 'owner/alpha', number: 14, title: 'Edited', author: null},
  {
    kind: 'discussion.new',
    repo: 'owner/alpha',
    number: 6,
    title: 'How do I stream?',
    author: 'rita',
    bot: false,
    excerpt: 'A question about streams.'
  },
  {kind: 'fork.new', repo: 'owner/alpha', login: 'gina', fullName: 'gina/alpha'},
  {kind: 'fork.removed', repo: 'owner/alpha', login: 'bob', fullName: 'bob/alpha'},
  {kind: 'star.new', repo: 'owner/alpha', login: 'ann'},
  {kind: 'watcher.removed', repo: 'owner/alpha', login: 'dave'},
  {kind: 'stars.count', repo: 'owner/alpha', from: 10, to: 13, delta: 3},
  {kind: 'forks.count', repo: 'owner/alpha', from: null, to: 3},
  {kind: 'watchers.count', repo: 'owner/alpha', from: 4, to: 3},
  {kind: 'release.new', repo: 'owner/alpha', id: 101, tag: '1.1.0', name: 'Release 1.1.0'},
  {kind: 'release.published', repo: 'owner/alpha', id: 100, tag: '1.0.0', name: null},
  {kind: 'alerts.codeScanning', repo: 'owner/alpha', from: 2, to: 1, bySeverity: {}},
  {kind: 'ci.conclusion', repo: 'owner/alpha', from: 'success', to: 'failure', name: 'CI'},
  {kind: 'package.dependents', repo: 'owner/alpha', package: 'alpha', from: 40, to: 43, delta: 3},
  {kind: 'other.kind', repo: 'owner/alpha', value: 1}
];

// Each kind's line for an entry holding EVENT_CASES and no snapshot, as stored runs print it.
const EVENT_LINES = [
  'advisory.state GHSA-bbbb-bbbb-bbbb triage → published — Slow on long keys',
  'advisory.cveAssigned GHSA-aaaa-aaaa-aaaa CVE-2026-2000 — Crash on deep input',
  'pr.state #16 by dependabot[bot] (bot) — Bump marked (open → merged)',
  'issue.comments #11 by mallory — Gets comments (+1 comment, last ivan: "Same here.")',
  'discussion.comments #5 by owner — Roadmap (+2 comments)',
  'issue.reactions #12 by mallory — Gets reactions (-1 reaction)',
  'pr.reactions #13 by mallory — Will merge (+3 reactions)',
  'issue.updated #17 by oscar — Older, never seen (not in baseline) — It fails on the second run.',
  'issue.updated #14 — Edited',
  'discussion.new #6 by rita — How do I stream? — A question about streams.',
  'fork.new gina (gina/alpha)',
  'fork.removed bob (bob/alpha)',
  'star.new ann',
  'watcher.removed dave',
  'stars.count 10 → 13',
  'forks.count null → 3',
  'watchers.count 4 → 3',
  'release.new 1.1.0 — Release 1.1.0',
  'release.published 1.0.0',
  'alerts.codeScanning 2 → 1 open',
  'ci CI: success → failure',
  'package.dependents alpha 40 → 43',
  'other.kind {"kind":"other.kind","repo":"owner/alpha","value":1}'
];

test('an advisory GitHub shows to a few stays out until it is published or the repository opted in', async t => {
  const advisory = (id, state, extra = {}) => ({
    ghsa_id: `GHSA-${id}`,
    cve_id: null,
    state,
    severity: 'high',
    summary: `Hole ${id}`,
    published_at: null,
    updated_at: '2026-11-09T00:00:00Z',
    html_url: adv(`GHSA-${id}`),
    ...extra
  });
  const published = {published_at: '2026-11-10T00:00:00Z', cve_id: 'CVE-2026-1'};
  const routes = quietRoutes();
  routes[`${R}/security-advisories`] = [
    advisory('reported', 'triage'),
    advisory('draft', 'draft', {cve_id: 'CVE-2026-2'}),
    advisory('refused', 'closed'),
    advisory('public', 'published', published),
    advisory('withdrawn', 'withdrawn', published)
  ];
  const isOptedIn = path => path === 'example/demo';
  const entry = await collect(ghStub(routes).gh);
  t.deepEqual(Object.keys(entry.snapshot.advisories), ['GHSA-public', 'GHSA-withdrawn']);
  t.deepEqual(entry.withheld, {
    what: '2 unpublished security advisories (1 with a CVE)',
    url: `${WEB}/security/advisories`
  });
  t.notOk(/reported|draft|refused/.test(JSON.stringify(entry.snapshot)));
  const read = await collect(ghStub(routes).gh, {isOptedIn});
  t.equal(Object.keys(read.snapshot.advisories).length, 5);
  t.equal(read.withheld, undefined);

  // What an older release stored leaves the baseline, with no event.
  const after = await collect(ghStub(routes).gh, {baseline: read.snapshot});
  t.deepEqual(after.events, []);
  t.equal(Object.keys(after.snapshot.advisories).length, 2);

  routes[`${R}/security-advisories`] = [advisory('draft', 'published', published)];
  const [event, ...rest] = (await collect(ghStub(routes).gh, {baseline: entry.snapshot})).events;
  t.deepEqual(rest, []);
  t.match(event, {kind: 'advisory.new', id: 'GHSA-draft', cveId: 'CVE-2026-1'});
  routes[`${R}/security-advisories`] = [advisory('reported', 'triage')];
  t.equal(
    (await collect(ghStub(routes).gh)).withheld.what,
    '1 unpublished security advisory',
    'with no CVE, none is named'
  );
});

test("a new comment on an advisory is reported, though it moves no time of the advisory's", async t => {
  const updated_at = '2026-11-09T21:07:53Z';
  const advisory = comments => ({
    ghsa_id: 'GHSA-aaaa-aaaa-aaaa',
    cve_id: null,
    state: 'closed',
    severity: 'low',
    summary: 'Crash on deep input',
    published_at: null,
    updated_at,
    html_url: adv('GHSA-aaaa-aaaa-aaaa'),
    ...(comments === undefined ? {} : {comments})
  });
  const entryOf = async (before, after) => {
    const routes = quietRoutes();
    routes[`${R}/security-advisories`] = [advisory(before)];
    const {snapshot: baseline} = await collect(ghStub(routes).gh, {tracked: true});
    routes[`${R}/security-advisories`] = [advisory(after)];
    return collect(ghStub(routes).gh, {baseline, tracked: true});
  };
  const entry = await entryOf(1, 3);
  const [event, ...rest] = entry.events;
  t.deepEqual(rest, []);
  t.match(event, {kind: 'advisory.comments', id: 'GHSA-aaaa-aaaa-aaaa', delta: 2, total: 3});
  t.equal(
    eventLine(event),
    'advisory.comments GHSA-aaaa-aaaa-aaaa (+2 comments) — Crash on deep input'
  );
  t.deepEqual((await entryOf(3, 3)).events, []);
  t.deepEqual(
    (await entryOf(undefined, 3)).events,
    [],
    'a baseline that kept no count knows none is new'
  );
  t.matchString(
    renderBrief(digestOf([entry], {ghUser: 'owner'})),
    /advisory GHSA-aaaa-aaaa-aaaa got 2 new comments/
  );
});

test('a reply under a discussion comment is a comment, with its author and its text', async t => {
  const post = (login, updatedAt, body, extra = {}) => ({
    updatedAt,
    body,
    author: {login},
    reactions: {totalCount: 0},
    viewerDidAuthor: login === 'owner',
    ...extra
  });
  const opening = post('quinn', '2026-11-10T00:00:00Z', 'Streaming, please.');
  const replies = [
    post('owner', '2026-11-15T00:00:00Z', 'Soon.'),
    post('rita', '2026-11-15T01:00:00Z', 'Thank you!')
  ];
  const collectAt = async (count, updatedAt, baseline) => {
    const routes = quietRoutes({has_discussions: true});
    const whole = [];
    routes.graphql = (route, args) => {
      const nodes = [{...opening, replies: {totalCount: count, nodes: replies.slice(0, count)}}];
      const discussion = {
        number: 5,
        title: 'Roadmap',
        url: `${WEB}/discussions/5`,
        body: 'What comes next.',
        createdAt: '2026-10-01T00:00:00Z',
        updatedAt,
        closed: false,
        isAnswered: null,
        author: {login: 'owner', __typename: 'User'},
        category: {name: 'Ideas'},
        reactions: {totalCount: 0},
        reactionGroups: [],
        comments: {totalCount: 1, nodes}
      };
      const number = args.find(arg => arg.startsWith('number='));
      if (number) whole.push(number);
      const discussions = {pageInfo: {hasNextPage: false, endCursor: null}, nodes: [discussion]};
      return ok({data: {repository: number ? {discussion} : {discussions}}});
    };
    const entry = await collect(ghStub(routes).gh, {baseline, lean: true});
    t.deepEqual(entry.errors, []);
    return {...entry, whole, discussion: entry.snapshot.discussions[5]};
  };
  const before = await collectAt(0, '2026-11-10T00:00:00Z', null);
  const after = await collectAt(2, '2026-11-15T01:00:00Z', before.snapshot);
  t.equal(after.events.length, 1);
  t.match(after.events[0], {kind: 'discussion.comments', number: 5, delta: 2, total: 3});
  t.match(after.events[0].lastComment, {author: 'rita', excerpt: 'Thank you!'});
  t.equal(after.discussion.ownerCommented, true, 'in a reply');
  t.deepEqual(after.whole, ['number=5'], 'the one that moved is read whole');

  const quiet = await collectAt(2, '2026-11-15T01:00:00Z', after.snapshot);
  t.deepEqual([quiet.events, quiet.whole], [[], []], 'one that did not is not');
  t.deepEqual(quiet.discussion, after.discussion, 'and keeps what was read of it');

  const uncounted = structuredClone(after.snapshot);
  delete uncounted.discussions[5].replies;
  const upgraded = await collectAt(2, '2026-11-15T01:00:00Z', uncounted);
  t.deepEqual(upgraded.events, [], 'a baseline that kept no count of replies knows none is new');
});

test('eventLine prints each kind as a stored run shows it', t => {
  t.deepEqual(EVENT_CASES.map(eventLine), EVENT_LINES);
});

test('diff: login lists, counts alone, a discussion closing, reactions with no scan', t => {
  const base = {
    collectedAt: BASE_TIME,
    meta: {stars: 2, forks: 1, watchers: 1},
    advisories: {},
    items: {
      3: {
        state: 'open',
        comments: 70,
        reviewComments: 0,
        reactions: 1,
        commentReactions: null,
        updatedAt: 'a'
      }
    },
    discussions: {4: {title: 'Q', closed: false, comments: 0, reactions: 0, commentReactions: 0}},
    forks: null,
    watchers: null,
    stars: ['ann', 'ben'],
    releases: {},
    alerts: {dependabot: {unavailable: 'off', status: 403}},
    ci: null
  };
  const now = {
    ...base,
    meta: {stars: 2, forks: 2, watchers: 3},
    items: {3: {...base.items[3], reactions: 4, updatedAt: 'b'}},
    discussions: {4: {...base.discussions[4], closed: true}},
    stars: ['ann', 'cat'],
    alerts: {dependabot: {open: 2, bySeverity: {low: 2}}}
  };
  t.deepEqual(diff(base, now, 'example/demo'), [
    {
      kind: 'issue.reactions',
      repo: 'example/demo',
      number: 3,
      title: undefined,
      author: undefined,
      bot: false,
      url: undefined,
      delta: 3,
      total: 4
    },
    {
      kind: 'discussion.state',
      repo: 'example/demo',
      number: 4,
      title: 'Q',
      author: undefined,
      bot: false,
      url: undefined,
      from: 'open',
      to: 'closed'
    },
    {kind: 'forks.count', repo: 'example/demo', from: 1, to: 2},
    {kind: 'star.new', repo: 'example/demo', login: 'cat'},
    {kind: 'star.removed', repo: 'example/demo', login: 'ben'},
    {kind: 'watchers.count', repo: 'example/demo', from: 1, to: 3}
  ]);
  t.deepEqual(diff(null, now, 'example/demo'), []);
});

test('a private repository is read only when tracked, and without its advisories', async t => {
  const routes = quietRoutes({private: true});
  delete routes[`${R}/security-advisories`];
  const {gh, calls} = ghStub(routes);
  t.deepEqual(await collect(gh), {
    repo: 'example/demo',
    project: 'demo',
    skipped: true,
    reason: 'private',
    events: [],
    summary: {events: 0}
  });
  t.equal(calls.length, 1, 'nothing past the repository is read');

  const entry = await collect(gh, {tracked: true});
  t.equal(entry.firstRun, true);
  t.deepEqual(entry.errors, []);
  t.deepEqual(entry.snapshot.advisories, {});

  const isOptedIn = path => path === 'example/demo';
  t.equal((await collect(gh, {isOptedIn})).skipped, undefined);
  const moved = ghStub(quietRoutes({private: true, full_name: 'ann/demo'}));
  const elsewhere = await collect(moved.gh, {isOptedIn});
  t.deepEqual(
    [elsewhere.skipped, elsewhere.repo],
    [true, 'ann/demo'],
    'one that moved is held against its new address'
  );
});

test('a repository that cannot be read is an error entry', async t => {
  const {gh} = ghStub({});
  t.deepEqual(await collect(gh), {
    repo: 'example/demo',
    project: 'demo',
    error: {status: 404, message: 'Not Found'},
    events: [],
    summary: {events: 0}
  });
  const missing = await collect(args => runGh(args, {bin: 'pc-test-no-such-gh'}));
  t.matchString(missing.error.message, /not installed/);
});

test('a partial failure is listed and the read goes on', async t => {
  const routes = quietRoutes();
  routes[`${R}/releases`] = () => httpError(502, 'Bad Gateway');
  routes[`${R}/dependabot/alerts?state=open`] = () => {
    const {out, err} = httpError(403, 'Dependabot alerts are disabled for this repository.');
    return {
      code: 1,
      out: `HTTP/2.0 403 Forbidden\r\nContent-Type: application/json\r\n\r\n${out}`,
      err
    };
  };
  const {gh} = ghStub(routes);
  const entry = await collect(gh);
  t.deepEqual(entry.errors, [{where: 'releases', status: 502, message: 'Bad Gateway'}]);
  t.deepEqual(entry.snapshot.unread, ['releases']);
  t.deepEqual(entry.snapshot.alerts.dependabot, {
    unavailable: 'Dependabot alerts are disabled for this repository.',
    status: 403
  });
});

test("an alert count that one member can read stands through another's look, with its date", async t => {
  const DEPENDABOT = `${R}/dependabot/alerts?state=open`;
  const alerts = n => Array.from({length: n}, () => ({security_advisory: {severity: 'high'}}));
  const routes = {...quietRoutes(), [DEPENDABOT]: alerts(3)};
  const look = (answer, baseline, extra = {}) =>
    collect(ghStub({...routes, [DEPENDABOT]: answer}).gh, {baseline, ...extra});
  const refused = (status, message) => () => {
    const {out, err} = httpError(status, message);
    return {code: 1, out: `HTTP/2.0 ${status}\r\n\r\n${out}`, err};
  };
  const NO_ACCESS = refused(403, 'You are not authorized to perform this operation.');

  const ann = await look(alerts(3), null, {now: Date.parse(BASE_TIME)});
  const kept = {open: 3, bySeverity: {high: 3}, asOf: BASE_TIME};
  const bo = await look(NO_ACCESS, ann.snapshot);
  t.deepEqual(bo.snapshot.alerts.dependabot, kept);
  t.deepEqual(bo.events, []);
  const down = await look(refused(502, 'Bad Gateway'), bo.snapshot, {now: NOW + 1000});
  t.deepEqual(down.snapshot.alerts.dependabot, kept, 'the date of the read, through a second look');
  const later = await look(alerts(5), down.snapshot);
  t.deepEqual(
    later.events.map(({kind, from, to}) => [kind, from, to]),
    [['alerts.dependabot', 3, 5]],
    'the next who can read it compares with the last count'
  );
  t.equal(later.snapshot.alerts.dependabot.asOf, undefined);

  for (const [status, message] of [
    [403, 'Dependabot alerts are disabled for this repository.'],
    [403, 'Advanced Security must be enabled for this repository to use code scanning.'],
    [403, 'Code scanning is not enabled for this repository.'],
    [403, 'Dependabot alerts are not available for archived repositories.'],
    [404, 'no analysis found']
  ])
    t.deepEqual(
      (await look(refused(status, message), ann.snapshot)).snapshot.alerts.dependabot,
      {unavailable: message, status},
      'a feature that is off has no count'
    );
  t.equal((await look(NO_ACCESS, null)).snapshot.alerts.dependabot.open, undefined, 'none to keep');
});

test('an Enterprise Server repository is read at its host, with no advisories asked', async t => {
  const SERVER = 'github.example.com';
  const page2 = `${R}/dependabot/alerts?state=open&per_page=100&page=2`;
  const atServer = (data, next) => ({
    code: 0,
    out: `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n${next ? `Link: <https://${SERVER}/api/v3/${next}>; rel="next"\r\n` : ''}\r\n${JSON.stringify(data)}`,
    err: ''
  });
  const routes = quietRoutes();
  routes[`${R}/dependabot/alerts?state=open`] = route =>
    route.includes('page=2')
      ? atServer([{security_advisory: {severity: 'low'}}])
      : atServer([{security_advisory: {severity: 'high'}}], page2);
  const {gh, calls} = ghStub(routes);
  const entry = await collect(gh, {host: SERVER, server: true});
  const api = calls.filter(args => args[0] === 'api');
  t.ok(api.length > 0);
  t.ok(
    api.every(args => args.join(' ').includes(`--hostname ${SERVER}`)),
    'every call names the host'
  );
  t.notOk(
    api.some(args => args.at(-1).includes('security-advisories')),
    'Enterprise Server has no advisories to ask'
  );
  t.deepEqual([entry.host, entry.snapshot.host], [SERVER, SERVER], 'the stored view names it too');
  t.deepEqual(entry.absent, ['advisories']);
  routes[`${R}/code-scanning/alerts?state=open`] = () => httpError(403, 'must be enabled');
  const unscanned = await collect(ghStub(routes).gh, {host: SERVER, server: true});
  t.deepEqual(unscanned.absent, ['advisories', 'codeScanning'], 'and a scan it has no license for');
  t.equal(entry.snapshot.alerts.dependabot.open, 2, "the next page from the server's own link");
  const signIn = ghStub({user: {login: 'me'}});
  t.deepEqual(await ghLogin(signIn.gh, SERVER), {login: 'me'});
  t.deepEqual(
    signIn.calls.map(args => args.join(' ')),
    [`auth status --hostname ${SERVER}`, `api --hostname ${SERVER} user`],
    "the sign-in asks the server's own host"
  );
});

test("a lean collection, /pickup's, reads comments only for what moved, and leaves forks and watchers to the sweep", async t => {
  const pr = (number, extra) =>
    apiIssue(number, {pull_request: {url: 'x'}, user: {login: 'dev', type: 'User'}, ...extra});
  const listed = [apiIssue(1, {comments: 2}), apiIssue(2, {comments: 1}), pr(3, {comments: 1})];
  const routes = quietRoutes({forks_count: 4, subscribers_count: 2});
  routes[`${R}/issues?state=open`] = listed;
  routes[`${R}/issues?state=all`] = listed;
  const first = ghStub(routes);
  const entry = await collect(first.gh, {lean: true});
  t.notOk(
    first.calls.some(args => /\/comments|\/forks|\/subscribers/.test(args.at(-1))),
    'a first lean collection reads no comments, forks, or watchers'
  );
  t.deepEqual([entry.snapshot.forks, entry.snapshot.watchers], [null, null], 'no names read');
  t.equal(entry.snapshot.items[3].reviewComments, null, 'an unread review count is unknown');
  t.equal(entry.snapshot.items[1].lastComment, null);

  const moved = [
    apiIssue(1, {comments: 2}),
    apiIssue(2, {comments: 2, updated_at: '2026-11-10T00:00:00Z'}),
    pr(3, {comments: 2, updated_at: '2026-11-10T00:00:00Z'})
  ];
  const later = quietRoutes({forks_count: 5, subscribers_count: 2});
  later[`${R}/issues?state=open`] = moved;
  later[`${R}/issues?state=all`] = moved.slice(1);
  later[`${R}/issues/2/comments`] = [
    comment('ann', 'one', '2026-11-02T00:00:00Z'),
    comment('bo', 'two', '2026-11-10T00:00:00Z')
  ];
  later[`${R}/issues/3/comments`] = [
    comment('cy', 'a', '2026-11-02T00:00:00Z'),
    comment('cy', 'b', '2026-11-10T00:00:00Z')
  ];
  later[`${R}/pulls/3/comments`] = [
    comment('dee', 'nit', '2026-11-09T00:00:00Z'),
    comment('dee', 'nit', '2026-11-09T00:00:00Z')
  ];
  const second = ghStub(later);
  const next = await collect(second.gh, {lean: true, baseline: entry.snapshot});
  t.deepEqual(
    second.calls
      .map(args => args.at(-1))
      .filter(route => route.includes('/comments'))
      .map(route => route.replace(PARAMS, ''))
      .sort(),
    [`${R}/issues/2/comments`, `${R}/issues/3/comments`, `${R}/pulls/3/comments`],
    'only the items that moved are read'
  );
  const byKey = Object.fromEntries(next.events.map(e => [`${e.kind} ${e.number ?? ''}`, e]));
  t.deepEqual(
    [byKey['issue.comments 2']?.delta, byKey['pr.comments 3']?.delta],
    [1, 1],
    "a review count the baseline did not read compares the issue's comments alone"
  );
  t.equal(next.snapshot.items[3].reviewComments, 2);
  t.notOk(
    second.calls.some(args => args.at(-1).includes('/issues?state=open')),
    'with a baseline, the open list is not read'
  );
  t.deepEqual(
    next.snapshot.items[1],
    entry.snapshot.items[1],
    'an open item that did not move is carried as stored'
  );
  t.equal(
    next.snapshot.meta.forks,
    4,
    'a fork count is carried, so the fleet sweep, which shares the baseline, names who forked'
  );
  t.equal(byKey['forks.count '], undefined);
  const named = {
    ...entry.snapshot,
    meta: {...entry.snapshot.meta, stars: 7},
    forks: [{login: 'fan', fullName: 'fan/demo'}],
    watchers: ['w'],
    stars: ['ann', 'ben']
  };
  const kept = await collect(ghStub(later).gh, {lean: true, baseline: named});
  t.deepEqual(
    [kept.snapshot.forks, kept.snapshot.watchers, kept.snapshot.stars],
    [named.forks, named.watchers, named.stars],
    'stored names are carried, never dropped'
  );
  t.equal(kept.snapshot.meta.stars, 7, 'with their count, so the next sweep reads who is new');
});

test('an item list that fails leaves nothing to store, so the next look reads its window again', async t => {
  const routes = quietRoutes();
  routes[`${R}/issues?state=open`] = [apiIssue(1)];
  const {snapshot: baseline} = await collect(ghStub(routes).gh, {
    lean: true,
    now: Date.parse(BASE_TIME)
  });
  const down = () => httpError(502, 'Bad Gateway');
  for (const [list, options] of [
    [`${R}/issues?state=all`, {}],
    [`${R}/issues?state=open`, {fresh: true}]
  ]) {
    const {gh} = ghStub({...routes, [list]: down});
    const entry = await collect(gh, {lean: true, baseline, ...options});
    t.equal(entry.snapshot, undefined, list);
    t.deepEqual(entry.error, {status: 502, message: 'Bad Gateway'});
  }
});

const oneRelease = {
  id: 100,
  tag_name: '1.0.0',
  name: null,
  published_at: '2026-11-01T00:00:00Z',
  html_url: 'x'
};
const oneAdvisory = (id, extra = {}) => ({
  ghsa_id: id,
  cve_id: null,
  state: 'published',
  severity: 'low',
  summary: 's',
  published_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
  html_url: adv(id),
  ...extra
});
const talk = {
  data: {
    repository: {
      discussions: {
        pageInfo: {hasNextPage: false, endCursor: null},
        nodes: [
          {
            number: 5,
            title: 'T',
            body: '',
            createdAt: '2026-11-01T00:00:00Z',
            updatedAt: '2026-11-01T00:00:00Z',
            closed: false,
            isAnswered: null,
            reactions: {totalCount: 0},
            comments: {totalCount: 0, nodes: []},
            url: 'd'
          }
        ]
      }
    }
  }
};

test('a section that fails keeps what was stored, and one with nothing stored is news to nobody', async t => {
  const routes = quietRoutes({has_discussions: true});
  routes[`${R}/releases`] = [oneRelease];
  routes[`${R}/security-advisories`] = [oneAdvisory('GHSA-aaaa-aaaa-aaaa')];
  routes.graphql = talk;
  routes[TIP_RUNS] = {workflow_runs: [ciRun('push', 'success', '2026-11-14T00:00:00Z')]};
  const down = {...routes};
  for (const route of [`${R}/releases`, `${R}/security-advisories`, 'graphql', TIP_RUNS])
    down[route] = () => httpError(502, 'Bad Gateway');
  const later = {
    ...routes,
    [TIP_RUNS]: {workflow_runs: [ciRun('push', 'failure', '2026-11-15T00:00:00Z')]},
    [jobsOf('2026-11-15T00:00:00Z')]: jobList([job('Tests', 'failure')])
  };
  const kindsAfter = async baseline =>
    (await collect(ghStub(later).gh, {baseline})).events.map(e => e.kind);

  const first = (await collect(ghStub(routes).gh)).snapshot;
  const outage = await collect(ghStub(down).gh, {baseline: first});
  t.deepEqual(outage.events, []);
  t.deepEqual(outage.errors.map(e => e.where).sort(), [
    'advisories',
    'ci',
    'discussions',
    'releases'
  ]);
  for (const part of ['advisories', 'discussions', 'releases', 'ci'])
    t.deepEqual(outage.snapshot[part], first[part], part);
  t.equal(outage.snapshot.unread, undefined, 'what stands was read once');
  t.deepEqual(await kindsAfter(outage.snapshot), ['ci.conclusion']);

  const blind = (await collect(ghStub(down).gh)).snapshot;
  t.deepEqual(blind.unread.toSorted(), ['advisories', 'discussions', 'releases']);
  t.deepEqual(
    [blind.advisories, blind.discussions, blind.releases],
    [{}, {}, {}],
    'the same shape'
  );
  const still = (await collect(ghStub(down).gh, {baseline: blind})).snapshot;
  t.deepEqual(still.unread.toSorted(), blind.unread.toSorted());
  t.deepEqual(await kindsAfter(still), []);

  const gone = {...routes, [`${R}/releases`]: () => httpError(404, 'Not Found')};
  const none = await collect(ghStub(gone).gh, {baseline: first});
  t.deepEqual([none.snapshot.releases, none.snapshot.unread], [{}, undefined], 'a 404 is none');
});

test('an unpublished advisory is not carried through a failed read once no admin opts the repository in', async t => {
  const routes = quietRoutes();
  routes[`${R}/security-advisories`] = [
    oneAdvisory('GHSA-aaaa-aaaa-aaaa'),
    oneAdvisory('GHSA-dddd-dddd-dddd', {state: 'draft', published_at: null})
  ];
  const isOptedIn = () => true;
  const {snapshot: baseline} = await collect(ghStub(routes).gh, {isOptedIn});
  routes[`${R}/security-advisories`] = () => httpError(502, 'Bad Gateway');
  const idsIn = async options =>
    Object.keys(
      (await collect(ghStub(routes).gh, {baseline, ...options})).snapshot.advisories
    ).sort();
  t.deepEqual(await idsIn({isOptedIn}), ['GHSA-aaaa-aaaa-aaaa', 'GHSA-dddd-dddd-dddd']);
  t.deepEqual(await idsIn({}), ['GHSA-aaaa-aaaa-aaaa']);
});

test("advisories are walked by the list's own cursor, each read once", async t => {
  const routes = quietRoutes();
  const page = Array.from({length: 100}, (_, i) => oneAdvisory(`GHSA-${i}`));
  // As GitHub does: `page=` is ignored, and the next page is the Link header's.
  routes[`${R}/security-advisories`] = (route, args) => {
    const rest = route.includes('after=c1');
    const data = rest ? [oneAdvisory('GHSA-100')] : page;
    if (args[1] !== '-i') return ok(data);
    return withHead(data, rest ? null : `${R}/security-advisories?per_page=100&after=c1`);
  };
  const {gh, calls} = ghStub(routes);
  const {snapshot} = await collect(gh);
  t.equal(Object.keys(snapshot.advisories).length, 101);
  t.equal(calls.filter(args => args.at(-1).includes('security-advisories')).length, 2);
});

test('a list longer than the walk reads is said to be cut', async t => {
  const routes = quietRoutes();
  const page = Array.from({length: 100}, (_, i) => apiIssue(i + 1));
  routes[`${R}/issues?state=open`] = page;
  const {gh, calls} = ghStub(routes);
  const entry = await collect(gh, {lean: true});
  t.deepEqual(entry.errors, [
    {where: 'issues:open', status: null, message: 'only the first 5,000 were read'}
  ]);
  t.equal(calls.filter(args => args.at(-1).includes('issues?state=open')).length, 50);
});

test('names in digits go to GraphQL as text, and a number as a number', async t => {
  const at = 'repos/1024/2048';
  const routes = Object.fromEntries(
    Object.entries(quietRoutes({has_discussions: true})).map(([route, answer]) => [
      route.replace(R, at),
      answer
    ])
  );
  const [node] = talk.data.repository.discussions.nodes;
  const replied = {
    ...node,
    comments: {
      totalCount: 1,
      nodes: [{updatedAt: node.updatedAt, reactions: {totalCount: 0}, replies: {totalCount: 1}}]
    }
  };
  const answer = structuredClone(talk);
  answer.data.repository.discussions.nodes = [replied];
  answer.data.repository.discussion = {comments: {nodes: []}};
  routes.graphql = answer;
  const {gh, calls} = ghStub(routes);
  const {snapshot} = await collect(gh, {owner: '1024', name: '2048'});
  await collect(gh, {owner: '1024', name: '2048', baseline: {...snapshot, discussions: {}}});
  const queries = calls.filter(args => args[1] === 'graphql');
  const flagOf = (query, field) => query[query.indexOf(field) - 1];
  for (const query of queries)
    t.deepEqual(
      ['owner=1024', 'name=2048'].map(field => flagOf(query, field)),
      ['-f', '-f']
    );
  t.equal(flagOf(queries.at(-1), 'number=5'), '-F');
});

test('a thread that the forge listed late is still new, and one read twice is no event', async t => {
  const routes = quietRoutes();
  const seen = apiIssue(1, {
    created_at: '2026-11-09T23:57:00Z',
    updated_at: '2026-11-09T23:57:00Z'
  });
  const late = apiIssue(2, {
    created_at: '2026-11-09T23:58:00Z',
    updated_at: '2026-11-09T23:58:00Z'
  });
  routes[`${R}/issues?state=open`] = [seen];
  const now = Date.parse(BASE_TIME);
  const {snapshot: baseline} = await collect(ghStub(routes).gh, {lean: true, now});
  // As GitHub does: what moved at the time asked for or after it.
  routes[`${R}/issues?state=all`] = route => {
    const since = decodeURIComponent(/since=([^&]+)/.exec(route)[1]);
    return ok([seen, late].filter(it => Date.parse(it.updated_at) >= Date.parse(since)));
  };
  const next = await collect(ghStub(routes).gh, {lean: true, baseline});
  t.deepEqual(
    next.events.map(e => `${e.kind} ${e.number}`),
    ['issue.new 2']
  );
  t.equal(next.snapshot.window.since, BASE_TIME, 'the record names the last look');
});

/** `gh` with a turn of the loop at each call, and the most calls it had at once. */
const slowly = gh => {
  const seen = {most: 0};
  let running = 0;
  return {
    seen,
    gh: async args => {
      seen.most = Math.max(seen.most, ++running);
      await new Promise(resolve => setTimeout(resolve, 2));
      --running;
      return gh(args);
    }
  };
};

test("a lean collection makes a few calls at once, and a sweep's makes one", async t => {
  const routes = movedRoutes();
  const looks = {};
  for (const lean of [true, false]) {
    const {gh, seen} = slowly(ghStub(routes).gh);
    const entry = await collect(gh, {lean, baseline: baselineFixture(), tracked: true});
    t.equal(entry.error, undefined);
    looks[lean] = seen.most;
  }
  t.deepEqual(looks, {true: 4, false: 1}, 'a sweep reads several repositories at once');
});

test('a first look asks at once for the pages that the open threads fill', async t => {
  const routes = quietRoutes({open_issues_count: 250});
  const all = Array.from({length: 250}, (_, i) => apiIssue(i + 1));
  const pages = [];
  let running = 0;
  let most = 0;
  routes[`${R}/issues?state=open`] = async route => {
    const page = Number(/[?&]page=(\d+)/.exec(route)[1]);
    pages.push(page);
    most = Math.max(most, ++running);
    await new Promise(resolve => setTimeout(resolve, 5));
    --running;
    return ok(all.slice((page - 1) * 100, page * 100));
  };
  const entry = await collect(ghStub(routes).gh, {lean: true});
  t.deepEqual([pages, most], [[1, 2, 3], 3]);
  t.equal(Object.keys(entry.snapshot.items).length, 250);

  // A count from before more were opened: the walk goes on while the last page is full.
  pages.length = 0;
  routes[R] = {...routes[R], open_issues_count: 200};
  const more = await collect(ghStub(routes).gh, {lean: true});
  t.deepEqual([pages, Object.keys(more.snapshot.items).length], [[1, 2, 3], 250]);
});

test('a later look reads the discussions down to the last one that moved, and carries the rest', async t => {
  const [node] = talk.data.repository.discussions.nodes;
  const talkOf = (number, updatedAt, extra = {}) => ({...node, number, updatedAt, ...extra});
  const old = '2026-11-01T00:00:00Z';
  // Three pages of two, the newest first.
  const listed = {
    nodes: [
      talkOf(6, '2026-11-12T00:00:00Z'),
      talkOf(5, old),
      ...[4, 3].map(n => talkOf(n, old)),
      talkOf(2, old, {closed: true}),
      talkOf(1, '2026-06-01T00:00:00Z', {closed: true})
    ]
  };
  let asked = [];
  const routes = quietRoutes({has_discussions: true});
  routes.graphql = (_, args) => {
    const at = Number(/^after=(\d+)$/.exec(args.find(a => a.startsWith('after=')) ?? '')?.[1] ?? 0);
    asked.push(at);
    const nodes = listed.nodes.slice(at, at + 2);
    const pageInfo = {hasNextPage: at + 2 < listed.nodes.length, endCursor: String(at + 2)};
    return ok({data: {repository: {discussions: {pageInfo, nodes}}}});
  };
  const numbersIn = entry => Object.keys(entry.snapshot.discussions);
  const look = options => {
    asked = [];
    return collect(ghStub(routes).gh, {lean: true, ...options});
  };

  const first = await look({now: Date.parse(BASE_TIME)});
  t.deepEqual(
    [asked, numbersIn(first)],
    [
      [0, 2, 4],
      ['1', '2', '3', '4', '5', '6']
    ]
  );
  const baseline = structuredClone(first.snapshot);
  baseline.discussions[6].updatedAt = old;
  const next = await look({baseline});
  t.deepEqual(asked, [0], 'the second page holds nothing that moved');
  t.deepEqual(numbersIn(next), ['1', '2', '3', '4', '5', '6']);
  t.deepEqual(
    next.events.map(e => `${e.kind} ${e.number}`),
    ['discussion.updated 6']
  );

  const sweep = await look({baseline: next.snapshot, lean: false});
  t.deepEqual([asked, sweep.events], [[0, 2, 4], []], 'so a whole read finds none it did not know');

  listed.nodes = listed.nodes.filter(({number}) => number !== 3);
  t.ok(numbersIn(await look({baseline})).includes('3'), 'a deleted one waits for a whole read');
  const whole = await look({baseline, fresh: true});
  t.deepEqual(
    [asked, numbersIn(whole)],
    [
      [0, 2, 4],
      ['1', '2', '4', '5', '6']
    ]
  );
  await look({baseline: {...baseline, discussions: {}, unread: ['discussions']}});
  t.deepEqual(asked, [0, 2, 4], 'and so does a first read of them after one that failed');
});

test('the discussions carried are no more than a whole read holds, the newest', async t => {
  const [node] = talk.data.repository.discussions.nodes;
  const dayOf = n => new Date(Date.parse('2024-01-01T00:00:00Z') + n * 864e5).toISOString();
  const held = Object.fromEntries(
    Array.from({length: 500}, (_, i) => [i + 1, {...node, title: 'T', updatedAt: dayOf(i)}])
  );
  const routes = quietRoutes({has_discussions: true});
  const pageInfo = {hasNextPage: true, endCursor: 'c'};
  const nodes = [
    {...node, number: 501, createdAt: '2026-11-15T00:00:00Z', updatedAt: '2026-11-15T00:00:00Z'},
    {...node, number: 500, updatedAt: dayOf(499)}
  ];
  routes.graphql = {data: {repository: {discussions: {pageInfo, nodes}}}};
  const {snapshot: first} = await collect(ghStub(quietRoutes()).gh, {
    lean: true,
    now: Date.parse(BASE_TIME)
  });
  const {snapshot} = await collect(ghStub(routes).gh, {
    lean: true,
    baseline: {...first, discussions: held}
  });
  const kept = Object.keys(snapshot.discussions);
  t.deepEqual([kept.length, kept[0], kept.at(-1)], [500, '2', '501']);
});

test("the replies of discussions are read with what the threads' comments leave of the cap", async t => {
  const moved = '2026-11-15T00:00:00Z';
  const [node] = talk.data.repository.discussions.nodes;
  const nodes = Array.from({length: 5}, (_, i) => ({
    ...node,
    number: 100 + i,
    updatedAt: moved,
    comments: {
      totalCount: 1,
      nodes: [{updatedAt: moved, reactions: {totalCount: 0}, replies: {totalCount: 1}}]
    }
  }));
  const routes = quietRoutes({has_discussions: true});
  const threads = Array.from({length: 13}, (_, i) =>
    apiIssue(i + 1, {comments: 1, updated_at: moved})
  );
  routes[`${R}/issues?state=all`] = threads;
  for (const {number} of threads) routes[`${R}/issues/${number}/comments`] = [];
  const read = [];
  routes.graphql = (_, args) => {
    const one = args.find(a => a.startsWith('number='));
    if (one) read.push(one);
    const discussions = {pageInfo: {hasNextPage: false, endCursor: null}, nodes};
    return ok({data: {repository: {discussions, discussion: {comments: {nodes: []}}}}});
  };
  const baseline = baselineFixture();
  const {gh} = ghStub(routes);
  const entry = await collect(gh, {
    lean: true,
    baseline: {...baseline, items: {}, discussions: {}}
  });
  t.deepEqual(read.toSorted(), ['number=100', 'number=101']);
  t.equal(entry.summary.commentScan, 'capped');
});

test('forks nobody had read are no news to the first collection that names them', async t => {
  const routes = quietRoutes({forks_count: 1});
  routes[`${R}/forks?sort=newest`] = [
    {owner: {login: 'alice'}, full_name: 'alice/demo', created_at: '2026-01-01T00:00:00Z'}
  ];
  const {snapshot: lean} = await collect(ghStub(routes).gh, {lean: true});
  t.equal(lean.forks, null);
  const whole = await collect(ghStub(routes).gh, {baseline: lean});
  t.deepEqual(whole.events, []);
  t.deepEqual(
    whole.snapshot.forks.map(f => f.login),
    ['alice']
  );

  const refused = {...routes, [`${R}/forks?sort=newest`]: () => httpError(502, 'Bad Gateway')};
  t.equal((await collect(ghStub(refused).gh)).snapshot.forks, null, 'a failed read is not none');
});

test("a fresh lean collection, /pc collect's, reads the open list whole and drops a deleted thread", async t => {
  const routes = quietRoutes();
  routes[`${R}/issues?state=open`] = [apiIssue(1)];
  routes[`${R}/issues?state=all`] = [];
  const baseline = {
    ...(await collect(ghStub(routes).gh, {lean: true})).snapshot,
    collectedAt: '2026-11-10T00:00:00.000Z'
  };
  baseline.items[2] = {...baseline.items[1], title: 'Deleted spam'};
  const carried = await collect(ghStub(routes).gh, {lean: true, baseline});
  t.ok(carried.snapshot.items[2], 'a later lean collection carries what it did not read');
  t.equal(
    carried.snapshot.window.openReadAt,
    baseline.window.openReadAt,
    'and when the list was read whole'
  );
  const fresh = await collect(ghStub(routes).gh, {lean: true, fresh: true, baseline});
  t.equal(
    fresh.snapshot.items[2],
    undefined,
    'a fresh one drops a thread the open list no longer has'
  );
  t.equal(fresh.snapshot.window.openReadAt, fresh.collectedAt);
});

test("another repository's baseline counts as none", async t => {
  const {gh} = ghStub(quietRoutes());
  const entry = await collect(gh, {baseline: {...baselineFixture(), repo: 'example/old'}});
  t.equal(entry.firstRun, true);
  t.equal(entry.replacedBaseline, 'example/old');
  t.deepEqual(entry.events, []);
  const same = await collect(gh, {baseline: {...baselineFixture(), repo: 'Example/Demo'}});
  t.equal(same.firstRun, false);
  t.equal(same.replacedBaseline, undefined);
});

const ciRun = (event, conclusion, created_at, extra = {}) => ({
  id: created_at,
  event,
  name: 'CI',
  status: 'completed',
  conclusion,
  created_at,
  updated_at: created_at,
  html_url: `${WEB}/actions/runs/${created_at}`,
  ...extra
});
const jobsOf = id => `${R}/actions/runs/${id}/jobs`;
const job = (name, conclusion, runner_id = 7) => ({name, conclusion, runner_id});
const jobList = (jobs, total_count = jobs.length) => ({total_count, jobs});
const closedPr = (number, merged_at, sha) => ({number, merged_at, head: {sha}});

test("CI: the runs of the branch's newest commit answer, whatever the list of runs says", async t => {
  const routes = quietRoutes();
  const others = Array.from({length: 12}, (_, i) =>
    ciRun('dynamic', 'success', `2026-11-16T01:00:${10 + i}Z`)
  );
  routes[TIP_RUNS] = {
    workflow_runs: [...others, ciRun('push', 'failure', '2026-11-16T00:00:00Z')]
  };
  routes[`${R}/actions/runs?branch=main`] = {
    workflow_runs: [ciRun('push', 'success', '2026-06-23T00:00:00Z')]
  };
  routes[jobsOf('2026-11-16T00:00:00Z')] = jobList([job('Tests', 'failure')]);
  const {gh, calls} = ghStub(routes);
  const entry = await collect(gh);
  t.deepEqual(entry.errors, []);
  t.equal(entry.snapshot.ci.conclusion, 'failure');
  const asked = calls.map(args => args.at(-1)).filter(route => /actions|pulls\?/.test(route));
  t.equal(asked.length, 2, "and nothing else is asked but the red run's jobs");
  t.matchString(asked[0], /per_page=100/, 'with room for the runs that are not CI');
});

test('CI: a run whose red jobs no machine ran has no result, and carries the last', async t => {
  const collectWith = (runs, jobs, baseline) => {
    const routes = quietRoutes();
    routes[TIP_RUNS] = {workflow_runs: runs};
    for (const [id, list] of Object.entries(jobs)) routes[jobsOf(id)] = list;
    return collect(ghStub(routes).gh, {baseline});
  };
  const at = n => `2026-11-1${n}T00:00:00Z`;
  const passed = await collectWith([ciRun('push', 'success', at(1))], {});
  const red = ciRun('push', 'failure', at(2));
  const unrun = [
    job('Linux', 'success'),
    job('Mac 1', 'cancelled', 0),
    job('Mac 2', 'cancelled', 0)
  ];

  const none = await collectWith([red], {[at(2)]: jobList(unrun)}, passed.snapshot);
  t.deepEqual(none.snapshot.ci, {
    name: 'CI',
    status: 'incomplete',
    conclusion: null,
    updatedAt: at(2),
    htmlUrl: `${WEB}/actions/runs/${at(2)}`,
    unrun: ['Mac 1', 'Mac 2'],
    lastConclusion: 'success'
  });
  t.deepEqual([none.events, none.errors], [[], []], 'no movement');
  const later = await collectWith(
    [ciRun('push', 'failure', at(3))],
    {[at(3)]: jobList([job('Linux', 'failure')])},
    none.snapshot
  );
  t.deepEqual(
    later.events.map(e => [e.kind, e.from, e.to]),
    [['ci.conclusion', 'success', 'failure']],
    'the next failure is told against the last result'
  );
  const needing = jobList([...unrun, job('Deploy', 'skipped', 0)]);
  t.equal((await collectWith([red], {[at(2)]: needing})).snapshot.ci.status, 'incomplete');

  for (const [why, list] of [
    ['a job that ran and failed', jobList([...unrun, job('Windows', 'failure')])],
    ['a job stopped on its machine', jobList([...unrun, job('Windows', 'cancelled')])],
    ['a job refused a machine for another reason', jobList([job('Linux', 'failure', 0)])],
    ['jobs past the page', jobList(unrun, 101)],
    ['no red job', jobList([job('Linux', 'success')])]
  ]) {
    const {ci} = (await collectWith([red], {[at(2)]: list})).snapshot;
    t.deepEqual([ci.conclusion, ci.unrun], ['failure', undefined], why);
  }
  const unread = await collectWith([red], {});
  t.equal(unread.snapshot.ci.conclusion, 'failure');
  t.deepEqual(
    unread.errors.map(e => [e.where, e.status]),
    [['ci:jobs', 404]]
  );

  const own = {[at(2)]: jobList(unrun), [at(3)]: jobList([job('Lint', 'failure')])};
  const lint = ciRun('push', 'failure', at(3), {name: 'Lint', workflow_id: 2});
  const both = [{...red, created_at: at(4), workflow_id: 1}, lint];
  const {ci} = (await collectWith(both, own)).snapshot;
  t.deepEqual([ci.name, ci.conclusion], ['Lint', 'failure'], 'another workflow failed');
  const style = ciRun('push', 'success', at(5), {name: 'Style', workflow_id: 3});
  const mixed = await collectWith([style, {...red, workflow_id: 1}], own);
  t.equal(mixed.snapshot.ci.status, 'incomplete', "another's pass hides nothing");
});

test('CI: for a commit with no run, the list is read by time, never over a newer stored run', async t => {
  const routes = quietRoutes();
  routes[`${R}/actions/runs?branch=main`] = {
    workflow_runs: [
      ciRun('push', 'success', '2026-11-01T00:00:00Z', {head_sha: 'a'}),
      ciRun('push', 'failure', '2026-11-10T00:00:00Z', {head_sha: 'b'})
    ]
  };
  const {snapshot} = await collect(ghStub(routes).gh);
  t.equal(snapshot.ci.conclusion, 'failure', 'out of order');

  routes[`${R}/actions/runs?branch=main`].workflow_runs.pop();
  const stale = await collect(ghStub(routes).gh, {baseline: snapshot});
  t.deepEqual(stale.snapshot.ci, snapshot.ci, 'an older page changes nothing');
  t.deepEqual(stale.events, []);
});

test('CI: a run in progress is no change, and its end is told against the last conclusion', async t => {
  const collectWith = (status, conclusion, at, baseline) => {
    const routes = quietRoutes();
    routes[TIP_RUNS] = {workflow_runs: [ciRun('push', conclusion, at, {status})]};
    return collect(ghStub(routes).gh, {baseline});
  };
  const ciEvents = entry => entry.events.filter(e => e.kind === 'ci.conclusion');
  const passed = await collectWith('completed', 'success', '2026-11-14T00:00:00Z', null);
  const running = await collectWith('in_progress', null, '2026-11-15T00:00:00Z', passed.snapshot);
  t.equal(running.snapshot.ci.status, 'in_progress');
  t.deepEqual(ciEvents(running), []);
  const still = await collectWith('queued', null, '2026-11-15T00:01:00Z', running.snapshot);
  t.deepEqual(ciEvents(still), []);
  const again = await collectWith('completed', 'success', '2026-11-15T01:00:00Z', still.snapshot);
  t.deepEqual(ciEvents(again), [], 'passed before and after');
  const failed = await collectWith('completed', 'failure', '2026-11-15T01:00:00Z', still.snapshot);
  t.match(ciEvents(failed)[0], {from: 'success', to: 'failure'});
});

test('CI: a repository with no commit has none', async t => {
  const routes = quietRoutes();
  delete routes[`${R}/git/ref/heads/main`];
  const entry = await collect(ghStub(routes).gh);
  t.deepEqual([entry.snapshot.ci, entry.errors], [null, []]);
});

test("CI: a pull request merged after the default branch's last run stands in for it", async t => {
  const routes = quietRoutes();
  routes[`${R}/actions/runs?branch=main`] = {
    workflow_runs: [
      ciRun('dynamic', 'success', '2026-11-16T00:00:00Z'),
      ciRun('pull_request', 'failure', '2026-11-15T12:00:00Z'),
      ciRun('push', 'success', '2026-10-08T00:00:00Z')
    ]
  };
  routes[`${R}/pulls?state=closed&base=main&sort=updated&direction=desc`] = [
    closedPr(8, null, 'unmerged'),
    closedPr(6, '2026-11-01T00:00:00Z', 'older'),
    closedPr(7, '2026-11-15T00:00:00Z', 'merged'),
    closedPr(5, '2026-10-01T00:00:00Z', 'before')
  ];
  routes[`${R}/actions/runs?event=pull_request&head_sha=merged`] = {
    workflow_runs: [ciRun('pull_request', 'success', '2026-11-14T00:00:00Z')]
  };
  const {gh, calls} = ghStub(routes);
  const entry = await collect(gh);
  t.deepEqual(entry.errors, []);
  t.deepEqual(entry.snapshot.ci, {
    name: 'CI',
    status: 'completed',
    conclusion: 'success',
    updatedAt: '2026-11-14T00:00:00Z',
    htmlUrl: `${WEB}/actions/runs/2026-11-14T00:00:00Z`,
    pullRequest: {number: 7, mergedAt: '2026-11-15T00:00:00Z'}
  });
  t.notOk(calls.some(args => /head_sha=(older|unmerged|before)/.test(args.at(-1))));
});

test("CI: a merged pull request with no run yields to an older one, then to the branch's", async t => {
  const routes = quietRoutes();
  routes[`${R}/actions/runs?branch=main`] = {
    workflow_runs: [ciRun('push', 'failure', '2026-10-08T00:00:00Z')]
  };
  routes[`${R}/pulls?state=closed&base=main&sort=updated&direction=desc`] = [
    closedPr(7, '2026-11-15T00:00:00Z', 'docs'),
    closedPr(6, '2026-11-01T00:00:00Z', 'code')
  ];
  routes[`${R}/actions/runs?event=pull_request&head_sha=docs`] = {workflow_runs: []};
  routes[`${R}/actions/runs?event=pull_request&head_sha=code`] = {
    workflow_runs: [ciRun('pull_request', 'success', '2026-10-31T00:00:00Z')]
  };
  const {gh} = ghStub(routes);
  t.equal((await collect(gh)).snapshot.ci.pullRequest?.number, 6);

  routes[`${R}/actions/runs?event=pull_request&head_sha=code`] = {workflow_runs: []};
  const fallback = (await collect(ghStub(routes).gh)).snapshot.ci;
  t.equal(fallback.conclusion, 'failure');
  t.equal(fallback.pullRequest, undefined);
});

test("CI: a commit's runs read as one, a workflow's newest run counting and a failure winning", async t => {
  const routes = quietRoutes();
  routes[`${R}/actions/runs?branch=main`] = {workflow_runs: []};
  routes[`${R}/pulls?state=closed&base=main&sort=updated&direction=desc`] = [
    closedPr(7, '2026-11-15T00:00:00Z', 'merged')
  ];
  const checks = ciRun('pull_request', 'success', '2026-11-14T00:00:02Z', {
    name: 'Checks',
    workflow_id: 2
  });
  const tests = ciRun('pull_request', 'failure', '2026-11-14T00:00:01Z', {
    name: 'Tests',
    workflow_id: 1
  });
  routes[`${R}/actions/runs?event=pull_request&head_sha=merged`] = {workflow_runs: [checks, tests]};
  let ci = (await collect(ghStub(routes).gh)).snapshot.ci;
  t.equal(ci.name, 'Tests');
  t.equal(ci.conclusion, 'failure');

  const rerun = {...tests, conclusion: 'success', created_at: '2026-11-14T01:00:00Z'};
  routes[`${R}/actions/runs?event=pull_request&head_sha=merged`] = {
    workflow_runs: [rerun, checks, tests]
  };
  ci = (await collect(ghStub(routes).gh)).snapshot.ci;
  t.equal(ci.conclusion, 'success');

  routes[`${R}/pulls?state=closed&base=main&sort=updated&direction=desc`] = [];
  routes[`${R}/actions/runs?branch=main`] = {
    workflow_runs: [
      ciRun('push', 'success', '2026-11-16T00:00:02Z', {workflow_id: 2, head_sha: 'tip'}),
      ciRun('push', 'failure', '2026-11-16T00:00:01Z', {workflow_id: 1, head_sha: 'tip'}),
      ciRun('push', 'success', '2026-11-15T00:00:00Z', {workflow_id: 1, head_sha: 'before'})
    ]
  };
  ci = (await collect(ghStub(routes).gh)).snapshot.ci;
  t.equal(ci.conclusion, 'failure');
  t.equal(ci.updatedAt, '2026-11-16T00:00:01Z');
});

test('CI: a failed run is found behind one that was skipped, neutral, cancelled, or still runs', async t => {
  const routes = quietRoutes();
  routes[jobsOf('2026-11-16T00:00:01Z')] = jobList([job('Tests', 'failure')]);
  const failed = ciRun('push', 'failure', '2026-11-16T00:00:01Z', {name: 'Tests', workflow_id: 1});
  const beside = conclusion =>
    ciRun('push', conclusion, '2026-11-16T00:00:02Z', {name: 'Automerge', workflow_id: 2});
  const read = async (...runs) => {
    routes[TIP_RUNS] = {workflow_runs: runs};
    const {ci} = (await collect(ghStub(routes).gh)).snapshot;
    return [ci.name, ci.conclusion];
  };
  for (const conclusion of ['skipped', 'neutral', 'cancelled', null])
    t.deepEqual(await read(beside(conclusion), failed), ['Tests', 'failure'], String(conclusion));
  const passed = {...failed, conclusion: 'success'};
  t.deepEqual(await read(beside('skipped'), passed), ['Tests', 'success']);
  t.deepEqual(await read(beside('cancelled'), passed), ['Automerge', 'cancelled']);
  t.deepEqual(await read(beside('skipped')), ['Automerge', 'skipped'], 'with nothing else to say');
});

test("CI: the default branch's own run wins over a pull request merged before it", async t => {
  const routes = quietRoutes();
  routes[`${R}/actions/runs?branch=main`] = {
    workflow_runs: [ciRun('push', 'success', '2026-11-15T00:01:00Z')]
  };
  routes[`${R}/pulls?state=closed&base=main&sort=updated&direction=desc`] = [
    closedPr(7, '2026-11-15T00:00:00Z', 'merged')
  ];
  const {gh, calls} = ghStub(routes);
  const entry = await collect(gh);
  t.deepEqual(entry.errors, []);
  t.equal(entry.snapshot.ci.updatedAt, '2026-11-15T00:01:00Z');
  t.equal(entry.snapshot.ci.pullRequest, undefined);
  t.notOk(calls.some(args => /head_sha=merged/.test(args.at(-1))));

  routes[`${R}/actions/runs?branch=main`] = {workflow_runs: []};
  routes[`${R}/pulls?state=closed&base=main&sort=updated&direction=desc`] = [];
  t.equal((await collect(ghStub(routes).gh)).snapshot.ci, null);
});

test('CI: with no run found, no active workflow file is no CI, and one is a failed read', async t => {
  const routes = quietRoutes();
  const workflow = (path, state = 'active') => ({path, state});
  routes[`${R}/actions/workflows`] = {
    total_count: 2,
    workflows: [
      workflow('dynamic/dependabot/dependabot-updates'),
      workflow('.github/workflows/old.yml', 'disabled_manually')
    ]
  };
  let entry = await collect(ghStub(routes).gh);
  t.equal(entry.snapshot.ci, null);
  t.deepEqual(entry.errors, []);

  routes[`${R}/actions/workflows`].workflows.push(workflow('.github/workflows/tests.yml'));
  entry = await collect(ghStub(routes).gh);
  t.equal(entry.snapshot.ci, null);
  t.deepEqual(entry.errors, [
    {where: 'ci', status: null, message: 'no run found on main for .github/workflows/tests.yml'}
  ]);

  routes[`${R}/actions/runs?branch=main`] = {
    workflow_runs: [ciRun('push', 'success', '2026-11-15T00:00:00Z')]
  };
  const {gh, calls} = ghStub(routes);
  t.equal((await collect(gh)).snapshot.ci.conclusion, 'success');
  t.notOk(
    calls.some(args => args.at(-1).includes('/actions/workflows')),
    'read only on a miss'
  );
});

const ALPHA_EVENTS = [
  {
    kind: 'issue.new',
    repo: 'owner/alpha',
    number: 15,
    title: 'Parser stops at depth 100',
    author: 'nina',
    bot: false,
    url: 'https://github.com/owner/alpha/issues/15',
    state: 'open',
    comments: 0,
    reactions: 0,
    excerpt:
      'The parser stops at depth 100 and throws a RangeError when the input nests deeper than the default limit allows.'
  },
  {
    kind: 'advisory.cveAssigned',
    repo: 'owner/alpha',
    id: 'GHSA-aaaa-aaaa-aaaa',
    summary: 'Crash on deep input',
    severity: 'high',
    htmlUrl: 'https://github.com/owner/alpha/security/advisories/GHSA-aaaa-aaaa-aaaa',
    cveId: 'CVE-2026-2000'
  },
  {
    kind: 'issue.comments',
    repo: 'owner/alpha',
    number: 11,
    title: 'A long title that runs past the fifty characters the brief keeps',
    author: 'mallory',
    bot: false,
    url: 'https://github.com/owner/alpha/issues/11',
    delta: 2,
    total: 2,
    lastComment: {
      author: 'ivan',
      at: '2026-11-15T00:00:00Z',
      excerpt:
        'Same here on Windows; trace attached below, and it goes away when the cache is cleared first.'
    }
  },
  {
    kind: 'pr.state',
    repo: 'owner/alpha',
    number: 13,
    title: 'Fix the cache',
    author: 'mallory',
    bot: false,
    url: 'https://github.com/owner/alpha/pull/13',
    from: 'open',
    to: 'merged'
  },
  {
    kind: 'release.new',
    repo: 'owner/alpha',
    id: 101,
    tag: '1.1.0-rc.1',
    name: null,
    url: 'https://github.com/owner/alpha/releases/tag/1.1.0-rc.1',
    draft: false,
    prerelease: true
  },
  {
    kind: 'ci.conclusion',
    repo: 'owner/alpha',
    from: 'success',
    to: 'failure',
    name: 'CI',
    url: 'https://github.com/owner/alpha/actions/runs/2'
  },
  {kind: 'alerts.dependabot', repo: 'owner/alpha', from: 1, to: 3, bySeverity: {high: 2, low: 1}},
  {kind: 'stars.count', repo: 'owner/alpha', from: 10, to: 12, delta: 2},
  {
    kind: 'fork.new',
    repo: 'owner/alpha',
    login: 'gina',
    fullName: 'gina/alpha',
    createdAt: '2026-11-12T00:00:00Z'
  },
  {
    kind: 'issue.reactions',
    repo: 'owner/alpha',
    number: 12,
    title: 'Gets reactions',
    author: 'mallory',
    bot: false,
    url: 'https://github.com/owner/alpha/issues/12',
    delta: 2,
    total: 3
  },
  {
    kind: 'pr.new',
    repo: 'owner/alpha',
    number: 16,
    title: 'Bump marked',
    author: 'dependabot[bot]',
    bot: true,
    url: 'https://github.com/owner/alpha/pull/16',
    state: 'open',
    comments: 0,
    reactions: 0,
    excerpt: null
  },
  {kind: 'watcher.new', repo: 'owner/alpha', login: 'erin'}
];

const ALPHA = {
  repo: 'owner/alpha',
  project: 'alpha',
  firstRun: false,
  collectedAt: '2026-11-16T12:00:00.000Z',
  events: ALPHA_EVENTS,
  summary: {events: 12},
  errors: [],
  snapshot: {window: {since: '2026-11-10T08:30:00.000Z', firstRun: false}}
};

const BETA = {
  repo: 'owner/beta',
  project: 'beta',
  firstRun: false,
  collectedAt: '2026-11-16T12:00:00.000Z',
  events: [
    {
      kind: 'issue.comments',
      repo: 'owner/beta',
      number: 3,
      title: 'Docs',
      author: 'sam',
      bot: false,
      url: 'https://github.com/owner/beta/issues/3',
      delta: 1,
      total: 4,
      lastComment: {author: 'owner', at: '2026-11-15T00:00:00Z', excerpt: 'Fixed in 1.2.'}
    },
    {
      kind: 'issue.updated',
      repo: 'owner/beta',
      number: 4,
      title: 'Labels',
      author: 'sam',
      bot: false,
      url: 'https://github.com/owner/beta/issues/4',
      updatedAt: '2026-11-15T00:00:00Z'
    }
  ],
  summary: {events: 2},
  errors: [],
  snapshot: {window: {since: '2026-11-09T00:00:00.000Z', firstRun: false}}
};

const GAMMA = {
  repo: 'owner/gamma',
  project: 'gamma',
  firstRun: true,
  collectedAt: '2026-11-16T12:00:00.000Z',
  events: [],
  summary: {
    events: 0,
    byKind: {},
    openItems: 1,
    advisoriesWithoutCve: 2,
    stars: 1,
    forks: 0,
    commentScan: 'full'
  },
  errors: [],
  snapshot: {window: {since: '2026-10-17T12:00:00.000Z', firstRun: true}}
};

const EPSILON = {
  repo: 'other/epsilon',
  project: 'epsilon',
  firstRun: false,
  since: '2026-11-11T00:00:00.000Z',
  events: [
    {
      kind: 'advisory.new',
      repo: 'other/epsilon',
      id: 'GHSA-dddd-dddd-dddd',
      summary: 'New report',
      severity: null,
      htmlUrl: 'https://github.com/other/epsilon/security/advisories/GHSA-dddd-dddd-dddd',
      state: 'draft',
      cveId: null
    },
    {
      kind: 'discussion.new',
      repo: 'other/epsilon',
      number: 6,
      title: 'How do I stream?',
      author: 'rita',
      bot: false,
      url: 'https://github.com/other/epsilon/discussions/6',
      state: 'open',
      comments: 0,
      reactions: 0,
      excerpt: 'A question about streams.'
    },
    {
      kind: 'discussion.updated',
      repo: 'other/epsilon',
      number: 7,
      title: 'Older thread',
      author: 'uma',
      bot: false,
      url: 'https://github.com/other/epsilon/discussions/7',
      state: 'open',
      comments: 3,
      reactions: 0,
      excerpt: null,
      note: 'not in baseline',
      lastComment: {author: 'tom', at: '2026-11-14T00:00:00Z', excerpt: 'Try the pipeline helper.'}
    },
    {
      kind: 'alerts.codeScanning',
      repo: 'other/epsilon',
      from: 2,
      to: 1,
      bySeverity: {warning: 1}
    },
    {kind: 'forks.count', repo: 'other/epsilon', from: 4, to: 3},
    {kind: 'watcher.removed', repo: 'other/epsilon', login: 'dave'},
    {
      kind: 'advisory.state',
      repo: 'other/epsilon',
      id: 'GHSA-bbbb-bbbb-bbbb',
      summary: 'Slow on long keys',
      severity: 'medium',
      htmlUrl: 'https://github.com/other/epsilon/security/advisories/GHSA-bbbb-bbbb-bbbb',
      from: 'triage',
      to: 'published'
    }
  ],
  summary: {events: 7},
  errors: []
};

const FLEET_DIGEST = {
  collectedAt: '2026-11-16T12:00:00.000Z',
  mode: 'fleet',
  ghUser: 'owner',
  repos: [
    ALPHA,
    BETA,
    GAMMA,
    {
      repo: 'owner/delta',
      project: 'delta',
      error: {status: 404, message: 'Not Found'},
      events: [],
      summary: {events: 0}
    },
    EPSILON,
    {
      repo: 'owner/heya',
      project: 'heya-things',
      github: false,
      events: [
        {
          kind: 'package.dependents',
          repo: 'owner/heya',
          package: 'heya-things',
          from: 40,
          to: 43,
          delta: 3
        }
      ],
      summary: {events: 1},
      errors: [],
      packages: {
        collectedAt: '2026-11-16T12:00:00.000Z',
        packages: [{name: 'heya-things', published: true}]
      }
    },
    {
      repo: 'owner/zeta',
      project: 'zeta',
      firstRun: false,
      events: [],
      summary: {events: 0},
      errors: [{where: 'ci', status: 502, message: 'Bad Gateway'}],
      snapshot: {window: {since: '2026-11-12T00:00:00.000Z', firstRun: false}}
    }
  ],
  packageErrors: [{where: 'npm search', message: 'timeout'}],
  totals: {repos: 6, events: 22, firstRun: 1, errors: 1, partialErrors: 2, packages: 1}
};

const BRIEF_CASES = [
  ['fleet', FLEET_DIGEST],
  [
    'stored',
    {
      ...FLEET_DIGEST,
      stored: {runs: 3, since: '2026-11-08T00:00:00.000Z', fleet_size: 10}
    }
  ],
  [
    'one repository',
    {
      collectedAt: '2026-11-16T12:00:00.000Z',
      mode: 'cwd',
      ghUser: 'owner',
      repos: [ALPHA],
      totals: {repos: 1, events: 12, firstRun: 0, errors: 0, partialErrors: 0, packages: 0}
    }
  ],
  [
    'first run',
    {
      collectedAt: '2026-11-16T12:00:00.000Z',
      mode: 'cwd',
      ghUser: 'owner',
      repos: [{...GAMMA, repo: 'other/gamma'}],
      totals: {repos: 1, events: 0, firstRun: 1, errors: 0, partialErrors: 0, packages: 0}
    }
  ],
  [
    'nothing worth a line',
    {
      collectedAt: '2026-11-16T12:00:00.000Z',
      mode: 'repo',
      ghUser: 'owner',
      repos: [BETA],
      totals: {repos: 1, events: 2, firstRun: 0, errors: 0, partialErrors: 0, packages: 0}
    }
  ],
  ['skipped', {skipped: true, mode: 'cwd', reason: 'not_github', remote: 'https://gitlab.com/x/y'}],
  [
    'signed out',
    {error: 'gh_auth', message: 'not logged in', hint: 'run gh auth login on this host'}
  ]
];

// The brief each case prints, as a collected file's brief reads.
const GOLDEN = {
  fleet: [
    'Fleet movement since 2026-11-09 00:00 — 6 repositories, 2 with movement',
    '- alpha: advisory GHSA-aaaa-aaaa-aaaa got CVE-2026-2000; new issue #15 by nina "Parser stops at depth 100" — The parser stops at depth 100 and throws a RangeError when the input nests…; issue #11 "A long title that runs past the fifty characters…" +2 comments by ivan: "Same here on Windows; trace attached below, and it goes away when the cache is…"; PR #13 "Fix the cache" open → merged; release 1.1.0-rc.1 (prerelease); CI CI: success → failure; Dependabot alerts 1 → 3',
    '- other/epsilon: advisory GHSA-dddd-dddd-dddd (draft) "New report"; advisory GHSA-bbbb-bbbb-bbbb triage → published; new discussion #6 by rita "How do I stream?" — A question about streams.; discussion #7 "Older thread" active, not in the baseline (3 comments, last by tom: "Try the pipeline helper.")',
    '- counters: stars +2 (alpha +2); forks 0 (alpha +1: gina, other/epsilon -1); watchers 0 (alpha +1: erin, other/epsilon -1); dependents +3 (heya-things +3); reactions +2 (alpha#12 +2); bots: PR alpha#16 by dependabot[bot]; alerts down (other/epsilon code scanning 2 → 1)',
    '- first run: 1 repository (baseline recorded)',
    '- errors: delta: Not Found',
    '- partial errors: 2 (details in the collected JSON)',
    '- quiet: 2 repositories'
  ].join('\n'),
  stored: [
    'Fleet movement since 2026-11-08 00:00 — 6 repositories, 2 with movement (3 stored runs, newest 2026-11-16 12:00)',
    '- alpha: advisory GHSA-aaaa-aaaa-aaaa got CVE-2026-2000; new issue #15 by nina "Parser stops at depth 100" — The parser stops at depth 100 and throws a RangeError when the input nests…; issue #11 "A long title that runs past the fifty characters…" +2 comments by ivan: "Same here on Windows; trace attached below, and it goes away when the cache is…"; PR #13 "Fix the cache" open → merged; release 1.1.0-rc.1 (prerelease); CI CI: success → failure; Dependabot alerts 1 → 3',
    '- other/epsilon: advisory GHSA-dddd-dddd-dddd (draft) "New report"; advisory GHSA-bbbb-bbbb-bbbb triage → published; new discussion #6 by rita "How do I stream?" — A question about streams.; discussion #7 "Older thread" active, not in the baseline (3 comments, last by tom: "Try the pipeline helper.")',
    '- counters: stars +2 (alpha +2); forks 0 (alpha +1: gina, other/epsilon -1); watchers 0 (alpha +1: erin, other/epsilon -1); dependents +3 (heya-things +3); reactions +2 (alpha#12 +2); bots: PR alpha#16 by dependabot[bot]; alerts down (other/epsilon code scanning 2 → 1)',
    '- first run: 1 repository (baseline recorded)',
    '- errors: delta: Not Found',
    '- partial errors: 2 (details in the collected JSON)',
    '- quiet: 8 repositories'
  ].join('\n'),
  'one repository': [
    'alpha — movement since 2026-11-10 08:30',
    '- alpha: advisory GHSA-aaaa-aaaa-aaaa got CVE-2026-2000; new issue #15 by nina "Parser stops at depth 100" — The parser stops at depth 100 and throws a RangeError when the input nests…; issue #11 "A long title that runs past the fifty characters…" +2 comments by ivan: "Same here on Windows; trace attached below, and it goes away when the cache is…"; PR #13 "Fix the cache" open → merged; release 1.1.0-rc.1 (prerelease); CI CI: success → failure; Dependabot alerts 1 → 3',
    '- counters: stars +2 (alpha +2); forks +1 (alpha +1: gina); watchers +1 (alpha +1: erin); reactions +2 (alpha#12 +2); bots: PR alpha#16 by dependabot[bot]'
  ].join('\n'),
  'first run': [
    'other/gamma — movement since the baseline',
    '- first run — baseline recorded (1 open item, 1 star, 0 forks, 2 published advisories without a CVE)'
  ].join('\n'),
  'nothing worth a line': ['beta — movement since 2026-11-09 00:00', '- none'].join('\n'),
  skipped: ['skipped: not_github (https://gitlab.com/x/y)'].join('\n'),
  'signed out': ['gh_auth: not logged in — run gh auth login on this host'].join('\n')
};

test('renderBrief prints the brief of a collected digest', t => {
  for (const [name, digest] of BRIEF_CASES) t.equal(renderBrief(digest), GOLDEN[name], name);
  t.equal(
    renderBrief(BRIEF_CASES[2][1], {header: false}),
    GOLDEN['one repository'].split(/\r?\n/).slice(1).join('\n'),
    'no header'
  );
  t.equal(renderBrief(BRIEF_CASES[4][1], {header: false}), '- none', 'no header, no movement');
});

// claude-config's fleet-status renders its fleet briefs through these options, so the plugin's own
// fleet branches can go: a draft of its callbacks, checked against the fleet briefs printed today.
test("a caller's header, counters, and footer print a fleet brief with no fleet branch", t => {
  const plural = (n, word, words) => `${n} ${n === 1 ? word : words}`;
  const short = iso => iso.replace(/T(\d\d:\d\d).*$/, ' $1');
  const signed = n => (n > 0 ? `+${n}` : String(n));
  const fleetBrief = digest => {
    const isPackage = e => e.kind === 'package.dependents';
    const dependents = new Map();
    for (const r of digest.repos)
      for (const e of r.events.filter(isPackage))
        dependents.set(e.package, (dependents.get(e.package) ?? 0) + (e.delta ?? e.to - e.from));
    const total = [...dependents.values()].reduce((a, b) => a + b, 0);
    const stored = digest.stored
      ? ` (${plural(digest.stored.runs, 'stored run', 'stored runs')}, newest ${short(digest.collectedAt)})`
      : '';
    return renderBrief(
      {
        ...digest,
        mode: 'repos',
        since: digest.stored?.since,
        stored: undefined,
        repos: digest.repos.map(r => ({...r, events: r.events.filter(e => !isPackage(e))}))
      },
      {
        header: ({repos, moved, since}) =>
          `Fleet movement since ${since} — ${plural(repos, 'repository', 'repositories')}, ${moved} with movement${stored}`,
        counters: () =>
          dependents.size
            ? [
                `dependents ${signed(total)} (${[...dependents].map(([k, v]) => `${k} ${signed(v)}`).join(', ')})`
              ]
            : [],
        footer: ({active, live}) => {
          const quiet = (digest.stored ? digest.stored.fleet_size : live) - active;
          return quiet > 0 ? [`- quiet: ${plural(quiet, 'repository', 'repositories')}`] : [];
        }
      }
    );
  };
  // The one difference: a caller's counters come last on the counters line.
  const dependentsLast = text =>
    text.replace(/(; dependents [^;]+\))(.*)$/m, (_, part, rest) => `${rest}${part}`);
  for (const name of ['fleet', 'stored']) {
    const [, digest] = BRIEF_CASES.find(([label]) => label === name);
    t.equal(fleetBrief(digest), dependentsLast(GOLDEN[name]), name);
  }
});

test('the quiet count reads a stored fleet size by its camelCase name too', t => {
  const [, digest] = BRIEF_CASES.find(([label]) => label === 'stored');
  const {fleet_size: fleetSize, ...rest} = digest.stored;
  t.equal(renderBrief({...digest, stored: {...rest, fleetSize}}), GOLDEN.stored);
});

test('appendRuns stores a run with no events when asked, with the fields given', async t => {
  const {api, calls} = memoryApi();
  const quiet = {...FLEET_DIGEST, mode: 'repos', repos: [{...ALPHA, events: []}]};
  quiet.totals = {...quiet.totals, events: 0};
  t.deepEqual(await appendRuns(api, quiet), [], 'no events, nothing stored');
  const written = await appendRuns(api, quiet, {always: true, fields: {packagesOnly: true}});
  t.equal(written.length, 1, 'stored when asked');
  const [{body}] = calls.filter(c => c.method === 'POST');
  const record = JSON.parse(body);
  t.equal(record.packagesOnly, true, 'with the fields given');
  t.equal(record.mode, 'repos');
});

test('digestOf totals its entries as a collection does', t => {
  const digest = digestOf(FLEET_DIGEST.repos, {
    mode: 'fleet',
    ghUser: 'owner',
    collectedAt: '2026-11-16T12:00:00.000Z',
    packageErrors: FLEET_DIGEST.packageErrors
  });
  t.deepEqual(digest, FLEET_DIGEST);
  t.deepEqual(Object.keys(digest), Object.keys(FLEET_DIGEST));
  const one = digestOf([ALPHA], {mode: 'cwd', ghUser: 'owner', collectedAt: 'x'});
  t.deepEqual(one.totals, BRIEF_CASES[2][1].totals);
});

test('commitBaseline writes the baseline with no read of the one it replaces', async t => {
  const {gh} = ghStub(movedRoutes());
  const entry = await collect(gh, {baseline: baselineFixture(), tracked: true});
  const path = '/data/projects/demo/data/github.json';
  const {api, calls, files} = memoryApi();
  t.equal(await commitBaseline(api, entry), 'written');
  const put = calls.find(c => c.method === 'PUT');
  t.equal(put.path, path);
  t.equal(put.contentType, 'text/plain; charset=utf-8');
  t.equal(files[path], `${JSON.stringify(entry.snapshot, null, 2)}\n`);
  t.equal(typeof put.body, 'string');

  t.deepEqual(
    calls.map(c => c.method),
    ['PUT']
  );

  const stored = JSON.parse(files[path]);
  t.equal(Array.isArray(stored.items), false, 'items stay keyed by number');
  t.equal(Object.keys(stored.advisories).length, 4);

  const refused = memoryApi({}, {[`PUT ${path}`]: {status: 507, text: '{"code":"storageFull"}'}});
  const error = await t.rejects(commitBaseline(refused.api, entry));
  t.matchString(error?.message, /^PUT \/data\/projects\/demo\/data\/github\.json: 507/);
  t.equal(error?.status, 507);
  await t.rejects(
    commitBaseline(api, {repo: 'example/demo', project: 'demo', error: {message: 'x'}}),
    TypeError
  );
});

test('appendRuns splits a fleet run into one line per project', async t => {
  const {api, calls, files} = memoryApi();
  const written = await appendRuns(api, FLEET_DIGEST);
  const projects = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'heya-things', 'zeta'];
  t.deepEqual(
    written,
    projects.map(p => `/data/projects/${p}/data/github-runs/2026-11.jsonl`)
  );
  t.ok(
    calls.every(c => c.method === 'POST' && c.contentType === 'text/plain; charset=utf-8'),
    'each line is appended as text'
  );
  const record = runRecord(FLEET_DIGEST);
  for (const path of written) {
    const text = files[path];
    t.ok(text.endsWith('\n') && text.split(/\r?\n/).length === 2, `${path}: one line`);
    const line = JSON.parse(text);
    const project = path.split('/')[3];
    t.deepEqual(Object.keys(line), ['collectedAt', 'mode', 'ghUser', 'totals', 'repos']);
    t.deepEqual(line.totals, FLEET_DIGEST.totals, `${project}: the run's totals`);
    t.deepEqual(
      line.repos,
      record.repos.filter(r => r.project === project)
    );
  }
  t.deepEqual(JSON.parse(files[written[3]]).repos, [
    {
      repo: 'owner/delta',
      project: 'delta',
      error: {status: 404, message: 'Not Found'},
      events: [],
      summary: {events: 0}
    }
  ]);
});

test('appendRuns: a two-project run, a quiet run, and a failed append', async t => {
  const two = {
    ...FLEET_DIGEST,
    collectedAt: '2026-12-01T03:00:00.000Z',
    mode: 'fleet',
    repos: [ALPHA, BETA],
    totals: {repos: 2, events: 14, firstRun: 0, errors: 0, partialErrors: 0, packages: 0}
  };
  delete two.packageErrors;
  const {api, files} = memoryApi({
    '/data/projects/alpha/data/github-runs/2026-12.jsonl': '{"earlier":true}\n'
  });
  t.deepEqual(await appendRuns(api, two), [
    '/data/projects/alpha/data/github-runs/2026-12.jsonl',
    '/data/projects/beta/data/github-runs/2026-12.jsonl'
  ]);
  const alpha = files['/data/projects/alpha/data/github-runs/2026-12.jsonl'].split(/\r?\n/);
  t.equal(alpha[0], '{"earlier":true}');
  t.deepEqual(
    JSON.parse(alpha[1]).repos.map(r => r.repo),
    ['owner/alpha']
  );
  t.deepEqual(
    JSON.parse(files['/data/projects/beta/data/github-runs/2026-12.jsonl']).repos.map(r => r.repo),
    ['owner/beta']
  );

  const quiet = digestOf([{...BETA, events: []}], {mode: 'cwd', ghUser: 'owner'});
  const silent = memoryApi();
  t.deepEqual(await appendRuns(silent.api, quiet), []);
  t.equal(silent.calls.length, 0, 'a quiet run of one repository is not stored');
  const packagesOnly = digestOf([], {mode: 'fleet', ghUser: 'owner', packagesOnly: true});
  t.deepEqual(await appendRuns(silent.api, packagesOnly), []);

  const refused = memoryApi(
    {},
    {'POST /data/projects/beta/data/github-runs/2026-12.jsonl': {status: 503, text: 'busy'}}
  );
  const error = await t.rejects(appendRuns(refused.api, two));
  t.matchString(
    error?.message,
    /^POST \/data\/projects\/beta\/data\/github-runs\/2026-12\.jsonl: 503 busy$/
  );
  await t.rejects(
    appendRuns(async () => null, two),
    /no answer/
  );
});

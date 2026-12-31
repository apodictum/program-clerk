// Every call to GitHub is a read.

import {execFile} from 'node:child_process';
import {gated} from './pool.mjs';
import {storedRecord} from './stored-names.mjs';

const TEXT = 'text/plain; charset=utf-8';

// No shell, so `gh.exe` resolves on Windows. `missing: true` when the executable is not there.
export const runGh = (args, {bin = 'gh', ...options} = {}) =>
  new Promise(resolve => {
    execFile(
      bin,
      args,
      {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...options},
      (error, stdout, stderr) => {
        if (!error) return resolve({code: 0, out: stdout.trim(), err: stderr.trim()});
        if (error.code === 'ENOENT')
          return resolve({
            code: null,
            out: '',
            err: `${bin} is not installed or not on PATH`,
            missing: true
          });
        resolve({
          code: typeof error.code === 'number' ? error.code : null,
          out: (stdout ?? '').toString().trim(),
          err: (stderr ?? error.message ?? '').toString().trim()
        });
      }
    );
  });

/** A forge CLI's failed `api` call as an Error with its HTTP `status`, read from its output. */
export const cliError = (r, route, body = r.out, tool = 'gh') => {
  let message = r.err || `${tool} api failed`,
    status = null;
  try {
    const j = JSON.parse(body);
    if (j.message) message = j.message;
    if (j.status) status = Number(j.status);
  } catch {
    // not a JSON error body
  }
  const m = /HTTP (\d{3})/.exec(r.err ?? '');
  if (m) status = Number(m[1]);
  return Object.assign(new Error(message), {status, route});
};

// A later look mostly needs the first page alone, and GitHub answers a smaller one sooner.
const DISCUSSIONS_A_PAGE = 50;
const DISCUSSION_PAGES_MAX = 10;

// Discussions exist only on GraphQL; the query is fixed text, so the guard below keeps it a read.
const DISCUSSIONS_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    discussions(first: ${DISCUSSIONS_A_PAGE}, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url body createdAt updatedAt closed isAnswered
        author { login __typename }
        authorAssociation
        category { name }
        reactions { totalCount }
        reactionGroups { viewerHasReacted }
        comments(first: 100) {
          totalCount
          nodes { updatedAt body author { login } reactions { totalCount } viewerDidAuthor replies { totalCount } }
        }
      }
    }
  }
}`;

// The replies' text, for one discussion: under every comment of the list it would cost a hundred
// times the list, out of GitHub's hourly limit.
const DISCUSSION_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    discussion(number: $number) {
      comments(last: 100) {
        nodes {
          updatedAt body author { login } viewerDidAuthor
          replies(last: 100) { nodes { updatedAt body author { login } viewerDidAuthor } }
        }
      }
    }
  }
}`;

const CURSOR_PAGES_MAX = 20;
const LIST_PAGES_MAX = 50;

// How many calls a collection for a person who waits makes at once. GitHub asks for few, and a sweep, which
// reads several repositories at once, makes one a repository.
export const CALLS_AT_ONCE = 4;

/**
 * A list read by the numbers of its pages, `page(n)` answering `{body, more}`: the pages that `expected` items
 * fill at once, then one by one while more follow. A walk that `max` pages stop calls `onCut` with how many
 * it read; a body that is no list is the answer.
 */
export const walkPages = async (page, {size, max, expected = 0, onCut = () => {}}) => {
  const all = [];
  let read = 0;
  let ahead = Math.min(max, Math.max(1, Math.ceil(expected / size)));
  while (read < max) {
    const from = read + 1;
    const pages = await Promise.all(Array.from({length: ahead}, (_, i) => page(from + i)));
    read += ahead;
    ahead = 1;
    if (!Array.isArray(pages[0].body)) return pages[0].body;
    for (const {body} of pages) all.push(...body);
    if (!pages.at(-1).more) return all;
  }
  onCut(all.length);
  return all;
};

// Every call names its host: `gh api` never takes it from the checkout's remote, and with no
// `--hostname` it goes to whichever host the person configured alone.
export const GITHUB_HOST = 'github.com';

// An instance of any forge but GitHub gives times with its own offset, and times are compared as text, so
// each is read in UTC, in the form GitHub gives.
const inUtc = (key, value) => {
  const at = key.endsWith('_at') ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? value : new Date(at).toISOString().replace('.000Z', 'Z');
};
export const parsed = text => (text ? JSON.parse(text, inUtc) : null);

/** A forge CLI's `api` reads at `host`: `gh`'s, or another whose `api` takes the same arguments. */
export const readerOf = (gh, host = GITHUB_HOST, tool = 'gh') => {
  const at = ['--hostname', host];
  // Walks `page=` until a short page, never `--paginate`, whose output shape depends on gh's version.
  const api = async (route, {paginate = false, headers = [], ...walk} = {}) => {
    const sep = route.includes('?') ? '&' : '?';
    const page = async n => {
      const argv = ['api', ...at];
      for (const h of headers) argv.push('-H', h);
      argv.push(paginate ? `${route}${sep}per_page=100&page=${n}` : route);
      const r = await gh(argv);
      if (r.code !== 0) throw cliError(r, route, r.out, tool);
      return parsed(r.out);
    };
    if (!paginate) return page(1);
    const listed = async n => {
      const body = await page(n);
      return {body, more: body?.length === 100};
    };
    return walkPages(listed, {size: 100, max: LIST_PAGES_MAX, ...walk});
  };

  // The alert lists reject `page=`, and the advisories' ignores it, so these follow the Link header;
  // `complete` is false only when the page cap stopped the walk.
  const cursor = async route => {
    const list = [];
    let next = route;
    for (let n = 0; next && n < CURSOR_PAGES_MAX; ++n) {
      const r = await gh(['api', '-i', ...at, next]);
      const split = r.out.search(/\r?\n\r?\n/);
      const head = split < 0 ? r.out : r.out.slice(0, split),
        body = split < 0 ? '' : r.out.slice(split).trim();
      if (r.code !== 0) throw cliError(r, route, body, tool);
      list.push(...(body ? JSON.parse(body) : []));
      const link = head.split(/\r?\n/).find(line => /^link:/i.test(line)) ?? '';
      // api.github.com, api.<sub>.ghe.com, or an Enterprise Server's <host>/api/v3
      next = /<https?:\/\/[^/>]+(?:\/api\/v3)?\/([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
    }
    return {list, complete: !next};
  };

  const graphql = async (query, variables) => {
    if (/\bmutation\b/i.test(query))
      throw new Error('GitHub is only read: refusing GraphQL text that contains "mutation"');
    const argv = ['api', 'graphql', ...at, '-f', `query=${query}`];
    for (const [k, v] of Object.entries(variables))
      // `-F` makes a number or a boolean of any text that looks like one.
      if (v !== null && v !== undefined)
        argv.push(typeof v === 'number' ? '-F' : '-f', `${k}=${v}`);
    const r = await gh(argv);
    if (r.code !== 0)
      throw Object.assign(new Error(r.err || r.out || 'graphql failed'), {
        status: null,
        route: 'graphql'
      });
    const json = JSON.parse(r.out);
    if (json.errors?.length)
      throw Object.assign(new Error(json.errors.map(e => e.message).join('; ')), {
        status: null,
        route: 'graphql'
      });
    return json.data;
  };

  return {api, cursor, graphql};
};

// `{login}`, or `{problem: 'missing' | 'signed-out', message}`. Throws when the login is valid and
// the forge still does not answer.
export const cliLogin = async (
  run,
  host,
  {tool, nameOf, flag = '--hostname', user = () => readerOf(run, host, tool).api('user')}
) => {
  const status = await run(['auth', 'status', flag, host]);
  if (status.missing) return {problem: 'missing', message: status.err};
  if (status.code !== 0)
    return {
      problem: 'signed-out',
      message: (status.err || status.out || `${tool} auth status failed`).split(/\r?\n/)[0]
    };
  return {login: nameOf(await user())};
};

export const ghLogin = (gh = runGh, host = GITHUB_HOST) =>
  cliLogin(gh, host, {tool: 'gh', nameOf: user => user.login});

export const baselinePath = (project, kind = 'github') =>
  `/data/projects/${project}/data/${kind}.json`;

/** The file of the month `collectedAt` opens with, `2026-11` or a whole time. */
export const runsPath = (project, collectedAt, kind = 'github') =>
  `/data/projects/${project}/data/${kind}-runs/${collectedAt.slice(0, 7)}.jsonl`;

const isOk = answer => Boolean(answer) && answer.status >= 200 && answer.status < 300;

const failure = (method, path, answer) =>
  Object.assign(
    new Error(
      `${method} ${path}: ${answer ? `${answer.status} ${String(answer.text ?? '').slice(0, 300)}`.trimEnd() : 'no answer'}`
    ),
    {status: answer?.status ?? null}
  );

const readText = async (api, path) => {
  const answer = await api(path);
  if (answer?.status === 404) return null;
  if (!isOk(answer)) throw failure('GET', path, answer);
  return answer.text;
};

const parseObject = text => {
  if (text === null) return null;
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

/** A project's stored snapshot of its forge, or null when there is none; any other failure throws. */
export const readBaseline = async (api, project, kind = 'github') =>
  storedRecord(parseObject(await readText(api, baselinePath(project, kind))));

const sameRepo = (a, b) => a?.toLowerCase() === b?.toLowerCase();

const countBy = (list, key) =>
  list.reduce((m, x) => {
    const k = key(x) ?? 'unknown';
    m[k] = (m[k] ?? 0) + 1;
    return m;
  }, {});

// GitHub Apps log in as `name[bot]` and are typed Bot; older bots are plain user accounts.
const LEGACY_BOTS = new Set([
  'snyk-bot',
  'gitter-badger',
  'greenkeeperio-bot',
  'renovate-bot',
  'codecov-io',
  'coveralls'
]);
const isBot = (login, type) =>
  type === 'Bot' || /\[bot\]$/.test(login ?? '') || LEGACY_BOTS.has(login);

const EXCERPT_LEN = 120;
const clip = (text, n) => {
  if (!text || text.length <= n) return text;
  const cut = text.slice(0, n - 1),
    at = cut.lastIndexOf(' ');
  return `${(at > n / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
};
// A stranger writes this text, so each is read once from left to right: a pattern reads to the end of the
// text again from every opener that nothing closes.
const withoutComments = text => {
  let out = '';
  let from = 0;
  while (from < text.length) {
    const open = text.indexOf('<!--', from);
    const close = open < 0 ? -1 : text.indexOf('-->', open + 4);
    if (close < 0) break;
    out += text.slice(from, open);
    from = close + 3;
  }
  return out + text.slice(from);
};

// `[label](address)` and `![label](address)` as the label.
const linksAsLabels = text => {
  let out = '';
  let from = 0;
  while (from < text.length) {
    const open = text.indexOf('[', from);
    const close = open < 0 ? -1 : text.indexOf(']', open + 1);
    if (close < 0) break;
    if (text[close + 1] !== '(') {
      out += text.slice(from, close + 1);
      from = close + 1;
      continue;
    }
    const end = text.indexOf(')', close + 2);
    if (end < 0) break;
    out += text.slice(from, text[open - 1] === '!' ? open - 1 : open) + text.slice(open + 1, close);
    from = end + 1;
  }
  return out + text.slice(from);
};

export const excerptOf = text => {
  if (!text) return null;
  const line = linksAsLabels(withoutComments(text.replace(/\r/g, '')))
    .split(/\r?\n/)
    .map(l => l.replace(/^[\s>#*-]+/, '').trim())
    .find(l => l && !/^(```|\||!\[)/.test(l));
  return line ? clip(line, EXCERPT_LEN) : null;
};

export const latestComment = comments => {
  let last = null;
  for (const c of comments) {
    const at = c.updated_at ?? c.updatedAt;
    if (!last || at > last.at) last = {c, at};
  }
  if (last === null) return null;
  const {c, at} = last;
  return {author: c.user?.login ?? c.author?.login ?? null, at, excerpt: excerptOf(c.body)};
};

const COMMENT_SCAN_CAP = 60;
// A lean collection, /pickup's, reads comments for this many moved items, the most-commented first:
// a busy repository moves hundreds a day, at a call or two each, past /pickup's time.
const LEAN_SCAN_CAP = 15;
const DAY_MS = 864e5;

// Every change but a reaction moves an item's time, so an open item this collection did not read is
// carried as stored.
export const keepOpen = (items, baseline) => {
  for (const [n, old] of Object.entries(baseline?.items ?? {}))
    if (!items[n] && old.state === 'open') items[n] = old;
};

// The discussions `records` of a walk that stopped early, with the stored ones it did not reach: the newest, as
// many as a whole walk holds, so that one finds none it did not know.
const withStored = (records, held) =>
  Object.fromEntries(
    Object.entries({...held, ...records})
      .sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, DISCUSSION_PAGES_MAX * DISCUSSIONS_A_PAGE)
  );

/** A closed item the baseline holds, kept 90 days: a late comment on it stays a delta, not "new". */
export const keepClosed = (items, baseline, now) => {
  const keepAfter = new Date(now - 90 * DAY_MS).toISOString();
  for (const [n, old] of Object.entries(baseline?.items ?? {}))
    if (!items[n] && old.state !== 'open' && old.updatedAt >= keepAfter) items[n] = old;
};

// A forge can list a change late, and a machine's clock can run ahead of the forge's, so each window opens
// this long before the last collection. A thread read twice moves nothing.
const OVERLAP_MS = 5 * 60_000;
const beforeOverlap = time => new Date(Date.parse(time) - OVERLAP_MS).toISOString();

const newestOfEach = runs => {
  const latest = new Map();
  for (const r of runs) if (!latest.has(r.workflow_id)) latest.set(r.workflow_id, r);
  return [...latest.values()];
};

const GREEN = new Set(['success', 'skipped', 'neutral']);

// GitHub cancels a job that no machine takes, and ends its run as a failure.
const unrunOf = jobs => {
  const red = jobs.filter(job => !GREEN.has(job.conclusion));
  return red.every(job => job.conclusion === 'cancelled' && !job.runner_id)
    ? red.map(job => job.name)
    : [];
};

const ciOf = (run, pullRequest) => ({
  name: run.name,
  status: run.status,
  conclusion: run.conclusion,
  updatedAt: run.updated_at,
  htmlUrl: run.html_url,
  ...(pullRequest ? {pullRequest} : {})
});

/** `ci` with no result where its only red jobs are `unrun`, the names of the ones no machine ran. */
export const withUnrun = (ci, unrun) =>
  unrun.length === 0
    ? ci
    : {
        ...ci,
        status: 'incomplete',
        conclusion: null,
        unrun: unrun.map(name => clip(name.replace(/\s+/g, ' '), 60))
      };

const concluded = ci => ci?.conclusion ?? ci?.lastConclusion ?? null;

// A run with no conclusion carries the last one, which the next is compared with.
const keepConclusion = (ci, baseline) => {
  const last = concluded(baseline?.ci);
  return ci && !ci.conclusion && last !== null ? {...ci, lastConclusion: last} : ci;
};

/**
 * What a collection of any forge opens with: the baseline it is compared with, and its times, of which
 * `asked` opens the window its lists are asked for. `guard` lists a part that failed in `errors` and answers
 * its fallback; `cut` lists one that was cut short. A list of threads has no guard: without it, the next
 * collection has to read the same window again.
 */
export const openCollection = ({stored, repo, sinceDays = 30, now}) => {
  // A diff across repositories would report every difference, so another repository's baseline is none.
  const baseline = stored && !sameRepo(stored.repo, repo) ? null : stored;
  const errors = [];
  const guard = async (where, fn, fallback) => {
    try {
      return await fn();
    } catch (err) {
      errors.push({where, status: err.status ?? null, message: err.message});
      return fallback;
    }
  };
  const cut = where => count =>
    errors.push({
      where,
      status: null,
      message: `only the first ${count.toLocaleString('en-US')} were read`
    });
  // A section, records by their ids, that fails keeps what the baseline holds of it, past `keep`. With
  // nothing read yet, it is `unread`, which the next collection's `diff` then compares with nothing.
  const unread = [];
  const section = async (name, read, keep = held => held) => {
    const records = await guard(
      name,
      () =>
        read().catch(err => {
          if (err.status === 404) return {};
          throw err;
        }),
      null
    );
    if (records !== null) return records;
    if (!baseline || baseline.unread?.includes(name)) unread.push(name);
    return keep(baseline?.[name] ?? {});
  };
  const collectedAt = new Date(now).toISOString();
  const since = baseline?.collectedAt ?? new Date(now - sinceDays * DAY_MS).toISOString();
  const asked = baseline ? beforeOverlap(since) : since;
  return {stored, baseline, errors, guard, cut, section, unread, collectedAt, since, asked};
};

/** The entry of a repository that only some people see, and no admin opted in. */
export const privateEntry = (repo, project) => ({
  repo,
  project,
  skipped: true,
  reason: 'private',
  events: [],
  summary: {events: 0}
});

/** The entry of a repository that could not be read. */
export const failedEntry = (named, err) => ({
  ...named,
  error: {status: err.status ?? null, message: err.message},
  events: [],
  summary: {events: 0}
});

// Beside GitHub, a forge's collection reads the comments of what moved alone. An item that has not moved
// keeps what was read of it, and a first collection, which reports no movement, reads none.
export const commentScan = ({baseline, guard}) => {
  const reads = [];
  return {
    // `read` answers what it fills in of the record, once `run` is called.
    plan: (record, old, where, read) => {
      if (record.comments === 0) record.ownerCommented = false;
      else if (old && old.updatedAt === record.updatedAt) {
        record.lastComment = old.lastComment ?? null;
        record.ownerCommented = old.ownerCommented ?? null;
      } else if (baseline && reads.length < LEAN_SCAN_CAP)
        reads.push(async () => Object.assign(record, await guard(where, read, {})));
    },
    run: () => Promise.all(reads.map(read => read())),
    isCapped: () => reads.length >= LEAN_SCAN_CAP
  };
};

/** A release as GitHub's API, and Forgejo's and Gitea's, give one. */
export const releaseOf = r => ({
  tagName: r.tag_name,
  name: r.name,
  draft: Boolean(r.draft),
  prerelease: Boolean(r.prerelease),
  publishedAt: r.published_at ?? null,
  htmlUrl: r.html_url
});

/**
 * The entry of a collection, with the snapshot to store, from what it opened with and what its forge read.
 * `named` tells both the forge and its host, and `extra` is the entry's own; a part with a default is one
 * that a forge lacks or a collection of it does not read.
 */
export const closeCollection = (
  {stored, baseline, errors, unread, collectedAt, since},
  {
    repo,
    project,
    named = {},
    extra = {},
    ghUser,
    readOpen,
    isCapped,
    htmlUrl,
    publicOnly = false,
    meta,
    advisories = {},
    items,
    discussions = {},
    forks = null,
    watchers = null,
    stars = null,
    releases,
    alerts = {},
    ci
  }
) => {
  const snapshot = {
    repo,
    ...named,
    htmlUrl,
    ghUser,
    collectedAt,
    ...(publicOnly ? {publicOnly} : {}),
    window: {
      since,
      firstRun: !baseline,
      openReadAt: readOpen ? collectedAt : (baseline.window?.openReadAt ?? baseline.collectedAt)
    },
    ...(unread.length > 0 ? {unread} : {}),
    meta,
    advisories,
    items,
    discussions,
    forks,
    watchers,
    stars,
    releases,
    alerts,
    ci: keepConclusion(ci, baseline)
  };
  const events = diff(baseline, snapshot, repo);
  return {
    repo,
    ...named,
    project,
    ...extra,
    firstRun: !baseline,
    ...(baseline !== stored ? {replacedBaseline: stored.repo} : {}),
    collectedAt,
    events,
    summary: {
      events: events.length,
      byKind: countBy(events, e => e.kind),
      openItems: Object.values(items).filter(i => i.state === 'open').length,
      advisoriesWithoutCve: Object.values(advisories).filter(
        a => a.state === 'published' && !a.cveId
      ).length,
      stars: meta.stars,
      forks: meta.forks,
      commentScan: isCapped ? 'capped' : 'full'
    },
    errors,
    snapshot
  };
};

export const ALERT_NAMES = {dependabot: 'Dependabot alert', codeScanning: 'code scanning alert'};
// GitHub's words where a repository has no such list, for anyone; it words a refusal of this login otherwise.
const IS_OFF =
  /\b(?:disabled|not enabled|must be enabled|for archived repositories|no analysis found)\b/i;

const readRepo = async ({
  owner,
  name,
  project,
  tracked = false,
  isOptedIn = () => tracked,
  baseline: stored = null,
  sinceDays,
  starLogins = false,
  ghUser,
  host = GITHUB_HOST,
  server = false,
  lean = false,
  fresh = false,
  gh,
  now = Date.now()
}) => {
  const {api, cursor, graphql} = readerOf(gh, host);
  const repo = `${owner}/${name}`,
    R = `repos/${owner}/${name}`;
  const opened = openCollection({stored, repo, sinceDays, now});
  const {baseline, guard, cut, section, asked} = opened;

  const repoMeta = await api(R);
  // By the address GitHub answers with: a repository that moved is no longer the one an admin listed.
  const isOpted = isOptedIn(repoMeta.full_name);
  if (repoMeta.private && !isOpted) return privateEntry(repoMeta.full_name, project);
  const meta = {
    stars: repoMeta.stargazers_count,
    forks: repoMeta.forks_count,
    watchers: repoMeta.subscribers_count,
    openIssues: repoMeta.open_issues_count,
    hasDiscussions: Boolean(repoMeta.has_discussions),
    defaultBranch: repoMeta.default_branch
  };
  // Read whole, these lists can't fit `/pickup`'s time. The fleet sweep shares this baseline and
  // names who forked or watched, so a lean collection carries the names and counts as stored.
  if (lean && baseline) {
    meta.forks = baseline.meta?.forks ?? meta.forks;
    meta.watchers = baseline.meta?.watchers ?? meta.watchers;
  }

  // A private report or a draft, which GitHub shows to the repository's own people alone.
  const unpublished = [];
  const readAdvisories = async () => {
    const {list, complete} = await cursor(`${R}/security-advisories?per_page=100`);
    if (!complete) cut('advisories')(list.length);
    const records = {};
    for (const a of list) {
      if (!isOpted && !a.published_at) {
        if (a.state !== 'closed') unpublished.push(a);
        continue;
      }
      records[a.ghsa_id] = {
        cveId: a.cve_id ?? null,
        state: a.state,
        severity: a.severity ?? null,
        summary: a.summary,
        publishedAt: a.published_at ?? null,
        updatedAt: a.updated_at ?? null,
        comments: a.comments ?? null,
        htmlUrl: a.html_url
      };
    }
    return records;
  };
  // Stored while the repository was opted in, an unpublished one stays no longer than that.
  const publicOnes = held =>
    isOpted ? held : Object.fromEntries(Object.entries(held).filter(([, a]) => a.publishedAt));
  // GitHub answers 404 for a private repository's advisories, and Enterprise Server has none.
  const advisoriesNow = () =>
    repoMeta.private || server ? {} : section('advisories', readAdvisories, publicOnes);

  // A reaction never bumps updated_at, so a full collection reads every open item; a lean one with
  // a baseline reads only what moved. `fresh` reads the open list whole again, dropping a thread
  // deleted or moved to another repository.
  const readOpen = !lean || !baseline || fresh;
  const listOf = (where, query, expected) =>
    api(`${R}/issues?${query}`, {paginate: true, onCut: cut(where), expected});
  const scanCap = lean ? LEAN_SCAN_CAP : COMMENT_SCAN_CAP;
  // `{items, scans}`: the threads, and the reads of their comments still to run.
  const readThreads = async () => {
    const lists = await Promise.all([
      readOpen ? listOf('issues:open', 'state=open', meta.openIssues) : [],
      listOf('issues:since', `state=all&since=${encodeURIComponent(asked)}`)
    ]);
    const raw = new Map(lists.flat().map(it => [it.number, it]));
    const items = {};
    const scans = [];
    for (const it of [...raw.values()].sort((a, b) => b.comments - a.comments)) {
      const record = threadOf(it);
      items[it.number] = record;
      const scan = commentsOf(it, record);
      if (scan !== null && scans.length < scanCap) scans.push(scan);
    }
    if (!readOpen) keepOpen(items, baseline);
    keepClosed(items, baseline, now);
    return {items, scans};
  };
  const threadOf = it => {
    const isPr = Boolean(it.pull_request);
    const record = {
      isPr: isPr,
      title: it.title,
      excerpt: excerptOf(it.body),
      state: isPr && it.pull_request?.merged_at ? 'merged' : it.state,
      author: it.user?.login ?? null,
      bot: isBot(it.user?.login, it.user?.type),
      association: it.author_association ?? null,
      createdAt: it.created_at,
      updatedAt: it.updated_at,
      comments: it.comments ?? 0,
      // Unread in a lean collection is unknown, never zero: `diff` then compares the issue's comments.
      reviewComments: lean && isPr ? null : 0,
      reactions: it.reactions?.total_count ?? 0,
      commentReactions: null,
      lastComment: null,
      labels: (it.labels ?? []).map(l => l.name),
      assignees: (it.assignees ?? []).map(a => a.login).filter(Boolean),
      // null when this run could not tell.
      ownerCommented: null,
      htmlUrl: it.html_url
    };
    if (isPr) record.draft = Boolean(it.draft);
    return record;
  };
  // Fills in what needs no read of the thread's comments, and answers that read, or null for none.
  const commentsOf = (it, record) => {
    const {isPr} = record;
    const old = baseline?.items?.[it.number];
    // A lean collection, `/pickup`'s, reads an item's comments only when it moved, and a first one
    // reads none, since it reports no movement: what was read of an unmoved item still holds.
    const unmoved = lean && (!baseline || old?.updatedAt === it.updated_at);
    if (record.comments === 0 && !isPr) {
      record.commentReactions = 0;
      record.ownerCommented = false;
      return null;
    }
    if (unmoved) {
      record.reviewComments = old?.reviewComments ?? (isPr ? null : 0);
      record.commentReactions = old?.commentReactions ?? null;
      record.lastComment = old?.lastComment ?? null;
      record.ownerCommented = old?.ownerCommented ?? null;
      return null;
    }
    const read = (where, route) =>
      guard(`${where}:#${it.number}`, () => api(`${R}/${route}`, {paginate: true}), null);
    return async () => {
      const [comments, reviews] = await Promise.all([
        read('comments', `issues/${it.number}/comments`),
        isPr ? read('review-comments', `pulls/${it.number}/comments`) : []
      ]);
      if (!comments || !reviews) return;
      const posts = [...comments, ...reviews];
      record.reviewComments = reviews.length;
      record.commentReactions = posts.reduce((s, c) => s + (c.reactions?.total_count ?? 0), 0);
      record.lastComment = latestComment(posts);
      record.ownerCommented = posts.some(c => c.user?.login === ghUser);
    };
  };

  const ownIn = (posts, total) =>
    posts.some(c => c.viewerDidAuthor) ? true : posts.length < total ? null : false;
  const discussionOf = d => {
    const {nodes, totalCount} = d.comments;
    const replies = nodes.reduce((sum, c) => sum + c.replies.totalCount, 0);
    return {
      title: d.title,
      excerpt: excerptOf(d.body),
      closed: d.closed,
      answered: d.isAnswered,
      author: d.author?.login ?? null,
      bot: isBot(d.author?.login, d.author?.__typename),
      association: d.authorAssociation ?? null,
      category: d.category?.name ?? null,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
      comments: totalCount,
      replies,
      reactions: d.reactions.totalCount,
      commentReactions: nodes.reduce((s, c) => s + c.reactions.totalCount, 0),
      lastComment: latestComment(nodes),
      // viewer* is the login gh runs as.
      ownerCommented: ownIn(nodes, totalCount + replies),
      ownerReacted: (d.reactionGroups ?? []).some(g => g.viewerHasReacted),
      url: d.url
    };
  };
  // As `commentsOf` does for a thread: the replies are read whole for a discussion that moved.
  const repliesOf = (d, record) => {
    const old = baseline?.discussions?.[d.number];
    if (record.replies === 0 || !baseline) return null;
    if (old?.updatedAt === d.updatedAt) {
      record.lastComment = old.lastComment ?? null;
      record.ownerCommented = old.ownerCommented ?? null;
      return null;
    }
    return async () => {
      const posts = await guard(
        `replies:#${d.number}`,
        async () =>
          (
            await graphql(DISCUSSION_QUERY, {owner, name, number: d.number})
          ).repository.discussion.comments.nodes.flatMap(c => [c, ...c.replies.nodes]),
        null
      );
      if (!posts) return;
      record.lastComment = latestComment(posts);
      record.ownerCommented = ownIn(posts, record.comments + record.replies);
    };
  };
  // The newest come first, so a collection that reads only what moved stops at the first page that reaches
  // past its window, and carries the rest, as it does the threads.
  const stopsEarly = !readOpen && !baseline.unread?.includes('discussions');
  let replyScans = [];
  const readDiscussions = async () => {
    const records = {};
    const scans = [];
    let after = null;
    let isWhole = false;
    for (let page = 0; page < DISCUSSION_PAGES_MAX; ++page) {
      const {nodes, pageInfo} = (await graphql(DISCUSSIONS_QUERY, {owner, name, after})).repository
        .discussions;
      for (const d of nodes) {
        const record = discussionOf(d);
        records[d.number] = record;
        const scan = repliesOf(d, record);
        if (scan !== null) scans.push(scan);
      }
      isWhole = !pageInfo.hasNextPage;
      if (isWhole || (stopsEarly && nodes.at(-1)?.updatedAt < asked)) break;
      after = pageInfo.endCursor;
    }
    replyScans = scans;
    return isWhole ? records : withStored(records, baseline?.discussions ?? {});
  };
  // Comments first: the replies are read with what the threads leave of the cap.
  const readPosts = async () => {
    const talks = meta.hasDiscussions ? section('discussions', readDiscussions) : {};
    const {items, scans} = await readThreads();
    const comments = Promise.all(scans.map(scan => scan()));
    const discussions = await talks;
    const replies = replyScans.slice(0, scanCap - scans.length);
    await Promise.all([comments, ...replies.map(scan => scan())]);
    return {items, discussions, isCapped: scans.length + replies.length >= scanCap};
  };

  const heldForks = baseline?.forks ?? null;
  const readForks = () => {
    if (lean || (heldForks && meta.forks === baseline?.meta?.forks)) return heldForks;
    return guard(
      'forks',
      async () =>
        (await api(`${R}/forks?sort=newest`, {paginate: true})).map(f => ({
          login: f.owner?.login ?? null,
          fullName: f.full_name,
          createdAt: f.created_at
        })),
      heldForks
    );
  };
  // A watcher subscribes to notifications, so a spam account watching is worth a name; a star is not.
  const heldWatchers = baseline?.watchers ?? null;
  const readWatchers = () => {
    if (lean || (heldWatchers && meta.watchers === baseline?.meta?.watchers)) return heldWatchers;
    return guard(
      'watchers',
      async () => (await api(`${R}/subscribers`, {paginate: true})).map(u => u.login ?? null),
      heldWatchers
    );
  };
  const heldStars = baseline?.stars ?? null;
  // Names not read now keep their count too, or the next sweep would see nobody new.
  if (!starLogins && heldStars) meta.stars = baseline.meta?.stars ?? meta.stars;
  const readStars = () => {
    if (!starLogins || (heldStars && meta.stars === baseline?.meta?.stars)) return heldStars;
    return guard(
      'stars',
      async () =>
        (
          await api(`${R}/stargazers`, {
            paginate: true,
            headers: ['Accept: application/vnd.github.star+json']
          })
        ).map(s => s.user?.login ?? null),
      heldStars
    );
  };

  const readReleases = async () =>
    Object.fromEntries((await api(`${R}/releases?per_page=30`)).map(r => [r.id, releaseOf(r)]));

  // A count that this login can't read, or this look didn't get, stands as another left it, with its date.
  const alertSet = async (kind, route, severity) => {
    try {
      const {list, complete} = await cursor(`${route}&per_page=100`);
      const set = {open: list.length, bySeverity: countBy(list, severity)};
      if (!complete) set.truncated = true;
      return set;
    } catch (err) {
      const held = baseline?.alerts?.[kind];
      return held?.open === undefined || IS_OFF.test(err.message)
        ? {unavailable: err.message, status: err.status ?? null}
        : {...held, asOf: held.asOf ?? baseline.collectedAt};
    }
  };
  const readAlerts = async () => {
    const [dependabot, codeScanning] = await Promise.all([
      alertSet(
        'dependabot',
        `${R}/dependabot/alerts?state=open`,
        a => a.security_advisory?.severity
      ),
      alertSet('codeScanning', `${R}/code-scanning/alerts?state=open`, a => a.rule?.severity)
    ]);
    return {dependabot, codeScanning};
  };

  // The branch's newest commit answers by its own runs: the list of a branch's runs can come back
  // old, and Dependabot's updater and CodeQL (`event: "dynamic"`) can fill a page of it. A commit
  // may have no run, as in a repository that tests pull requests alone, so the last commit with
  // one, or a pull request merged since, stands in.
  const branch = encodeURIComponent(meta.defaultBranch);
  const runsBy = async query =>
    ((await api(`${R}/actions/runs?${query}&per_page=100`)).workflow_runs ?? []).sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
  const branchRuns = async (query = '') =>
    (await runsBy(`branch=${branch}${query}`)).filter(
      r => r.event !== 'dynamic' && r.event !== 'pull_request'
    );
  const tipOf = async () => {
    try {
      return (await api(`${R}/git/ref/heads/${branch}`)).object.sha;
    } catch (err) {
      // An empty repository has no commit: 409, or 404.
      if (err.status === 404 || err.status === 409) return null;
      throw err;
    }
  };
  // Only a whole list of jobs shows that none of them failed.
  const unrunJobs = run =>
    guard(
      'ci:jobs',
      async () => {
        const {jobs, total_count} = await api(`${R}/actions/runs/${run.id}/jobs?per_page=100`);
        return jobs.length < total_count ? [] : unrunOf(jobs);
      },
      []
    );
  // A commit's workflows read as one: each one's newest run counts, and a failed one wins, then any other
  // that is not green, so a passing style check, or a skipped workflow, never hides failing tests, nor does
  // one that no machine ran.
  const ciOfCommit = async (runs, pullRequest) => {
    const each = newestOfEach(runs);
    let unrun = null;
    for (const run of each) {
      if (run.conclusion !== 'failure') continue;
      const ci = ciOf(run, pullRequest);
      const read = withUnrun(ci, await unrunJobs(run));
      if (read === ci) return ci;
      unrun ??= read;
    }
    const other = each.find(run => run.conclusion !== 'failure' && !GREEN.has(run.conclusion));
    if (other) return ciOf(other, pullRequest);
    return unrun ?? ciOf(each.find(run => run.conclusion === 'success') ?? each[0], pullRequest);
  };
  const readCi = async () => {
    const tip = await tipOf();
    const own = tip === null ? [] : await branchRuns(`&head_sha=${tip}`);
    if (own.length > 0) return ciOfCommit(own);
    const runs = await branchRuns();
    const head = runs[0] ?? null;
    const merged = (
      await api(`${R}/pulls?state=closed&base=${branch}&sort=updated&direction=desc&per_page=10`)
    )
      .filter(p => p.merged_at && (!head || p.merged_at > head.created_at))
      .sort((a, b) => b.merged_at.localeCompare(a.merged_at));
    for (const p of merged) {
      const prRuns = await runsBy(`event=pull_request&head_sha=${p.head.sha}`);
      if (prRuns.length > 0) return ciOfCommit(prRuns, {number: p.number, mergedAt: p.merged_at});
    }
    if (head) {
      const last = await ciOfCommit(runs.filter(r => r.head_sha === head.head_sha));
      return baseline?.ci?.updatedAt > last.updatedAt ? baseline.ci : last;
    }
    // Dependabot's and code scanning's workflows are `dynamic/`; a file of ours with no run is a miss.
    const files = (await api(`${R}/actions/workflows?per_page=100`)).workflows
      .filter(w => w.state === 'active' && w.path.startsWith('.github/workflows/'))
      .map(w => w.path);
    if (files.length > 0)
      throw new Error(`no run found on ${meta.defaultBranch} for ${files.join(', ')}`);
    return null;
  };

  const [{items, discussions, isCapped}, advisories, forks, watchers, stars, releases, alerts, ci] =
    await Promise.all([
      readPosts(),
      advisoriesNow(),
      readForks(),
      readWatchers(),
      readStars(),
      section('releases', readReleases),
      readAlerts(),
      guard('ci', readCi, baseline?.ci ?? null)
    ]);
  const withCve = unpublished.filter(a => a.cve_id).length;
  const noAlerts = Object.keys(alerts).filter(kind => alerts[kind].unavailable !== undefined);
  return closeCollection(opened, {
    repo,
    project,
    ghUser,
    readOpen,
    isCapped,
    htmlUrl: repoMeta.html_url,
    meta,
    advisories,
    items,
    discussions,
    forks,
    watchers,
    stars,
    releases,
    alerts,
    ci,
    named: host === GITHUB_HOST ? {} : {host},
    extra: {
      ...(server ? {absent: ['advisories', ...noAlerts]} : {}),
      ...(unpublished.length > 0
        ? {
            withheld: {
              what: `${plural(unpublished.length, 'unpublished security advisory', 'unpublished security advisories')}${withCve > 0 ? ` (${withCve} with a CVE)` : ''}`,
              url: `${repoMeta.html_url}/security/advisories`
            }
          }
        : {})
    }
  });
};

// A private repository is read only when `isOptedIn` takes its address, or `tracked`. Resolves to the
// entry a digest's `repos` holds; `{…, skipped: true, reason: 'private'}`; or
// `{repo, project, error, events: [], summary}` when it could not be read.
export const collectRepo = async ({gh = runGh, ...options}) => {
  try {
    return await gated(options.lean ? CALLS_AT_ONCE : 1, run =>
      readRepo({...options, gh: args => run(() => gh(args))})
    );
  } catch (err) {
    return failedEntry({repo: `${options.owner}/${options.name}`, project: options.project}, err);
  }
};

const isCount = n => typeof n === 'number';

export const diff = (b, s, repo) => {
  const events = [];
  const push = (kind, extra) => events.push({kind, repo, ...extra});
  if (!b) return events;
  const readIn = name => (b.unread?.includes(name) ? {} : s[name]);

  for (const [id, a] of Object.entries(readIn('advisories'))) {
    const o = b.advisories?.[id];
    const ref = {id, summary: a.summary, severity: a.severity, htmlUrl: a.htmlUrl};
    if (!o) push('advisory.new', {...ref, state: a.state, cveId: a.cveId});
    else {
      if (!o.cveId && a.cveId) push('advisory.cveAssigned', {...ref, cveId: a.cveId});
      if (o.state !== a.state) push('advisory.state', {...ref, from: o.state, to: a.state});
      else if (o.updatedAt !== a.updatedAt && o.cveId === a.cveId)
        push('advisory.updated', {...ref, updatedAt: a.updatedAt});
      // A comment moves no time of its advisory's; a count one side did not read is unknown.
      if (isCount(o.comments) && a.comments > o.comments)
        push('advisory.comments', {...ref, delta: a.comments - o.comments, total: a.comments});
    }
  }

  const newFrom = beforeOverlap(b.collectedAt);
  const itemEvents = (type, current, previous, key) => {
    for (const [n, it] of Object.entries(current)) {
      const o = previous?.[n];
      const sigil = n.startsWith('!') ? '!' : null;
      const number = Number(sigil ? n.slice(1) : n);
      const ref = {
        number,
        ...(sigil ? {sigil} : {}),
        title: it.title,
        author: it.author,
        bot: Boolean(it.bot),
        url: it.htmlUrl ?? it.url
      };
      const state = key.state(it),
        prevState = o ? key.state(o) : null;
      // A count one side did not read, a pull request's reviews or a discussion's replies, is
      // unknown, so it is left out of both.
      const more = ['reviewComments', 'replies'].filter(
        name => isCount(it[name]) && (!o || isCount(o[name]))
      );
      const totalOf = x => more.reduce((sum, name) => sum + x[name], x.comments ?? 0);
      const comments = totalOf(it),
        prevComments = o ? totalOf(o) : 0;
      const reactions = (it.reactions ?? 0) + (it.commentReactions ?? 0),
        prevReactions = o ? (o.reactions ?? 0) + (o.commentReactions ?? 0) : 0;
      if (!o) {
        if (it.createdAt >= newFrom)
          push(`${type}.new`, {
            ...ref,
            state,
            comments,
            reactions,
            excerpt: it.excerpt ?? null,
            association: it.association ?? null
          });
        else
          push(`${type}.updated`, {
            ...ref,
            state,
            comments,
            reactions,
            excerpt: it.excerpt ?? null,
            note: 'not in baseline',
            lastComment: it.lastComment ?? null
          });
        continue;
      }
      let moved = false;
      if (state !== prevState) {
        push(`${type}.state`, {...ref, from: prevState, to: state});
        moved = true;
      }
      if (comments > prevComments) {
        push(`${type}.comments`, {
          ...ref,
          delta: comments - prevComments,
          total: comments,
          lastComment: it.lastComment ?? null
        });
        moved = true;
      }
      if (
        it.commentReactions !== null &&
        o.commentReactions !== null &&
        reactions !== prevReactions
      ) {
        push(`${type}.reactions`, {...ref, delta: reactions - prevReactions, total: reactions});
        moved = true;
      } else if (it.reactions !== o.reactions) {
        push(`${type}.reactions`, {
          ...ref,
          delta: it.reactions - o.reactions,
          total: it.reactions
        });
        moved = true;
      }
      if (!moved && it.updatedAt !== o.updatedAt)
        push(`${type}.updated`, {...ref, updatedAt: it.updatedAt});
    }
  };
  itemEvents(
    'item',
    Object.fromEntries(
      Object.entries(s.items).map(([n, it]) => [n, {...it, kind: it.isPr ? 'pr' : 'issue'}])
    ),
    b.items,
    {state: it => it.state}
  );
  for (const e of events)
    if (e.kind.startsWith('item.')) {
      const it = s.items[e.sigil ? `${e.sigil}${e.number}` : e.number];
      e.kind = `${it?.isPr ? 'pr' : 'issue'}.${e.kind.slice(5)}`;
    }
  itemEvents('discussion', readIn('discussions'), b.discussions, {
    state: d => (d.closed ? 'closed' : 'open')
  });

  if (s.forks && b.forks) {
    const now = new Set(s.forks.map(f => f.login));
    const prev = new Set(b.forks.map(f => f.login));
    for (const f of s.forks)
      if (!prev.has(f.login))
        push('fork.new', {login: f.login, fullName: f.fullName, createdAt: f.createdAt});
    for (const f of b.forks)
      if (!now.has(f.login)) push('fork.removed', {login: f.login, fullName: f.fullName});
  } else if (s.meta.forks !== b.meta?.forks)
    push('forks.count', {from: b.meta?.forks ?? null, to: s.meta.forks});

  if (s.stars && b.stars) {
    const prev = new Set(b.stars),
      now = new Set(s.stars);
    for (const login of s.stars) if (!prev.has(login)) push('star.new', {login});
    for (const login of b.stars) if (!now.has(login)) push('star.removed', {login});
  } else if (s.meta.stars !== b.meta?.stars) {
    push('stars.count', {
      from: b.meta?.stars ?? null,
      to: s.meta.stars,
      delta: s.meta.stars - (b.meta?.stars ?? 0)
    });
  }
  if (s.watchers && b.watchers) {
    const prev = new Set(b.watchers),
      now = new Set(s.watchers);
    for (const login of s.watchers) if (!prev.has(login)) push('watcher.new', {login});
    for (const login of b.watchers) if (!now.has(login)) push('watcher.removed', {login});
  } else if (s.meta.watchers !== b.meta?.watchers && b.meta?.watchers !== undefined)
    push('watchers.count', {from: b.meta.watchers, to: s.meta.watchers});

  for (const [id, r] of Object.entries(readIn('releases'))) {
    const o = b.releases?.[id];
    // GitHub numbers a release; GitLab names it by its tag.
    const ref = {
      id: /^\d+$/.test(id) ? Number(id) : id,
      tag: r.tagName,
      name: r.name,
      url: r.htmlUrl
    };
    if (!o) push('release.new', {...ref, draft: r.draft, prerelease: r.prerelease});
    else if (o.draft && !r.draft) push('release.published', {...ref, publishedAt: r.publishedAt});
  }

  for (const kind of ['dependabot', 'codeScanning']) {
    const now = s.alerts?.[kind],
      prev = b.alerts?.[kind];
    if (now?.open !== undefined && prev?.open !== undefined && now.open !== prev.open)
      push(`alerts.${kind}`, {from: prev.open, to: now.open, bySeverity: now.bySeverity});
  }
  const was = concluded(b.ci);
  if (s.ci?.conclusion && was !== null && s.ci.conclusion !== was)
    push('ci.conclusion', {
      from: was,
      to: s.ci.conclusion,
      name: s.ci.name,
      url: s.ci.htmlUrl
    });
  return events;
};

// The shape renderBrief, runRecord, and appendRuns take; the caller leaves skipped entries out.
export const digestOf = (
  repos,
  {mode, ghUser, collectedAt = new Date().toISOString(), packagesOnly = false, packageErrors = []}
) => ({
  collectedAt: collectedAt,
  mode,
  ghUser: ghUser,
  ...(packagesOnly ? {packagesOnly: true} : {}),
  repos,
  ...(packageErrors.length ? {packageErrors: packageErrors} : {}),
  totals: {
    repos: repos.filter(r => r.github !== false).length,
    events: repos.reduce((n, r) => n + r.events.length, 0),
    firstRun: repos.filter(r => r.firstRun).length,
    errors: repos.filter(r => r.error).length,
    partialErrors: repos.reduce((n, r) => n + (r.errors?.length ?? 0), 0) + packageErrors.length,
    packages: repos.reduce(
      (n, r) => n + (r.packages?.packages.filter(p => p.published).length ?? 0),
      0
    )
  }
});

// Answers 'written', which claude-config's sweep looks for.
export const commitBaseline = async (api, entry) => {
  if (!entry?.snapshot) throw new TypeError(`${entry?.repo}: no snapshot to commit`);
  const path = baselinePath(entry.project, entry.forge);
  const text = `${JSON.stringify(entry.snapshot, null, 2)}\n`;
  const answer = await api(path, {method: 'PUT', body: text, contentType: TEXT});
  if (!isOk(answer)) throw failure('PUT', path, answer);
  return 'written';
};

// `#5`, or `!5` for a GitLab merge request, whose snapshot key carries its sign.
export const itemRef = e => `${e.sigil ?? '#'}${e.number}`;

export const keyRef = key => (String(key).startsWith('!') ? String(key) : `#${key}`);

const moreComments = n => `+${n} comment${n === 1 ? '' : 's'}`;

export const eventLine = e => {
  const who = e.author ? ` by ${e.author}${e.bot ? ' (bot)' : ''}` : '';
  switch (true) {
    case e.kind.startsWith('advisory.'):
      return `${e.kind} ${e.id}${e.cveId ? ` ${e.cveId}` : ''}${e.from ? ` ${e.from} → ${e.to}` : ''}${e.delta ? ` (${moreComments(e.delta)})` : ''} — ${e.summary}`;
    case /^(issue|pr|discussion)\./.test(e.kind): {
      const detail = e.kind.endsWith('.state')
        ? `${e.from} → ${e.to}`
        : e.kind.endsWith('.comments')
          ? `${moreComments(e.delta)}${e.lastComment ? `, last ${e.lastComment.author}${e.lastComment.excerpt ? `: "${e.lastComment.excerpt}"` : ''}` : ''}`
          : e.kind.endsWith('.reactions')
            ? `${e.delta > 0 ? '+' : ''}${e.delta} reaction${Math.abs(e.delta) === 1 ? '' : 's'}`
            : (e.note ?? '');
      return `${e.kind} ${itemRef(e)}${who} — ${e.title}${detail ? ` (${detail})` : ''}${e.excerpt ? ` — ${e.excerpt}` : ''}`;
    }
    case e.kind === 'fork.new' || e.kind === 'fork.removed':
      return `${e.kind} ${e.login} (${e.fullName})`;
    case /^(star|watcher)\.(new|removed)$/.test(e.kind):
      return `${e.kind} ${e.login}`;
    case /count$/.test(e.kind):
      return `${e.kind} ${e.from} → ${e.to}`;
    case e.kind.startsWith('release.'):
      return `${e.kind} ${e.tag}${e.name ? ` — ${e.name}` : ''}`;
    case e.kind.startsWith('alerts.'):
      return `${e.kind} ${e.from} → ${e.to} open`;
    case e.kind === 'ci.conclusion':
      return `ci ${e.name}: ${e.from} → ${e.to}`;
    case e.kind === 'package.dependents':
      return `package.dependents ${e.package} ${e.from} → ${e.to}`;
    default:
      return `${e.kind} ${JSON.stringify(e)}`;
  }
};

// Events alone: the snapshots are the baselines'. A project with packages and no repository enters
// only when it moved.
export const runRecord = digest => ({
  collectedAt: digest.collectedAt,
  mode: digest.mode,
  ...(digest.packagesOnly ? {packagesOnly: true} : {}),
  ghUser: digest.ghUser ?? null,
  totals: digest.totals,
  repos: digest.repos
    .filter(r => r.github !== false || r.events.length)
    .map(r =>
      r.error
        ? {
            repo: r.repo,
            project: r.project,
            ...(r.forge ? {forge: r.forge} : {}),
            error: r.error,
            events: [],
            summary: r.summary
          }
        : {
            repo: r.repo,
            project: r.project,
            ...(r.forge ? {forge: r.forge} : {}),
            ...(r.github === false ? {github: false} : {}),
            firstRun: Boolean(r.firstRun),
            since: r.since ?? r.snapshot?.window?.since ?? null,
            events: r.events,
            summary: r.summary,
            errors: r.errors ?? []
          }
    )
});

// One line a project, when the run carries events, is a fleet run, or `always` says so; `fields`
// join the record. Resolves to the paths written.
export const appendRuns = async (api, digest, {always = false, fields = {}} = {}) => {
  const worthStoring =
    always || (digest.mode === 'fleet' && !digest.packagesOnly) || digest.totals?.events > 0;
  if (!worthStoring) return [];
  const {repos, ...run} = {...runRecord(digest), ...fields};
  const written = [];
  for (const project of new Set(repos.map(r => r.project))) {
    const path = runsPath(
      project,
      digest.collectedAt,
      repos.find(r => r.project === project).forge
    );
    const line = `${JSON.stringify({...run, repos: repos.filter(r => r.project === project)})}\n`;
    const answer = await api(path, {method: 'POST', body: line, contentType: TEXT});
    if (!isOk(answer)) throw failure('POST', path, answer);
    written.push(path);
  }
  return written;
};

const plural = (n, word, words = `${word}s`) => `${n} ${n === 1 ? word : words}`;
const short = iso => (iso ?? '').replace(/T(\d\d:\d\d).*$/, ' $1');

// Weights order the brief's phrases: a number is worth a line, 'counter' folds into the tail line,
// null stays in the JSON (the account's own single comment, an edit or a label change).
const shortRepo = (repo, ghUser) =>
  ghUser && repo.startsWith(`${ghUser}/`) ? repo.slice(ghUser.length + 1) : repo;
const signed = n => (n > 0 ? `+${n}` : String(n));
const itemWord = e => {
  if (e.kind.startsWith('pr.')) return e.sigil === '!' ? 'MR' : 'PR';
  return e.kind.startsWith('discussion.') ? 'discussion' : 'issue';
};

const isItemKind = kind => /^(issue|pr|discussion)\./.test(kind);

const briefWeight = (e, ghUser) => {
  const k = e.kind;
  if (k.startsWith('advisory.')) return 0;
  if (isItemKind(k)) {
    if (k.endsWith('.new')) return e.bot ? 'counter' : 1;
    if (k.endsWith('.comments'))
      return e.lastComment?.author && e.lastComment.author === ghUser && e.delta === 1 ? null : 2;
    if (k.endsWith('.state')) return 3;
    if (k.endsWith('.updated')) return e.note ? 2 : null;
    return 'counter';
  }
  if (k.startsWith('release.') || k === 'ci.conclusion') return 4;
  if (k.startsWith('alerts.')) return e.to > e.from ? 4 : 'counter';
  return 'counter';
};

const quoteExcerpt = (text, n) => (text ? `: "${clip(text, n)}"` : '');

const briefPhrase = e => {
  const k = e.kind;
  if (k === 'advisory.new')
    return `advisory ${e.id} (${e.state}${e.severity ? `, ${e.severity}` : ''}${e.cveId ? `, ${e.cveId}` : ''}) "${e.summary}"`;
  if (k === 'advisory.cveAssigned') return `advisory ${e.id} got ${e.cveId}`;
  if (k === 'advisory.state') return `advisory ${e.id} ${e.from} → ${e.to}`;
  if (k === 'advisory.updated') return `advisory ${e.id} updated`;
  if (k === 'advisory.comments')
    return `advisory ${e.id} got ${e.delta} new comment${e.delta === 1 ? '' : 's'}`;
  if (k === 'release.new')
    return `release ${e.tag}${e.draft ? ' (draft)' : ''}${e.prerelease ? ' (prerelease)' : ''}`;
  if (k === 'release.published') return `release ${e.tag} published`;
  if (k === 'ci.conclusion') return `CI ${e.name}: ${e.from} → ${e.to}`;
  if (k.startsWith('alerts.'))
    return `${k === 'alerts.dependabot' ? 'Dependabot' : 'code scanning'} alerts ${e.from} → ${e.to}`;
  if (!isItemKind(k)) return eventLine(e);
  if (k.endsWith('.new'))
    return `new ${itemWord(e)} ${itemRef(e)} by ${e.author} "${e.title}"${e.excerpt ? ` — ${clip(e.excerpt, 80)}` : ''}`;
  if (k.endsWith('.comments')) {
    const lc = e.lastComment;
    return `${itemWord(e)} ${itemRef(e)} "${clip(e.title, 50)}" +${plural(e.delta, 'comment')}${lc ? ` by ${lc.author}${quoteExcerpt(lc.excerpt, 80)}` : ''}`;
  }
  if (k.endsWith('.state'))
    return `${itemWord(e)} ${itemRef(e)} "${clip(e.title, 50)}" ${e.from} → ${e.to}`;
  if (k.endsWith('.updated'))
    return `${itemWord(e)} ${itemRef(e)} "${clip(e.title, 50)}" active, not in the baseline (${plural(e.comments ?? 0, 'comment')}${e.lastComment ? `, last by ${e.lastComment.author}${quoteExcerpt(e.lastComment.excerpt, 80)}` : ''})`;
  return eventLine(e);
};

const briefCounters = (repos, ghUser) => {
  const stars = new Map(),
    forks = new Map(),
    forkLogins = new Map(),
    watchers = new Map(),
    watcherLogins = new Map(),
    dependents = new Map(),
    reactions = new Map(),
    bots = [],
    alertsDown = [];
  const add = (m, key, n) => m.set(key, (m.get(key) ?? 0) + n);
  const name_ = (m, key, login) => m.set(key, [...(m.get(key) ?? []), login]);
  for (const r of repos) {
    const name = shortRepo(r.repo, ghUser);
    for (const e of r.events) {
      const k = e.kind;
      if (k === 'package.dependents') add(dependents, e.package, e.delta ?? e.to - e.from);
      else if (k === 'stars.count') add(stars, name, e.delta ?? e.to - e.from);
      else if (k === 'star.new') add(stars, name, 1);
      else if (k === 'star.removed') add(stars, name, -1);
      else if (k === 'fork.new') {
        add(forks, name, 1);
        name_(forkLogins, name, e.login);
      } else if (k === 'fork.removed') add(forks, name, -1);
      else if (k === 'forks.count') add(forks, name, e.to - e.from);
      else if (k === 'watcher.new') {
        add(watchers, name, 1);
        name_(watcherLogins, name, e.login);
      } else if (k === 'watcher.removed') add(watchers, name, -1);
      else if (k === 'watchers.count') add(watchers, name, e.to - e.from);
      else if (isItemKind(k) && k.endsWith('.reactions'))
        add(reactions, `${name}${itemRef(e)}`, e.delta);
      else if (isItemKind(k) && k.endsWith('.new') && e.bot)
        bots.push(`${itemWord(e)} ${name}${itemRef(e)} by ${e.author}`);
      else if (k.startsWith('alerts.') && e.to < e.from)
        alertsDown.push(
          `${name} ${k.slice(7).replace(/[A-Z]/g, c => ` ${c.toLowerCase()}`)} ${e.from} → ${e.to}`
        );
    }
  }
  const total = m => [...m.values()].reduce((a, b) => a + b, 0);
  const list = (m, fmt) => [...m].map(fmt).join(', ');
  const parts = [];
  if (stars.size)
    parts.push(`stars ${signed(total(stars))} (${list(stars, ([k, v]) => `${k} ${signed(v)}`)})`);
  if (forks.size)
    parts.push(
      `forks ${signed(total(forks))} (${list(forks, ([k, v]) => `${k} ${signed(v)}${forkLogins.has(k) ? `: ${forkLogins.get(k).join(', ')}` : ''}`)})`
    );
  if (watchers.size)
    parts.push(
      `watchers ${signed(total(watchers))} (${list(watchers, ([k, v]) => `${k} ${signed(v)}${watcherLogins.has(k) ? `: ${watcherLogins.get(k).join(', ')}` : ''}`)})`
    );
  if (dependents.size)
    parts.push(
      `dependents ${signed(total(dependents))} (${list(dependents, ([k, v]) => `${k} ${signed(v)}`)})`
    );
  if (reactions.size)
    parts.push(
      `reactions ${signed(total(reactions))} (${list(reactions, ([k, v]) => `${k} ${signed(v)}`)})`
    );
  if (bots.length) parts.push(`bots: ${bots.join(', ')}`);
  if (alertsDown.length) parts.push(`alerts down (${alertsDown.join('; ')})`);
  return parts;
};

// `header` and `footer` are a caller's own lines, each a function of the brief's numbers ({repos,
// moved, active, live, since}); `counters`, of the repositories counted, adds to the counters line.
// A `footer` takes the fleet run's quiet count's place.
export const renderBrief = (digest, {header = true, footer = null, counters = null} = {}) => {
  if (digest.skipped)
    return `skipped: ${digest.reason}${digest.remote ? ` (${digest.remote})` : ''}`;
  if (digest.error) return `${digest.error}: ${digest.message} — ${digest.hint}`;
  const ghUser = digest.ghUser ?? null;
  const fleet = digest.mode === 'fleet';
  const live = digest.repos.filter(r => !r.error && !r.firstRun && !r.skipped);
  const moved = [];
  let active = 0;
  for (const r of live) {
    const weighted = r.events.map(e => ({w: briefWeight(e, ghUser), e})).filter(x => x.w !== null);
    if (weighted.length && r.github !== false) ++active;
    const lead = weighted.filter(x => typeof x.w === 'number').sort((a, b) => a.w - b.w);
    if (lead.length)
      moved.push({
        name: shortRepo(r.repo, ghUser),
        weight: lead[0].w,
        phrases: lead.map(x => briefPhrase(x.e))
      });
  }
  moved.sort((a, b) => a.weight - b.weight || a.name.localeCompare(b.name));
  const sinces = live
    .map(r => r.since ?? r.snapshot?.window?.since)
    .filter(Boolean)
    .sort();
  const since = digest.since ?? digest.stored?.since ?? sinces[0] ?? null;
  const stamp = since ? short(since) : 'the baseline';
  const stored = digest.stored
    ? ` (${plural(digest.stored.runs, 'stored run')}, newest ${short(digest.collectedAt)})`
    : '';
  const numbers = {
    repos: digest.totals?.repos ?? digest.repos.length,
    moved: moved.length,
    active,
    live: live.filter(r => r.github !== false).length,
    since: stamp
  };
  const lines = [];
  if (typeof header === 'function') lines.push(header(numbers));
  else if (header) {
    if (fleet)
      lines.push(
        `Fleet movement since ${stamp} — ${plural(digest.totals?.repos ?? digest.repos.length, 'repository', 'repositories')}, ${moved.length} with movement${stored}`
      );
    else
      lines.push(
        `${digest.repos.map(r => shortRepo(r.repo, ghUser)).join(', ')} — movement since ${stamp}${stored}`
      );
  }
  for (const m of moved) lines.push(`- ${m.name}: ${m.phrases.join('; ')}`);
  const parts = [...briefCounters(live, ghUser), ...(counters ? counters(live) : [])];
  if (parts.length) lines.push(`- counters: ${parts.join('; ')}`);
  const firstRuns = digest.repos.filter(r => r.firstRun);
  if (firstRuns.length)
    lines.push(
      fleet || digest.repos.length > 1
        ? `- first run: ${plural(firstRuns.length, 'repository', 'repositories')} (baseline recorded)`
        : `- first run — baseline recorded (${plural(firstRuns[0].summary.openItems, 'open item')}, ${plural(firstRuns[0].summary.stars, 'star')}, ${plural(firstRuns[0].summary.forks, 'fork')}${firstRuns[0].summary.advisoriesWithoutCve ? `, ${firstRuns[0].summary.advisoriesWithoutCve} published advisories without a CVE` : ''})`
    );
  const errors = digest.repos.filter(r => r.error);
  if (errors.length)
    lines.push(
      `- errors: ${errors.map(r => `${shortRepo(r.repo, ghUser)}: ${r.error.message}`).join('; ')}`
    );
  const partial =
    live.reduce((n, r) => n + (r.errors?.length ?? 0), 0) + (digest.packageErrors?.length ?? 0);
  if (partial) lines.push(`- partial errors: ${partial} (details in the collected JSON)`);
  if (footer) lines.push(...footer(numbers));
  else {
    // fleet_size: what fleet-status wrote before the rename
    const fleetSize = digest.stored
      ? (digest.stored.fleetSize ?? digest.stored.fleet_size)
      : numbers.live;
    const quiet = fleet && fleetSize !== null ? fleetSize - active : 0;
    if (quiet > 0) lines.push(`- quiet: ${plural(quiet, 'repository', 'repositories')}`);
  }
  if (lines.length === (header ? 1 : 0)) lines.push('- none');
  return lines.join('\n');
};

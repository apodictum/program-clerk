// One Forgejo or Gitea repository's state through its API, in the snapshot shape GitHub's collector
// keeps and diffed by the same rules: Forgejo's with `fetch` and the token the person saved for its
// host, every call a GET to the address saved with the token and to nowhere else; Gitea's through
// `gt`, signed in by the person's own `gt auth login`, every call naming the instance.

import {forgeTokenOf} from './forge-tokens.mjs';
import {
  DAY_MS,
  cliError,
  cliLogin,
  countBy,
  diff,
  excerptOf,
  keepClosed,
  keepOpen,
  LEAN_SCAN_CAP,
  latestComment,
  runGh
} from './github.mjs';
import {USER_AGENT} from './http.mjs';

export const CODEBERG = 'codeberg.org';

/**
 * What Forgejo has no counterpart for, or the collector does not read: its lists carry no reaction
 * counts, and a reaction moves no item's time, so reading them would cost a call an open item.
 */
export const FORGEJO_ABSENT = ['advisories', 'discussions', 'alerts', 'reactions'];

// Forgejo answers at most its MAX_RESPONSE_ITEMS, 50 unless an admin changed it; the next page's
// link says whether more follow.
const LIMIT = 50;
const PAGES_MAX = 50;

const failure = (message, status) => Object.assign(new Error(message), {status});

/** A reader of one instance's API, `url` its address as saved with `token`. */
export const readerOf = ({url, token}, http = fetch) => {
  const base = `${url}/api/v1/`;
  const get = async target => {
    // A redirect is refused, never followed: it could take the token to another address.
    const answer = await http(target, {
      headers: {
        Authorization: `token ${token}`,
        Accept: 'application/json',
        'User-Agent': USER_AGENT
      },
      redirect: 'manual'
    });
    const route = target.slice(base.length);
    if (answer.status === 204) return {body: null, link: ''};
    const type = answer.headers.get('content-type') ?? '';
    const text = await answer.text();
    if (!/[/+]json\b/.test(type))
      throw failure(
        `${route}: HTTP ${answer.status}, ${type || 'no content type'}, not the API`,
        answer.status
      );
    const body = text ? JSON.parse(text) : null;
    if (!answer.ok)
      throw failure(`${body?.message ?? route} (HTTP ${answer.status})`, answer.status);
    return {body, link: answer.headers.get('link') ?? ''};
  };
  return {api: pagedApi(get, base)};
};

/**
 * A Forgejo or Gitea API's reads over `get(target)`, which answers `{body, link}` for a URL under
 * `base`: a list walks its next-page links, and one leading off `base` ends the walk.
 */
export const pagedApi =
  (get, base) =>
  async (route, {paginate = false} = {}) => {
    if (!paginate) return (await get(base + route)).body;
    const all = [];
    let next = `${base}${route}${route.includes('?') ? '&' : '?'}limit=${LIMIT}`;
    for (let n = 0; next && n < PAGES_MAX; ++n) {
      const {body, link} = await get(next);
      if (!Array.isArray(body)) return body;
      all.push(...body);
      const found = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1];
      next = found?.startsWith(base) ? found : null;
    }
    return all;
  };

/**
 * The login the token saved for `host` reads as: {login}, {problem: 'missing'} with none saved, or
 * {problem: 'signed-out', message} when the instance refuses it. Throws when it does not answer.
 */
export const forgejoLogin = async (host, {http = fetch, env = process.env} = {}) => {
  const saved = forgeTokenOf(host, env);
  if (saved === null) return {problem: 'missing', message: `no token is saved for ${host}`};
  try {
    return {login: (await readerOf(saved, http).api('user')).login};
  } catch (err) {
    if (err.status === 401 || err.status === 403)
      return {problem: 'signed-out', message: err.message};
    throw err;
  }
};

const BOT_NAME = /[-_]bot$|\[bot\]$/i;

const sameRepo = (a, b) => a?.toLowerCase() === b?.toLowerCase();

// A commit's statuses read as one: GitHub's words for a finished state, so `ci.conclusion` reads alike.
const CONCLUSION = {success: 'success', failure: 'failure', error: 'failure', warning: 'success'};

const ciOf = combined => {
  if (!combined?.state || !combined.statuses?.length) return null;
  const failing = combined.statuses.find(s => s.status !== 'success') ?? combined.statuses[0];
  return {
    name: failing.context ?? 'status',
    status: combined.state,
    conclusion: CONCLUSION[combined.state] ?? null,
    updated_at: failing.updated_at ?? null,
    html_url: failing.target_url || null
  };
};

// One repository read through `api`, a reader of the instance, as the forge of `kind` names it.
const readRepo = async ({
  api,
  kind,
  path,
  host,
  project,
  tracked = false,
  baseline: stored = null,
  sinceDays = 30,
  login,
  fresh = false,
  now = Date.now()
}) => {
  const [owner, name] = path.split('/');
  const R = `repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  // A diff across repositories would report every difference, so another repository's baseline is none.
  const baseline = stored && !sameRepo(stored.repo, path) ? null : stored;
  const errors = [];
  const guard = async (where, fn, fallback) => {
    try {
      return await fn();
    } catch (err) {
      errors.push({where, status: err.status ?? null, message: err.message});
      return fallback;
    }
  };
  const collectedAt = new Date(now).toISOString();
  const since = baseline?.collected_at ?? new Date(now - sinceDays * DAY_MS).toISOString();
  // A first collection, or `/pc collect`'s `fresh` one, reads the open lists whole; any other reads
  // only what moved, and carries the rest, so a deleted or moved thread waits for a whole read.
  const readOpen = !baseline || fresh;

  const about = await api(R);
  if (about.private && !tracked)
    return {
      repo: path,
      project,
      skipped: true,
      reason: 'private',
      events: [],
      summary: {events: 0}
    };
  const meta = {
    stars: about.stars_count,
    forks: about.forks_count,
    watchers: about.watchers_count,
    open_issues: about.open_issues_count,
    has_discussions: false,
    default_branch: about.default_branch
  };

  // GitHub names each author's association; here a new thread's author is looked up, a collaborator
  // with one read any reader may make, an organization's member with one more.
  const people = new Map();
  const answers = route =>
    api(route).then(
      () => true,
      err => (err.status === 404 ? false : null)
    );
  const lookUp = async user => {
    const collaborator = await answers(`${R}/collaborators/${encodeURIComponent(user)}`);
    if (collaborator) return 'COLLABORATOR';
    const member = await answers(
      `orgs/${encodeURIComponent(owner)}/members/${encodeURIComponent(user)}`
    );
    if (member) return 'MEMBER';
    return collaborator === null || member === null ? null : 'NONE';
  };
  const associationOf = async user => {
    if (!user) return null;
    if (user === about.owner?.login) return 'OWNER';
    if (!people.has(user)) people.set(user, await lookUp(user));
    return people.get(user);
  };

  // Issues and pull requests share one list and one count of numbers. With a baseline, only what
  // moved since it is read, so thousands of open threads fit /pickup's time; the rest is carried.
  const raw = new Map();
  if (readOpen)
    for (const it of await guard(
      'issues:open',
      () => api(`${R}/issues?state=open`, {paginate: true}),
      []
    ))
      raw.set(String(it.number), it);
  for (const it of await guard(
    'issues:since',
    () => api(`${R}/issues?state=all&since=${encodeURIComponent(since)}`, {paginate: true}),
    []
  ))
    raw.set(String(it.number), it);

  const items = {};
  let scanned = 0;
  for (const [key, it] of raw) {
    const old = baseline?.items?.[key];
    const pr = it.pull_request ?? null;
    const record = {
      is_pr: pr !== null,
      title: it.title,
      excerpt: excerptOf(it.body),
      state: pr?.merged ? 'merged' : it.state,
      author: it.user?.login ?? null,
      bot: BOT_NAME.test(it.user?.login ?? ''),
      // Only a thread new since the baseline is filed, so only its author is looked up.
      association: baseline && it.created_at >= since ? await associationOf(it.user?.login) : null,
      created_at: it.created_at,
      updated_at: it.updated_at,
      comments: it.comments ?? 0,
      review_comments: 0,
      reactions: 0,
      comment_reactions: null,
      last_comment: null,
      labels: (it.labels ?? []).map(l => l.name),
      assignees: (it.assignees ?? []).map(a => a.login).filter(Boolean),
      owner_commented: null,
      html_url: it.html_url
    };
    if (pr) record.draft = Boolean(pr.draft);
    // A comment moves its item's time; an item that has not moved keeps what was read of it, and a
    // first collection, which reports no movement, reads none.
    if (record.comments === 0) record.owner_commented = false;
    else if (old && old.updated_at === it.updated_at) {
      record.last_comment = old.last_comment ?? null;
      record.owner_commented = old.owner_commented ?? null;
    } else if (baseline && scanned < LEAN_SCAN_CAP) {
      ++scanned;
      const comments = await guard(
        `comments:#${key}`,
        () => api(`${R}/issues/${key}/comments`, {paginate: true}),
        null
      );
      if (comments) {
        record.last_comment = latestComment(comments);
        record.owner_commented = comments.some(c => c.user?.login === login);
      }
    }
    items[key] = record;
  }
  if (!readOpen) keepOpen(items, baseline);
  keepClosed(items, baseline, now);

  const releases = {};
  for (const r of await guard('releases', () => api(`${R}/releases?limit=30`), []))
    releases[r.id] = {
      tag_name: r.tag_name,
      name: r.name,
      draft: Boolean(r.draft),
      prerelease: Boolean(r.prerelease),
      published_at: r.published_at ?? null,
      html_url: r.html_url
    };

  // The combined status of the default branch's head carries Forgejo Actions and any other CI alike.
  const ci = await guard(
    'ci',
    async () => ciOf(await api(`${R}/commits/${encodeURIComponent(meta.default_branch)}/status`)),
    null
  );

  const snapshot = {
    repo: path,
    forge: kind,
    host,
    html_url: about.html_url,
    gh_user: login,
    collected_at: collectedAt,
    window: {
      since,
      first_run: !baseline,
      open_read_at: readOpen
        ? collectedAt
        : (baseline.window?.open_read_at ?? baseline.collected_at)
    },
    meta,
    advisories: {},
    items,
    discussions: {},
    // Forks and watchers are counted, never named: their lists are read whole, which /pickup's time
    // can't afford.
    forks: null,
    watchers: null,
    stars: null,
    releases,
    alerts: {},
    ci
  };
  const events = diff(baseline, snapshot, path);
  return {
    repo: path,
    forge: kind,
    host,
    project,
    absent: FORGEJO_ABSENT,
    first_run: !baseline,
    ...(baseline !== stored ? {replaced_baseline: stored.repo} : {}),
    collected_at: collectedAt,
    events,
    summary: {
      events: events.length,
      by_kind: countBy(events, e => e.kind),
      open_items: Object.values(items).filter(i => i.state === 'open').length,
      advisories_without_cve: 0,
      stars: meta.stars,
      forks: meta.forks,
      comment_scan: scanned >= LEAN_SCAN_CAP ? 'capped' : 'full'
    },
    errors,
    snapshot
  };
};

// The entry for a repository the reader could not read.
const failedEntry = (kind, {path, host, project}, err) => ({
  repo: path,
  forge: kind,
  host,
  project,
  error: {status: err.status ?? null, message: err.message},
  events: [],
  summary: {events: 0}
});

/**
 * Reads one Forgejo repository with the token saved for its host and diffs it against `baseline`,
 * the stored snapshot or null; a private one is read only when `tracked`. Resolves to the entry
 * `collectRepo` resolves to for GitHub, with `forge: 'forgejo'`.
 */
export const collectForgejo = async ({http = fetch, env = process.env, ...options}) => {
  try {
    const saved = forgeTokenOf(options.host, env);
    if (saved === null) throw failure(`no token is saved for ${options.host}`, null);
    return await readRepo({...options, api: readerOf(saved, http).api, kind: 'forgejo'});
  } catch (err) {
    return failedEntry('forgejo', options, err);
  }
};

export const GITEA_HOST = 'gitea.com';

/** Runs gt with no shell, never prompting and never checking for a release of its own. */
export const runGt = (args, options = {}) =>
  runGh(['--no-input', ...args], {
    bin: 'gt',
    env: {...process.env, GITEA_CLI_NO_UPDATE_NOTIFIER: '1'},
    ...options
  });

/**
 * A reader of a Gitea instance through `gt`, `url` the instance's address as gt keeps it. `-i` puts
 * the status and headers on stderr, where the next page's link is.
 */
export const gtReaderOf = (gt, url) => {
  const base = `${url}/api/v1/`;
  const get = async target => {
    const r = await gt(['api', '--host', url, '-i', target]);
    if (r.code !== 0) throw cliError(r, target.slice(base.length), r.out, 'gt');
    const link = r.err.split(/\r?\n/).find(line => /^link:/i.test(line)) ?? '';
    return {body: r.out ? JSON.parse(r.out) : null, link};
  };
  return {api: pagedApi(get, base)};
};

/**
 * The instance gt keeps for `host`, as the URL it names it by (a scheme, a port, a path), or null
 * when the person's gt has no account there.
 */
export const gtInstanceOf = async (host, gt = runGt) => {
  const r = await gt(['auth', 'status', '--json', 'host,active']);
  let accounts;
  try {
    accounts = JSON.parse(r.out);
  } catch {
    return null;
  }
  const here = (Array.isArray(accounts) ? accounts : []).filter(a => {
    try {
      return new URL(a.host).hostname === host;
    } catch {
      return false;
    }
  });
  return (here.find(a => a.active) ?? here[0])?.host ?? null;
};

/** The login gt reads the instance at `url` as, by `cliLogin`. */
export const giteaLogin = (url, gt = runGt) =>
  cliLogin(gt, url, {
    tool: 'gt',
    flag: '--host',
    nameOf: user => user.login,
    user: () => gtReaderOf(gt, url).api('user')
  });

/**
 * Reads one Gitea repository through gt at the instance gt keeps for its host, or `https://<host>`,
 * and diffs it against `baseline`; resolves as `collectForgejo` does, with `forge: 'gitea'`.
 */
export const collectGitea = async ({gt = runGt, ...options}) => {
  try {
    const url = (await gtInstanceOf(options.host, gt)) ?? `https://${options.host}`;
    return await readRepo({...options, api: gtReaderOf(gt, url).api, kind: 'gitea'});
  } catch (err) {
    return failedEntry('gitea', options, err);
  }
};

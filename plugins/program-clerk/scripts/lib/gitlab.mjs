// Kept in GitHub's snapshot shape, so a stored run reads the same whatever the forge. Every call is
// a read that names its host: glab otherwise takes it from the folder's remote.

import {
  DAY_MS,
  cliLogin,
  countBy,
  diff,
  excerptOf,
  keepClosed,
  keepConclusion,
  keepOpen,
  LEAN_SCAN_CAP,
  latestComment,
  readerOf,
  runGh,
  withUnrun
} from './github.mjs';

export const GITLAB_HOST = 'gitlab.com';

/** What GitLab has no counterpart for, or the collector does not read: a line in the digest. */
export const GITLAB_ABSENT = ['advisories', 'discussions', 'watchers', 'vulnerabilities'];

export const runGlab = (args, options = {}) => runGh(args, {bin: 'glab', ...options});

export const glabLogin = (glab = runGlab, host = GITLAB_HOST) =>
  cliLogin(glab, host, {tool: 'glab', nameOf: user => user.username});

// Project and group access tokens act as `project_<id>_bot_<suffix>` and `group_<id>_bot_<suffix>`.
const BOT_NAME = /^(?:project|group)_\d+_bot\w*$|[-_]bot$|\[bot\]$/i;
const isBot = user => user?.bot === true || BOT_NAME.test(user?.username ?? '');

// A merge request is `locked` only while it merges.
const STATE = {opened: 'open', locked: 'open'};

// A pipeline's status in GitHub's words for a finished run, so `ci.conclusion` reads alike.
const CONCLUSION = {
  success: 'success',
  failed: 'failure',
  canceled: 'cancelled',
  canceling: 'cancelled',
  skipped: 'skipped',
  manual: 'action_required'
};

// Why GitLab fails a job that no runner took. The first, from an older instance, is also a running
// job's that stopped answering, which has its start.
const NO_RUNNER = new Set([
  'stuck_or_timeout_failure',
  'stuck_pending_with_matching_runners',
  'stuck_pending_no_matching_runners',
  'no_matching_runner'
]);

const unrunOf = failed => {
  const red = failed.filter(job => !job.allow_failure);
  return red.every(job => !job.started_at && NO_RUNNER.has(job.failure_reason))
    ? red.map(job => job.name)
    : [];
};

const JOBS_PAGE = 100;

// What the digest reads of a project's features, by the names of their access levels.
const FEATURES = {
  issues: 'the issues',
  merge_requests: 'the merge requests',
  builds: 'the pipelines',
  releases: 'the releases'
};

const listOf = names =>
  names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`;

const sameRepo = (a, b) => a?.toLowerCase() === b?.toLowerCase();

const isInternal = note => Boolean(note.internal || note.confidential);

const asComment = note => ({
  updated_at: note.updated_at,
  user: {login: note.author?.username ?? null},
  body: note.body
});

const readProject = async ({
  path,
  project,
  isOptedIn = () => false,
  baseline: stored = null,
  sinceDays = 30,
  login,
  fresh = false,
  host = GITLAB_HOST,
  glab = runGlab,
  now = Date.now()
}) => {
  const {api} = readerOf(glab, host, 'glab');
  // A diff across projects would report every difference, so another project's baseline is none.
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
  const since = baseline?.collectedAt ?? new Date(now - sinceDays * DAY_MS).toISOString();
  // A first collection, or `/pc collect`'s `fresh` one, reads the open lists whole; any other reads
  // only what moved, and carries the rest, so a deleted or moved thread waits for a whole read.
  const readOpen = !baseline || fresh;
  const after = encodeURIComponent(since);

  const about = await api(`projects/${encodeURIComponent(path)}`);
  // By the address GitLab answers with: a project that moved is no longer the one an admin listed.
  const isOpted = isOptedIn(about.path_with_namespace);
  if (about.visibility !== 'public' && !isOpted)
    return {
      repo: about.path_with_namespace,
      project,
      skipped: true,
      reason: 'private',
      events: [],
      summary: {events: 0}
    };
  // The id from here on: a proxy that decodes `%2F` breaks a path in every later route.
  const P = `projects/${about.id}`;
  // A public project can keep a feature for its members, and an issue or a note for some of them.
  const isShown = feature => isOpted || about[`${feature}_access_level`] !== 'private';
  const meta = {
    stars: about.star_count,
    forks: about.forks_count,
    watchers: null,
    openIssues: about.open_issues_count ?? null,
    hasDiscussions: false,
    defaultBranch: about.default_branch
  };

  // GitHub names each author's association; here one member read an author of a new thread.
  const members = new Map();
  const associationOf = async author => {
    if (!author?.id) return null;
    if (!members.has(author.id))
      members.set(
        author.id,
        await api(`${P}/members/all/${author.id}`).then(
          () => 'MEMBER',
          err => (err.status === 404 ? 'NONE' : null)
        )
      );
    return members.get(author.id);
  };

  // A merge request's number shares nothing with an issue's, so its key carries its sign.
  const raw = new Map();
  const confidential = new Map();
  const add = (list, mr) => {
    for (const it of list) {
      const key = mr ? `!${it.iid}` : String(it.iid);
      if (it.confidential && !isOpted) confidential.set(key, it.state);
      else raw.set(key, {it, mr});
    }
  };
  // With a baseline, only what moved since it is read, so thousands of open threads fit /pickup's
  // time; the rest is carried.
  for (const [route, mr] of [
    ['issues', false],
    ['merge_requests', true]
  ]) {
    if (!isShown(route)) continue;
    if (readOpen)
      add(
        await guard(`${route}:open`, () => api(`${P}/${route}?state=opened`, {paginate: true}), []),
        mr
      );
    add(
      await guard(
        `${route}:since`,
        () => api(`${P}/${route}?updated_after=${after}`, {paginate: true}),
        []
      ),
      mr
    );
  }

  const waiting = [...confidential.values()].filter(state => state === 'opened').length;

  // A baseline that an older release wrote, or one read while the project was opted in, may hold what
  // only some people see: its confidential issues are asked for once, and its comments dropped.
  const isSifted = isOpted || !baseline || baseline.publicOnly === true;
  let publicOnly = !isOpted;
  if (!isSifted && isShown('issues')) {
    const list = await guard(
      'issues:confidential',
      () => api(`${P}/issues?confidential=true`, {paginate: true}),
      null
    );
    if (list === null) publicOnly = false;
    else add(list, false);
  }
  const isCarried = key =>
    !confidential.has(key) && isShown(key.startsWith('!') ? 'merge_requests' : 'issues');
  const carried = {
    items: Object.fromEntries(
      Object.entries(baseline?.items ?? {})
        .filter(([key]) => isCarried(key))
        .map(([key, it]) => [key, isSifted ? it : {...it, lastComment: null}])
    )
  };

  const items = {};
  const scanOrder = [...raw.entries()].sort(
    ([, a], [, b]) => (b.it.user_notes_count ?? 0) - (a.it.user_notes_count ?? 0)
  );
  let scanned = 0;
  for (const [key, {it, mr}] of scanOrder) {
    const old = carried.items[key];
    const route = `${P}/${mr ? 'merge_requests' : 'issues'}/${it.iid}`;
    const record = {
      isPr: mr,
      title: it.title,
      excerpt: excerptOf(it.description),
      state: STATE[it.state] ?? it.state,
      author: it.author?.username ?? null,
      bot: isBot(it.author),
      // Only a thread new since the baseline is filed, so only its author is looked up.
      association: baseline && it.created_at >= since ? await associationOf(it.author) : null,
      createdAt: it.created_at,
      updatedAt: it.updated_at,
      comments: it.user_notes_count ?? 0,
      reviewComments: 0,
      reactions: (it.upvotes ?? 0) + (it.downvotes ?? 0),
      // A note's emoji are one read a note, so this run cannot tell.
      commentReactions: null,
      lastComment: null,
      labels: it.labels ?? [],
      assignees: (it.assignees ?? []).map(a => a.username).filter(Boolean),
      ownerCommented: null,
      htmlUrl: it.web_url
    };
    if (mr) record.draft = Boolean(it.draft);
    // An item that has not moved keeps what was read of it, so a run reads only what moved, and a
    // first collection, which reports no movement, reads none.
    if (record.comments === 0) record.ownerCommented = false;
    else if (old && old.updatedAt === it.updated_at) {
      record.lastComment = old.lastComment ?? null;
      record.ownerCommented = old.ownerCommented ?? null;
    } else if (baseline && scanned < LEAN_SCAN_CAP) {
      ++scanned;
      const notes = await guard(
        `notes:${key}`,
        () => api(`${route}/notes`, {paginate: true}),
        null
      );
      if (notes) {
        const own = notes.filter(n => !n.system);
        // An older comment isn't what moved, so none stands in for an internal note.
        const last = latestComment(own.map(asComment));
        record.lastComment =
          !isOpted && own.some(n => isInternal(n) && n.updated_at === last.at) ? null : last;
        record.ownerCommented = own.some(n => n.author?.username === login);
      }
    }
    items[key] = record;
  }
  if (!readOpen) keepOpen(items, carried);
  keepClosed(items, carried, now);

  // A release is named by its tag; one whose date is still ahead is GitLab's upcoming release.
  const releases = {};
  for (const r of isShown('releases')
    ? await guard('releases', () => api(`${P}/releases?per_page=30`), [])
    : [])
    releases[r.tag_name] = {
      tagName: r.tag_name,
      name: r.name,
      draft: false,
      prerelease: Boolean(r.upcoming_release),
      publishedAt: r.released_at ?? null,
      htmlUrl: r._links?.self ?? null
    };

  // A page that is full may not hold every failed job.
  const unrunJobs = pipeline =>
    guard(
      'ci:jobs',
      async () => {
        const failed = await api(
          `${P}/pipelines/${pipeline.id}/jobs?scope=failed&per_page=${JOBS_PAGE}`
        );
        return failed.length < JOBS_PAGE ? unrunOf(failed) : [];
      },
      []
    );
  // The list, never `pipelines/latest`, which an older instance lacks: it is empty with no pipeline.
  const ci = await guard(
    'ci',
    async () => {
      if (!isShown('builds')) return null;
      const [p] = await api(
        `${P}/pipelines?ref=${encodeURIComponent(meta.defaultBranch)}&per_page=1`
      );
      if (!p) return null;
      const read = {
        name: 'pipeline',
        status: p.status,
        conclusion: CONCLUSION[p.status] ?? null,
        updatedAt: p.updated_at,
        htmlUrl: p.web_url
      };
      return p.status === 'failed' ? withUnrun(read, await unrunJobs(p)) : read;
    },
    null
  );

  const snapshot = {
    repo: path,
    forge: 'gitlab',
    ...(host === GITLAB_HOST ? {} : {host}),
    htmlUrl: about.web_url,
    ghUser: login,
    collectedAt: collectedAt,
    ...(publicOnly ? {publicOnly} : {}),
    window: {
      since,
      firstRun: !baseline,
      openReadAt: readOpen ? collectedAt : (baseline.window?.openReadAt ?? baseline.collectedAt)
    },
    meta,
    advisories: {},
    items,
    discussions: {},
    // Forks are counted, never named: their list is read whole, which /pickup's time can't afford.
    forks: null,
    watchers: null,
    stars: null,
    releases,
    alerts: {},
    ci: keepConclusion(ci, baseline)
  };
  const events = diff(baseline, snapshot, path);
  const what = listOf([
    ...(waiting ? [`${waiting} confidential issue${waiting === 1 ? '' : 's'}`] : []),
    ...Object.entries(FEATURES).flatMap(([feature, name]) => (isShown(feature) ? [] : [name]))
  ]);
  return {
    repo: path,
    forge: 'gitlab',
    ...(host === GITLAB_HOST ? {} : {host}),
    project,
    absent: GITLAB_ABSENT,
    ...(what ? {withheld: {what, url: about.web_url}} : {}),
    firstRun: !baseline,
    ...(baseline !== stored ? {replacedBaseline: stored.repo} : {}),
    collectedAt: collectedAt,
    events,
    summary: {
      events: events.length,
      byKind: countBy(events, e => e.kind),
      openItems: Object.values(items).filter(i => i.state === 'open').length,
      advisoriesWithoutCve: 0,
      stars: meta.stars,
      forks: meta.forks,
      commentScan: scanned >= LEAN_SCAN_CAP ? 'capped' : 'full'
    },
    errors,
    snapshot
  };
};

// A project that isn't public is read only when `isOptedIn` takes its address, and so is what a public
// one shows to its own people alone, which `withheld` names. Resolves as `collectRepo` does.
export const collectProject = async options => {
  try {
    return await readProject(options);
  } catch (err) {
    return {
      repo: options.path,
      forge: 'gitlab',
      project: options.project,
      error: {status: err.status ?? null, message: err.message},
      events: [],
      summary: {events: 0}
    };
  }
};

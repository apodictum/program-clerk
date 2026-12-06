// One GitLab project's state through the glab CLI, kept in the snapshot shape GitHub's collector
// keeps and diffed by the same rules, so a stored run reads the same whatever the forge. Every call
// is a read, with the host named: glab otherwise takes it from the folder's remote.

import {
  COMMENT_SCAN_CAP,
  DAY_MS,
  cliLogin,
  countBy,
  diff,
  excerptOf,
  keepClosed,
  latestComment,
  readerOf,
  runGh
} from './github.mjs';

export const GITLAB_HOST = 'gitlab.com';

/** What GitLab has no counterpart for, or the collector does not read: a line in the digest. */
export const GITLAB_ABSENT = ['advisories', 'discussions', 'watchers', 'vulnerabilities'];

/** Runs glab with no shell, as `runGh` runs gh. */
export const runGlab = (args, options = {}) => runGh(args, {bin: 'glab', ...options});

/** The login glab reads `host` as, by `cliLogin`. */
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

const sameRepo = (a, b) => a?.toLowerCase() === b?.toLowerCase();

const asComment = note => ({
  updated_at: note.updated_at,
  user: {login: note.author?.username ?? null},
  body: note.body
});

const readProject = async ({
  path,
  project,
  tracked = false,
  baseline: stored = null,
  sinceDays = 30,
  login,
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
  const since = baseline?.collected_at ?? new Date(now - sinceDays * DAY_MS).toISOString();
  const after = encodeURIComponent(since);

  const about = await api(`projects/${encodeURIComponent(path)}`);
  if (about.visibility !== 'public' && !tracked)
    return {
      repo: path,
      project,
      skipped: true,
      reason: 'private',
      events: [],
      summary: {events: 0}
    };
  // The id from here on: a proxy that decodes `%2F` breaks a path in every later route.
  const P = `projects/${about.id}`;
  const meta = {
    stars: about.star_count,
    forks: about.forks_count,
    watchers: null,
    open_issues: about.open_issues_count ?? null,
    has_discussions: false,
    default_branch: about.default_branch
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
  const add = (list, mr) => {
    for (const it of list) raw.set(mr ? `!${it.iid}` : String(it.iid), {it, mr});
  };
  for (const [route, mr] of [
    ['issues', false],
    ['merge_requests', true]
  ]) {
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

  const items = {};
  const scanOrder = [...raw.entries()].sort(
    ([, a], [, b]) => (b.it.user_notes_count ?? 0) - (a.it.user_notes_count ?? 0)
  );
  let scanned = 0;
  for (const [key, {it, mr}] of scanOrder) {
    const old = baseline?.items?.[key];
    const route = `${P}/${mr ? 'merge_requests' : 'issues'}/${it.iid}`;
    const record = {
      is_pr: mr,
      title: it.title,
      excerpt: excerptOf(it.description),
      state: STATE[it.state] ?? it.state,
      author: it.author?.username ?? null,
      bot: isBot(it.author),
      // Only a thread new since the baseline is filed, so only its author is looked up.
      association: baseline && it.created_at >= since ? await associationOf(it.author) : null,
      created_at: it.created_at,
      updated_at: it.updated_at,
      comments: it.user_notes_count ?? 0,
      review_comments: 0,
      reactions: (it.upvotes ?? 0) + (it.downvotes ?? 0),
      // A note's emoji are one read a note, so this run cannot tell.
      comment_reactions: null,
      last_comment: null,
      labels: it.labels ?? [],
      assignees: (it.assignees ?? []).map(a => a.username).filter(Boolean),
      owner_commented: null,
      owner_reacted: null,
      html_url: it.web_url
    };
    if (mr) record.draft = Boolean(it.draft);
    // An item that has not moved keeps what was read of it, so a run reads only what moved.
    const moved = !old || old.updated_at !== it.updated_at;
    if (record.comments === 0) record.owner_commented = false;
    else if (!moved) {
      record.last_comment = old.last_comment ?? null;
      record.owner_commented = old.owner_commented ?? null;
    } else if (scanned < COMMENT_SCAN_CAP) {
      ++scanned;
      const notes = await guard(
        `notes:${key}`,
        () => api(`${route}/notes`, {paginate: true}),
        null
      );
      if (notes) {
        const own = notes.filter(n => !n.system);
        record.last_comment = latestComment(own.map(asComment));
        record.owner_commented = own.some(n => n.author?.username === login);
      }
    }
    if (record.reactions === 0) record.owner_reacted = false;
    else if (old && old.reactions === record.reactions) record.owner_reacted = old.owner_reacted;
    else if (record.state === 'open')
      record.owner_reacted = await guard(
        `award_emoji:${key}`,
        async () =>
          (await api(`${route}/award_emoji`, {paginate: true})).some(
            a => a.user?.username === login
          ),
        null
      );
    items[key] = record;
  }
  keepClosed(items, baseline, now);

  let forks = baseline?.forks ?? null;
  if (!forks || meta.forks !== baseline?.meta?.forks)
    forks = await guard(
      'forks',
      async () =>
        (await api(`${P}/forks?order_by=created_at&sort=desc`, {paginate: true})).map(f => ({
          login: f.owner?.username ?? f.namespace?.full_path ?? null,
          full_name: f.path_with_namespace,
          created_at: f.created_at
        })),
      forks ?? []
    );

  // A release is named by its tag; one whose date is still ahead is GitLab's upcoming release.
  const releases = {};
  for (const r of await guard('releases', () => api(`${P}/releases?per_page=30`), []))
    releases[r.tag_name] = {
      tag_name: r.tag_name,
      name: r.name,
      draft: false,
      prerelease: Boolean(r.upcoming_release),
      published_at: r.released_at ?? null,
      html_url: r._links?.self ?? null
    };

  // The list, never `pipelines/latest`, which an older instance lacks: it is empty with no pipeline.
  const ci = await guard(
    'ci',
    async () => {
      const [p] = await api(
        `${P}/pipelines?ref=${encodeURIComponent(meta.default_branch)}&per_page=1`
      );
      if (!p) return null;
      return {
        name: 'pipeline',
        status: p.status,
        conclusion: CONCLUSION[p.status] ?? null,
        updated_at: p.updated_at,
        html_url: p.web_url
      };
    },
    null
  );

  const snapshot = {
    repo: path,
    forge: 'gitlab',
    ...(host === GITLAB_HOST ? {} : {host}),
    html_url: about.web_url,
    gh_user: login,
    collected_at: collectedAt,
    window: {since, first_run: !baseline},
    meta,
    advisories: {},
    items,
    discussions: {},
    forks,
    watchers: null,
    stars: null,
    releases,
    alerts: {},
    ci
  };
  const events = diff(baseline, snapshot, path);
  return {
    repo: path,
    forge: 'gitlab',
    ...(host === GITLAB_HOST ? {} : {host}),
    project,
    absent: GITLAB_ABSENT,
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
      comment_scan: scanned >= COMMENT_SCAN_CAP ? 'capped' : 'full'
    },
    errors,
    snapshot
  };
};

/**
 * Reads one GitLab project through glab and diffs it against `baseline`, the stored snapshot or
 * null; a project that isn't public is read only when `tracked`. Resolves to the entry
 * `collectRepo` resolves to for GitHub, with `forge: 'gitlab'`.
 */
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

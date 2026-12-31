// Kept in GitHub's snapshot shape. Forgejo's calls are GETs to the address saved with the token,
// and to nowhere else; Gitea's go through `gt`, each naming the instance.

import {forgeTokenOf} from './forge-tokens.mjs';
import {
  CALLS_AT_ONCE,
  cliError,
  cliLogin,
  closeCollection,
  commentScan,
  excerptOf,
  failedEntry,
  keepClosed,
  keepOpen,
  latestComment,
  openCollection,
  parsed,
  privateEntry,
  releaseOf,
  runGh,
  walkPages
} from './github.mjs';
import {gated} from './pool.mjs';
import {USER_AGENT} from './call.mjs';

export const CODEBERG = 'codeberg.org';

// Its lists carry no reaction counts, and a reaction moves no item's time, so reading them would
// cost a call an open item.
export const FORGEJO_ABSENT = ['advisories', 'discussions', 'alerts', 'reactions'];

// Forgejo answers at most its MAX_RESPONSE_ITEMS, 50 unless an admin changed it; the next page's
// link says whether more follow.
const LIMIT = 50;
const PAGES_MAX = 50;

const failure = (message, status) => Object.assign(new Error(message), {status});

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
    const body = parsed(text);
    if (!answer.ok)
      throw failure(`${body?.message ?? route} (HTTP ${answer.status})`, answer.status);
    return {body, link: answer.headers.get('link') ?? ''};
  };
  return {api: pagedApi(get, base)};
};

// A link tells only that more follows: an instance writes it from the address it is configured with, and the
// token goes to the saved one alone, so each page is asked for there by its number.
export const pagedApi =
  (get, base) =>
  async (route, {paginate = false, ...walk} = {}) => {
    if (!paginate) return (await get(base + route)).body;
    const first = `${base}${route}${route.includes('?') ? '&' : '?'}limit=${LIMIT}`;
    const page = async n => {
      const {body, link} = await get(n === 1 ? first : `${first}&page=${n}`);
      return {body, more: /\brel="next"/.test(link)};
    };
    return walkPages(page, {size: LIMIT, max: PAGES_MAX, ...walk});
  };

// `{login}`, `{problem: 'missing'}`, or `{problem: 'signed-out', message}`. Throws when the
// instance does not answer.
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

// A commit's statuses read as one: GitHub's words for a finished state, so `ci.conclusion` reads alike.
const CONCLUSION = {success: 'success', failure: 'failure', error: 'failure', warning: 'success'};

// Both report a cancelled job as a failure, one that no runner took included, and only its text, in
// Forgejo's words or in Gitea's, says that it was cancelled.
const CANCELLED = /^(?:has been cancelled|canceled after )/i;
const isCancelled = s => s.status === 'failure' && CANCELLED.test(s.description ?? '');

const ciOf = combined => {
  if (!combined?.state || !combined.statuses?.length) return null;
  const {statuses} = combined;
  const red = statuses.filter(s => CONCLUSION[s.status] === 'failure');
  const failed = red.find(s => !isCancelled(s));
  const shown = failed ?? red[0] ?? statuses.find(s => s.status !== 'success') ?? statuses[0];
  return {
    name: shown.context ?? 'status',
    status: combined.state,
    conclusion: red.length > 0 && !failed ? 'cancelled' : (CONCLUSION[combined.state] ?? null),
    updatedAt: shown.updated_at ?? null,
    htmlUrl: shown.target_url || null
  };
};

const readRepo = async ({
  api,
  kind,
  path,
  host,
  project,
  isOptedIn = () => false,
  baseline: stored = null,
  sinceDays,
  login,
  fresh = false,
  now = Date.now()
}) => {
  const [owner, name] = path.split('/');
  const R = `repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const opened = openCollection({stored, repo: path, sinceDays, now});
  const {baseline, guard, cut, section, asked} = opened;
  // A first collection, or `/pc collect`'s `fresh` one, reads the open lists whole; any other reads
  // only what moved, and carries the rest, so a deleted or moved thread waits for a whole read.
  const readOpen = !baseline || fresh;

  const about = await api(R);
  // An owner that not everyone can see hides a repository that isn't marked private. The address is
  // the one the instance answers with: a repository that moved is no longer the one an admin listed.
  const isPublic = !about.private && about.owner.visibility === 'public';
  if (!isPublic && !isOptedIn(about.full_name)) return privateEntry(about.full_name, project);
  const meta = {
    stars: about.stars_count,
    forks: about.forks_count,
    watchers: about.watchers_count,
    openIssues: about.open_issues_count,
    hasDiscussions: false,
    defaultBranch: about.default_branch
  };

  // GitHub names each author's association; here a new thread's author is looked up, a collaborator
  // with one read any reader may make, an organization's member with one more.
  const people = new Map();
  const answers = (route, elsewhere) =>
    api(route).then(
      () => true,
      err => {
        if (err.status === 404) return false;
        return elsewhere && err.status >= 300 && err.status < 400 ? answers(elsewhere) : null;
      }
    );
  const lookUp = async user => {
    const who = encodeURIComponent(user);
    const organization = `orgs/${encodeURIComponent(owner)}`;
    const collaborator = await answers(`${R}/collaborators/${who}`);
    if (collaborator) return 'COLLABORATOR';
    // Whoever is no member of the organization is redirected to its public list.
    const member = await answers(
      `${organization}/members/${who}`,
      `${organization}/public_members/${who}`
    );
    if (member) return 'MEMBER';
    return collaborator === null || member === null ? null : 'NONE';
  };
  const associationOf = user => {
    if (!user) return null;
    if (user === about.owner?.login) return 'OWNER';
    if (!people.has(user)) people.set(user, lookUp(user));
    return people.get(user);
  };

  // Issues and pull requests share one list and one count of numbers. With a baseline, only what
  // moved since it is read, so thousands of open threads fit /pickup's time; the rest is carried.
  const listOf = (where, query, expected) =>
    api(`${R}/issues?${query}`, {paginate: true, onCut: cut(where), expected});
  const openCount = (about.open_issues_count ?? 0) + (about.open_pr_counter ?? 0);
  const readThreads = async () => {
    const lists = await Promise.all([
      readOpen ? listOf('issues:open', 'state=open', openCount) : [],
      listOf('issues:since', `state=all&since=${encodeURIComponent(asked)}`)
    ]);
    const raw = new Map(lists.flat().map(it => [String(it.number), it]));
    const items = {};
    const scan = commentScan(opened);
    const lookUps = [];
    const scanOrder = [...raw].sort(([, a], [, b]) => (b.comments ?? 0) - (a.comments ?? 0));
    for (const [key, it] of scanOrder) {
      const pr = it.pull_request ?? null;
      const record = {
        isPr: pr !== null,
        title: it.title,
        excerpt: excerptOf(it.body),
        state: pr?.merged ? 'merged' : it.state,
        author: it.user?.login ?? null,
        bot: BOT_NAME.test(it.user?.login ?? ''),
        association: null,
        createdAt: it.created_at,
        updatedAt: it.updated_at,
        comments: it.comments ?? 0,
        reviewComments: 0,
        reactions: 0,
        commentReactions: null,
        lastComment: null,
        labels: (it.labels ?? []).map(l => l.name),
        assignees: (it.assignees ?? []).map(a => a.login).filter(Boolean),
        ownerCommented: null,
        htmlUrl: it.html_url
      };
      if (pr) record.draft = Boolean(pr.draft);
      // Only a thread new since the baseline is filed, so only its author is looked up.
      if (baseline && it.created_at >= asked)
        lookUps.push(async () => (record.association = await associationOf(it.user?.login)));
      scan.plan(record, baseline?.items?.[key], `comments:#${key}`, async () => {
        const comments = await api(`${R}/issues/${key}/comments`, {paginate: true});
        return {
          lastComment: latestComment(comments),
          ownerCommented: comments.some(c => c.user?.login === login)
        };
      });
      items[key] = record;
    }
    await Promise.all([scan.run(), ...lookUps.map(lookUp => lookUp())]);
    if (!readOpen) keepOpen(items, baseline);
    keepClosed(items, baseline, now);
    return {items, isCapped: scan.isCapped()};
  };

  const readReleases = async () =>
    Object.fromEntries((await api(`${R}/releases?limit=30`)).map(r => [r.id, releaseOf(r)]));

  // The combined status of the default branch's head carries Forgejo Actions and any other CI alike.
  const readCi = async () =>
    ciOf(await api(`${R}/commits/${encodeURIComponent(meta.defaultBranch)}/status`));

  const [{items, isCapped}, releases, ci] = await Promise.all([
    readThreads(),
    section('releases', readReleases),
    guard('ci', readCi, baseline?.ci ?? null)
  ]);

  return closeCollection(opened, {
    repo: path,
    project,
    ghUser: login,
    named: {forge: kind, host},
    readOpen,
    isCapped,
    htmlUrl: about.html_url,
    meta,
    items,
    // Forks and watchers are counted, never named: their lists are read whole, which /pickup's time
    // can't afford.
    releases,
    ci,
    extra: {absent: FORGEJO_ABSENT}
  });
};

const namedOf = (kind, {path, host, project}) => ({repo: path, forge: kind, host, project});

// One that not everyone can see is read only when `isOptedIn` takes its address. Resolves as `collectRepo` does.
export const collectForgejo = async ({http = fetch, env = process.env, ...options}) => {
  try {
    const saved = forgeTokenOf(options.host, env);
    if (saved === null) throw failure(`no token is saved for ${options.host}`, null);
    return await gated(CALLS_AT_ONCE, run => {
      const {api} = readerOf(saved, (...call) => run(() => http(...call)));
      return readRepo({...options, api, kind: 'forgejo'});
    });
  } catch (err) {
    return failedEntry(namedOf('forgejo', options), err);
  }
};

export const GITEA_HOST = 'gitea.com';

export const runGt = (args, options = {}) =>
  runGh(['--no-input', ...args], {
    bin: 'gt',
    env: {...process.env, GITEA_CLI_NO_UPDATE_NOTIFIER: '1'},
    ...options
  });

// `-i` puts the status and headers on stderr, where the next page's link is.
export const gtReaderOf = (gt, url) => {
  const base = `${url}/api/v1/`;
  const get = async target => {
    const r = await gt(['api', '--host', url, '-i', target]);
    if (r.code !== 0) throw cliError(r, target.slice(base.length), r.out, 'gt');
    const link = r.err.split(/\r?\n/).find(line => /^link:/i.test(line)) ?? '';
    return {body: parsed(r.out), link};
  };
  return {api: pagedApi(get, base)};
};

// As the URL gt names it by (a scheme, a port, a path), or null with no account there.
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

export const giteaLogin = (url, gt = runGt) =>
  cliLogin(gt, url, {
    tool: 'gt',
    flag: '--host',
    nameOf: user => user.login,
    user: () => gtReaderOf(gt, url).api('user')
  });

// At the instance gt keeps for the host, or `https://<host>`. Resolves as `collectForgejo` does.
export const collectGitea = async ({gt = runGt, ...options}) => {
  try {
    const url = (await gtInstanceOf(options.host, gt)) ?? `https://${options.host}`;
    return await gated(CALLS_AT_ONCE, run => {
      const {api} = gtReaderOf(args => run(() => gt(args)), url);
      return readRepo({...options, api, kind: 'gitea'});
    });
  } catch (err) {
    return failedEntry(namedOf('gitea', options), err);
  }
};

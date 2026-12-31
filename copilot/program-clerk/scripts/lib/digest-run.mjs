// Its only writes: a person's new threads and CVEs filed on the queue, and the forge's baseline
// advanced.

import {closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync} from 'node:fs';
import {readdirSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {refusedKeyLine} from './brief.mjs';
import {addressOf, originOf, projectNameOf, topOf} from './checkout.mjs';
import {
  SESSION_ID,
  cacheDir,
  connectionOf,
  fileSafe,
  pruneOlder,
  sessionOf,
  shortHost,
  transcriptsDirOf
} from './common.mjs';
import {
  DRAWS_READ,
  HIDDEN_SHOWN,
  digestOf,
  hiddenBy,
  holdsAnything,
  intakeOf,
  lastMessageOf,
  laterThanLog,
  newestOf,
  noticesOf,
  owedOf,
  readyIn,
  threadsToFile,
  unplacedIn,
  upkeepLines
} from './digest.mjs';
import {driftReport} from './drift.mjs';
import {fitted} from './fit.mjs';
import * as github from './github.mjs';
import {runGlab} from './gitlab.mjs';
import {runGt} from './forgejo.mjs';
import {keepShown, mergeEvents, newRuns, shownRuns} from './forge-runs.mjs';
import {FORGE_KINDS, forgeOf, forgeOfRemote, placeRemote} from './forges/index.mjs';
import {remoteOf} from './forges/remote.mjs';
import {addressesAt, teamRulesFor} from './account-rules.mjs';
import {callerOf} from './harness.mjs';
import {pool} from './pool.mjs';
import {appOf, jsonOf, keyedConnection, request, strictly} from './http.mjs';
import {itemResource, rulesGiven, startRan} from './lease.mjs';
import {markReflectTold, reflectNotice} from './reflect-notice.mjs';
import {
  expectJson,
  itemFiler,
  itemsFrom,
  owedFrom,
  queueOf,
  wasArchived,
  withOpenBlockers
} from './queue.mjs';
import {
  isUndecided,
  missingProject,
  projectAt,
  projectNames,
  questionOf,
  recordProject
} from './project.mjs';
import {gather, planOf} from './retire.mjs';
import {sayUpkeep} from './upkeep.mjs';
import {memoryUpkeep} from './memory.mjs';
import {isShownWhole} from './worksheet-view.mjs';

// Well past what a day's collection takes; past it the stored baseline answers.
const COLLECT_CAP_MS = 30_000;
// Nearly every pickup comes this soon after its session's start.
const PREPARED_MAX_AGE_MS = 5 * 60_000;
// What a session that never asked for its digest leaves behind.
const PREPARED_KEPT_MS = 24 * 3_600_000;
const COLLECTOR_POLL_MS = 50;
const TAIL_BYTES = 512 * 1024;
const notAdvanced = kind => `The ${forgeOf(kind).name} baseline did not advance.`;
// Codex runs no hook of a plugin until the person trusts it, and again after each update, and says
// nothing, so a Codex session whose start left no mark ran none.
const CODEX_HOOKS_OFF =
  "Codex ran none of this plugin's hooks in this session, so it holds no lease, its edits pass no gate, and its start gave it no lines: type `/hooks` in Codex, trust program-clerk's hooks, and start a new session. Codex asks again after each update of the plugin.";

export const preparedDir = (env = process.env) => join(cacheDir(env), 'pickup');

const preparedPaths = (session, dir) => ({
  json: join(dir, `${fileSafe(session)}.json`),
  pid: join(dir, `${fileSafe(session)}.pid`)
});

/** Where a digest that was cut to fit is kept whole, for a day, as the folder's collections are. */
export const wholePath = (session, env = process.env) =>
  join(preparedDir(env), `${fileSafe(session)}.md`);

const keepWhole = (path, digest) => {
  mkdirSync(dirname(path), {recursive: true, mode: 0o700});
  writeFileSync(path, `${digest}\n`, {mode: 0o600});
};

/**
 * `{digest, cut}`: the digest `whole`, cut until `fits(text, cut)` takes it, with a line under its title
 * that says so and names the file that keeps it whole. One that no file can keep is not cut.
 */
export const cutToFit = (whole, {session, fits, env = process.env}) => {
  const path = wholePath(session, env);
  const noted = (text, cut) =>
    cut > 0
      ? text.replace(
          /\r?\n|$/,
          () => `\nCut to fit: ${cut} ${cut === 1 ? 'line' : 'lines'}. The whole digest: ${path}\n`
        )
      : text;
  const {text, cut} = fitted(whole, {fits: (part, dropped) => fits(noted(part, dropped), dropped)});
  if (cut === 0) return {digest: whole, cut};
  try {
    keepWhole(path, whole);
  } catch {
    return {digest: whole, cut: 0};
  }
  return {digest: noted(text, cut), cut};
};

/** The digest as `digest.mjs` prints it, for an agent that is shown only so much of an output. */
export const digestToPrint = (whole, env = process.env) =>
  cutToFit(whole, {
    session: sessionOf(env) || 'printed',
    fits: text => isShownWhole(text, env),
    env
  }).digest;

// The origin as a forge knows it: on the host its address has, which an SSH alias stands for, and with the
// path in its own case, as queue items name a repository.
const forgeUrlOf = top => {
  const {url, address} = originOf(top);
  const path = remoteOf(url)?.path;
  return address && path ? `https://${address.split('/')[0]}/${path}` : '';
};

// By address, from `_admin/settings.md`, which only an admin writes.
const optedInOf = async (api, project) => {
  const folder = `projects/${project}/_admin`;
  const {items} = expectJson(
    await api('/notes/query', {method: 'POST', body: {folder, limit: 50}}),
    `query ${folder}`
  );
  const listed = items.find(n => n.path === `${folder}/settings.md`)?.frontmatter
    .private_repositories;
  return Array.isArray(listed)
    ? listed.filter(address => typeof address === 'string').map(address => addressOf(address))
    : [];
};

// A CLI's sign-in is asked about to place a host, to sign in, and to find an instance: each question goes to
// it once.
const askedOnce = run => {
  const answers = new Map();
  return args => {
    if (args[0] !== 'auth') return run(args);
    const question = args.join('\t');
    if (!answers.has(question)) answers.set(question, run(args));
    return answers.get(question);
  };
};

// `{skipped}` with no remote a forge reads, `{problem}` when the forge's CLI is missing or signed
// out, else `{run}`. `found` learns the forge and its host as soon as they are known, for a
// collection the cap stops. `comparedWith` is when the baseline was collected, null for none.
export const collectCheckout = async ({
  top,
  project,
  trackers,
  api,
  gh = github.runGh,
  glab = runGlab,
  gt = runGt,
  http = fetch,
  env = process.env,
  fresh = false,
  found = {}
}) => {
  const cli = {gh: askedOnce(gh), glab: askedOnce(glab), gt: askedOnce(gt), http, env};
  const target = top ? await placeRemote(forgeUrlOf(top), trackers, cli) : null;
  if (target === null) return {skipped: true};
  const {forge, host, path: repo, server} = target;
  const where = {kind: forge.kind, ...(host === forge.host ? {} : {host})};
  Object.assign(found, where);
  // Only an admin's list opens a private repository: any key can write a project's tracker entry.
  const [login, {optedIn, unread}, stored] = await Promise.all([
    forge.signIn(host, cli),
    optedInOf(api, project).then(
      optedIn => ({optedIn, unread: null}),
      err => ({optedIn: [], unread: err.message.split(/\r?\n/)[0]})
    ),
    github.readBaseline(api, project, forge.kind).then(
      baseline => ({baseline}),
      error => ({error})
    )
  ]);
  if (login.problem !== undefined) return {problem: login.problem, ...where};
  const isOptedIn = path => optedIn.includes(addressOf(`${host}/${path}`));
  let comparedWith = null;
  let entry;
  try {
    if (stored.error) throw stored.error;
    const {baseline} = stored;
    comparedWith = baseline?.collectedAt ?? null;
    entry = await forge.collect({
      host,
      path: repo,
      server,
      project,
      isOptedIn,
      baseline,
      login: login.login,
      fresh,
      ...cli
    });
  } catch (err) {
    entry = {
      repo,
      forge: forge.kind,
      project,
      error: {message: err.message},
      events: [],
      summary: {events: 0}
    };
  }
  if (entry.skipped) {
    const reason =
      entry.reason === 'private' ? {private: entry.repo, ...(unread ? {unread} : {})} : {};
    return {skipped: true, ...where, ...reason};
  }
  // Beside the run, whose entry is stored: every member reads that one.
  const {withheld, ...read} = entry;
  return {
    ...where,
    comparedWith,
    run: github.digestOf([read], {mode: 'cwd', ghUser: login.login}),
    ...(withheld ? {withheld: {...withheld, ...(unread ? {unread} : {})}} : {})
  };
};

// Past `capMs`, `{stopped}` with what `found` knew; `/pc collect` gives an infinite cap.
const collectCapped = async ({found = {}, capMs = COLLECT_CAP_MS, ...options}) => {
  const stop = new AbortController();
  const timer = Number.isFinite(capMs) ? setTimeout(() => stop.abort(), capMs) : null;
  try {
    const gh = options.gh ?? (args => github.runGh(args, {signal: stop.signal}));
    const glab = options.glab ?? (args => runGlab(args, {signal: stop.signal}));
    const gt = options.gt ?? (args => runGt(args, {signal: stop.signal}));
    const http = options.http ?? ((url, init) => fetch(url, {...init, signal: stop.signal}));
    const collected = await collectCheckout({...options, gh, glab, gt, http, found});
    return stop.signal.aborted ? {stopped: true, ...found} : collected;
  } finally {
    clearTimeout(timer);
  }
};

// Only reads: advancing the baseline here would spend the movement of a session that never asks for
// its digest. One that ran out of time is kept as that, so the /pickup that waited for it says so, and
// doesn't wait as long again.
export const prepareCollection = async ({
  cwd,
  session,
  env = process.env,
  outageMs = 3_000,
  ...cli
}) => {
  const conn = connectionOf(env);
  if (conn === null) return;
  const api = (path, opts = {}) => request(conn, path, {...opts, outageMs, env});
  const dir = preparedDir(env);
  mkdirSync(dir, {recursive: true, mode: 0o700});
  pruneOlder(dir, PREPARED_KEPT_MS);
  const {json, pid} = preparedPaths(session, dir);
  writeFileSync(pid, String(process.pid));
  try {
    const top = topOf(cwd);
    const project = top
      ? (await projectAt(conn, top, api, env)).name
      : projectNameOf(basename(cwd));
    const {trackers} = await queueOf(api, project);
    const collected = await collectCapped({top, project, trackers, api, env, ...cli});
    writeFileSync(`${json}.partial`, JSON.stringify({project, ...collected}));
    renameSync(`${json}.partial`, json);
  } finally {
    rmSync(pid, {force: true});
  }
};

const isAlive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const collectorRunning = (path, alive) => {
  try {
    return alive(Number(readFileSync(path, 'utf8')));
  } catch {
    return false;
  }
};

// Null when there is none, or it is stale or another project's. Half of all pickups come within
// seconds of the start, so it waits for a collection still running.
export const takePrepared = async (
  session,
  project,
  {dir = preparedDir(), alive = isAlive, now = Date.now} = {}
) => {
  const {json, pid} = preparedPaths(session, dir);
  // The collector stops itself at this cap; a pid still alive past it is another process's.
  const giveUpAt = now() + COLLECT_CAP_MS;
  while (collectorRunning(pid, alive) && now() < giveUpAt) await delay(COLLECTOR_POLL_MS);
  if (!existsSync(json)) return null;
  const age = now() - statSync(json).mtimeMs;
  const text = readFileSync(json, 'utf8');
  rmSync(json, {force: true});
  if (age > PREPARED_MAX_AGE_MS) return null;
  const prepared = JSON.parse(text);
  // A collection that failed is collected again, which may now succeed.
  const failed = prepared.problem !== undefined || prepared.run?.repos?.[0]?.error !== undefined;
  return prepared.project === project && !failed ? prepared : null;
};

// A busy repository's first collection, or one after a long gap, can need more than a hook's time.
const stoppedLine = name =>
  `${name} could not be read in the ${COLLECT_CAP_MS / 1000} seconds /pickup waits. Run \`/pc collect\` once: it reads with no time limit, which can take a few minutes for a busy repository, and later /pickups read only what moved after it.`;

const isOpen = (snapshot, e) => {
  // One a sweep found that this collection left out is for the repository's own people alone.
  if (e.kind.startsWith('advisory.')) return snapshot.advisories?.[e.id] !== undefined;
  if (e.kind.startsWith('discussion.')) return snapshot.discussions?.[e.number]?.closed === false;
  return snapshot.items?.[`${e.sigil === '!' ? '!' : ''}${e.number}`]?.state === 'open';
};

// The events other collections recorded and this machine has not shown: all of them, those no one
// filed, and how far they reach. A failed read is said, and read again by the next /pickup.
const recordedByOthers = async ({api, project, kind, repo, shownOf, lastEnded}) => {
  const none = {events: [], unfiled: [], since: null, ghUser: null, reached: null};
  if (shownOf === undefined) return none;
  try {
    const shown = shownOf(kind);
    const from = shown === null ? await lastEnded : null;
    const {runs, reached} = await newRuns(api, project, kind, {shown, from});
    const eventsOf = list =>
      mergeEvents(list.flatMap(r => r.repos.filter(x => x.repo === repo).flatMap(x => x.events)));
    return {
      events: eventsOf(runs),
      // A /pickup, a run of mode `cwd`, filed its own.
      unfiled: eventsOf(runs.filter(r => r.mode !== 'cwd')),
      since: shown?.at ?? from,
      ghUser: runs.at(-1)?.ghUser ?? null,
      reached
    };
  } catch (err) {
    return {
      ...none,
      problem: `What other collections recorded since the last /pickup here could not be read: ${err.message}.`
    };
  }
};

// `recorded` threads come from another collection's run, so a person may have closed an item since.
const fileThreads = async (api, project, recorded, threads, kind) => {
  const filed = [];
  const file = itemFiler(api, project);
  for (const thread of [...recorded, ...threads]) {
    try {
      if (recorded.includes(thread) && (await wasArchived(api, project, thread.source))) continue;
      await file(thread);
    } catch (err) {
      const why = err.message.split(/\r?\n/)[0];
      return {filed, problem: `Filing ${thread.source} failed: ${why}. ${notAdvanced(kind)}`};
    }
    filed.push(thread.title);
  }
  return {filed};
};

const sentences = list => list.filter(Boolean).join(' ') || undefined;

// The threads in `events` that no item mirrors, and that `section` takes.
const unmirrored = ({trackers, items, kind}, events) => {
  const section = intakeOf(trackers, kind);
  return section === null ? [] : threadsToFile(events, items, section, kind);
};

// A project's stored view, for a forge not read now, with what other collections recorded since this
// machine last showed it. With the queue unread, those wait for the next /pickup.
const storedView = async (context, {snapshot, kind, problem}) => {
  const {api, project, items} = context;
  const view = {
    ...(kind === 'github' ? {} : {forge: kind}),
    repo: snapshot.repo,
    ...(snapshot.host ? {host: snapshot.host} : {}),
    snapshot,
    stored: true
  };
  if (items === null) return {problem, ...view, filed: []};
  const others = await recordedByOthers({...context, kind, repo: snapshot.repo});
  let fresh = others.unfiled.filter(e => isOpen(snapshot, e));
  // A sweep has an opt-in of its own, so what it stored of a private report is no leave to file it.
  const isUnpublished = e =>
    e.kind.startsWith('advisory.') && !snapshot.advisories[e.id].publishedAt;
  if (fresh.some(isUnpublished)) {
    const optedIn = await optedInOf(api, project).catch(() => []);
    if (!optedIn.includes(addressOf(`${snapshot.host ?? forgeOf(kind).host}/${snapshot.repo}`)))
      fresh = fresh.filter(e => !isUnpublished(e));
  }
  const filing = await fileThreads(api, project, unmirrored({...context, kind}, fresh), [], kind);
  const entry = {repo: snapshot.repo, events: others.events};
  return {
    ...(filing.problem === undefined && others.reached !== null ? {shown: others.reached} : {}),
    ...view,
    brief:
      others.events.length > 0
        ? github
            .renderBrief({mode: 'cwd', ghUser: others.ghUser, since: others.since, repos: [entry]})
            .trim()
        : '',
    filed: filing.filed,
    problem: sentences([problem, filing.problem, others.problem])
  };
};

const storedForge = async (context, problem, kind = 'github') => {
  try {
    const snapshot = await github.readBaseline(context.api, context.project, kind);
    return snapshot === null ? {problem} : await storedView(context, {snapshot, kind, problem});
  } catch {
    return {problem};
  }
};

// With no checkout there is no remote to place, so the forge is the one whose view is stored, the
// newest of several.
const storedElsewhere = async context => {
  const {api, project, identitiesOf} = context;
  try {
    const views = await Promise.all(
      FORGE_KINDS.map(async kind => ({
        kind,
        snapshot: await github.readBaseline(api, project, kind)
      }))
    );
    const [newest] = views
      .filter(({snapshot}) => snapshot !== null)
      .sort((a, b) => (b.snapshot.collectedAt ?? '').localeCompare(a.snapshot.collectedAt ?? ''));
    if (newest !== undefined) return await storedView(context, newest);
    const placed = (await identitiesOf())
      .map(address => forgeOfRemote(`https://${address}`))
      .find(Boolean);
    if (placed === undefined) return null;
    return {
      problem: `${placed.forge.name} ${placed.path} has no stored threads: /pickup in a checkout of it reads them and stores them.`
    };
  } catch (err) {
    return {problem: `The stored threads of ${project} could not be read: ${err.message}.`};
  }
};

// A private repository is read only when an admin lists it in the project's _admin settings.
const optInOf = (repo, project, host) =>
  `an admin lists ${addressOf(`${host}/${repo}`)} under private_repositories: in projects/${project}/_admin/settings.md, in the app or by accepting an agent's proposal; the README shows the note.`;

export const privateLine = (repo, project, kind = 'github', host = forgeOf(kind).host) =>
  `${forgeOf(kind).name} ${repo} is private, and no admin has opted it in, so /pickup reads nothing from it. To have it read, ${optInOf(repo, project, host)}`;

const withheldLine = ({what, url, unread}, repo, project, kind, host) => {
  const said = `${forgeOf(kind).name} ${repo} shows ${what} to its own people alone, so /pickup keeps nothing of it: see ${url}.`;
  return unread
    ? `${said} Whether an admin opted it in could not be read just now (${unread}).`
    : `${said} To share that with the whole account, ${optInOf(repo, project, host)}`;
};

const unreadLine = (repo, project, kind, why) =>
  `${forgeOf(kind).name} ${repo} is private, and projects/${project}/_admin/settings.md, where an admin opts it in, could not be read just now (${why}), so /pickup reads nothing from it this time.`;

// The parts of a collection that a person would miss, by the names its errors give them.
const PARTS = {
  advisories: 'the security advisories',
  discussions: 'the discussions',
  releases: 'the releases',
  'issues:open': 'the open threads',
  'issues:since': 'the threads that moved',
  'merge_requests:open': 'the open merge requests',
  'merge_requests:since': 'the merge requests that moved'
};

const partsLine = (errors, name) => {
  const parts = errors
    .filter(({where}) => where in PARTS)
    .map(({where, message}) => `${PARTS[where]} (${message.split(/\r?\n/)[0]})`);
  return parts.length > 0
    ? `Not read whole from ${name}: ${parts.join(', ')}. What was stored before stands in for the rest.`
    : undefined;
};

// Whether the baseline that a prepared collection was compared with is still the one stored: another
// /pickup that moved it has shown the same events.
const stillStands = async ({api, project}, {run, kind, comparedWith}) => {
  if (run === undefined) return true;
  try {
    const stored = await github.readBaseline(api, project, kind);
    return (stored?.collectedAt ?? null) === comparedWith;
  } catch {
    return false;
  }
};

// Whatever fails here becomes a line beside the stored view, never a lost digest.
export const githubOf = async ({
  top,
  project,
  trackers,
  items,
  api,
  prepared,
  gh,
  glab,
  gt,
  http,
  env,
  capMs,
  fresh,
  shownOf,
  lastEnded = null,
  identitiesOf
}) => {
  const context = {api, project, trackers, items, shownOf, lastEnded, identitiesOf};
  if (top === '') return storedElsewhere(context);
  const found = {};
  let collected;
  try {
    collected =
      prepared && (await stillStands(context, prepared))
        ? prepared
        : await collectCapped({
            top,
            project,
            trackers,
            api,
            gh,
            glab,
            gt,
            http,
            env,
            capMs,
            fresh,
            found
          });
  } catch (err) {
    const {name} = forgeOf(found.kind);
    return storedForge(context, `${name} could not be read just now: ${err.message}`, found.kind);
  }
  const kind = collected.kind ?? found.kind ?? 'github';
  const {name} = forgeOf(kind);
  if (collected.skipped) {
    if (!collected.private) return null;
    return collected.unread
      ? storedForge(context, unreadLine(collected.private, project, kind, collected.unread), kind)
      : {problem: privateLine(collected.private, project, kind, collected.host)};
  }
  if (collected.stopped) return storedForge(context, stoppedLine(name), kind);
  if (collected.problem !== undefined) {
    return storedForge(context, forgeOf(kind).loginLine(collected.problem, collected.host), kind);
  }
  const {run} = collected;
  const [entry] = run.repos;
  if (entry.error) {
    return storedForge(context, `${name} answered: ${entry.error.message ?? entry.error}`, kind);
  }
  const others = await recordedByOthers({...context, kind, repo: entry.repo});
  const events = mergeEvents([...others.events, ...entry.events]);
  const toFile = list => unmirrored({...context, kind}, list);
  // With the queue unread, a filing could overwrite an item's prose, so nothing is filed.
  const {filed, problem} =
    items === null
      ? {
          filed: [],
          problem: `New threads were not filed, since the queue is unread. ${notAdvanced(kind)}`
        }
      : await fileThreads(
          api,
          project,
          toFile(others.unfiled.filter(e => isOpen(entry.snapshot, e))),
          toFile(entry.events),
          kind
        );
  let failure = problem;
  let unstored;
  if (failure === undefined) {
    try {
      await github.commitBaseline(api, entry);
    } catch {
      failure = notAdvanced(kind);
    }
  }
  if (failure === undefined) {
    try {
      await github.appendRuns(api, run);
    } catch {
      unstored = `What moved on ${name} could not be stored, so another machine's /pickup may not show it.`;
    }
  }
  const since = others.events.length > 0 ? others.since : null;
  return {
    ...(failure === undefined && others.reached !== null
      ? {shown: {...others.reached, own: run.collectedAt}}
      : {}),
    ...(kind === 'github' ? {} : {forge: kind}),
    repo: entry.repo,
    ...(entry.host ? {host: entry.host} : {}),
    ...(entry.absent ? {absent: entry.absent} : {}),
    snapshot: entry.snapshot,
    ciError: entry.errors.find(e => e.where === 'ci')?.message,
    firstRun: entry.firstRun,
    brief:
      events.length > 0
        ? github
            .renderBrief({...run, ...(since ? {since} : {}), repos: [{...entry, events}]})
            .trim()
        : '',
    filed,
    problem: sentences([
      failure,
      unstored,
      partsLine(entry.errors, name),
      others.problem,
      collected.withheld &&
        withheldLine(
          collected.withheld,
          entry.repo,
          project,
          kind,
          collected.host ?? forgeOf(kind).host
        )
    ])
  };
};

const tailOf = path => {
  const size = statSync(path).size;
  const length = Math.min(size, TAIL_BYTES);
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
};

/** The final message of the newest session with no log, when this machine can read it. */
const lastMessageOfUnlogged = (p, cwd, env) => {
  const later = laterThanLog(p);
  if (later.length === 0) return null;
  const [host, prefix] = newestOf(later).holder.split('/');
  if (host !== shortHost()) return null;
  const folder = transcriptsDirOf(cwd, env);
  try {
    const name = readdirSync(folder).find(f => f.startsWith(prefix) && f.endsWith('.jsonl'));
    return name === undefined ? null : lastMessageOf(tailOf(join(folder, name)));
  } catch {
    return null;
  }
};

// A server without the draw, or one on SQLite, has none to read.
// A server older than the route, or whose store does not build it.
const isUnserved = answer => answer?.status === 404 || answer?.status === 501;

const drawsOf = answer => (isUnserved(answer) ? null : expectJson(answer, 'the draws').draws);

const proposalsOf = async (answer, conn, env) => {
  if (isUnserved(answer)) return null;
  const {count} = expectJson(answer, 'the proposed rules');
  return {count, app: count > 0 ? await appOf(conn, {env}) : null};
};

// The account's notes past their size bound, which the integrity checks leave out of `ok`.
const pastBoundOf = async api => {
  const answer = await api('/system/lint/sizeBound');
  if (!isUnserved(answer)) return expectJson(answer, 'the notes past their size bound').samples;
  const report = await api('/system/lint');
  return isUnserved(report) ? [] : expectJson(report, 'the lint').checks.sizeBound.samples;
};

// `inbox` is null where the server counts none, and the digest then counts the queue's notes.
const waitingOf = async (api, project, conn, env) => {
  const answer = await api('/system/waiting');
  if (isUnserved(answer)) {
    return {
      proposals: await proposalsOf(await api('/proposals?status=open'), conn, env),
      inbox: null
    };
  }
  const {proposalsOpen: count, inboxItems} = expectJson(answer, 'what waits for a person');
  return {
    proposals: {count, app: count > 0 ? await appOf(conn, {env}) : null},
    inbox:
      inboxItems === null ? null : (inboxItems.find(row => row.project === project)?.count ?? 0)
  };
};

const driftOf = async (api, top, project, named) => {
  if (!top) {
    return {problem: named ? `no checkout of ${project} is here` : 'not inside a git checkout'};
  }
  try {
    const answer = await api(`/notes/projects/${project}/state.md`);
    if (answer === null) return {problem: 'the baseline could not be read: no answer'};
    if (answer.status !== 200 && answer.status !== 404) {
      return {problem: `the baseline could not be read: ${answer.status}`};
    }
    return await driftReport({
      top,
      project,
      baselineText: answer.status === 404 ? null : answer.text
    });
  } catch (err) {
    return {problem: err.message};
  }
};

// A session seldom runs longer, so the month before is read only for a log written early in its month.
const SESSION_MAX_MS = 7 * 864e5;

// What the newest log hides, the newest few with their texts. `read` answers '' for no such file.
const hiddenLogs = async (read, project, {at, dataPath}) => {
  const before = new Date(Date.parse(at) - SESSION_MAX_MS).toISOString();
  const months = new Set([before, at].map(time => time.slice(0, 7)));
  const texts = await Promise.all(
    [...months].map(month => read(`/data/projects/${project}/data/sessions/${month}.jsonl`))
  );
  const rows = texts.flatMap(text => text.split(/\r?\n/).flatMap(line => jsonOf(line) ?? []));
  const logs = hiddenBy(rows, dataPath);
  return {
    logs: await Promise.all(
      logs
        .slice(0, HIDDEN_SHOWN)
        .map(async ({title, body: path}) => ({title, path, text: await read(`/data/${path}`)}))
    ),
    more: Math.max(0, logs.length - HIDDEN_SHOWN)
  };
};

// `session`, when given, takes that session's collection made at its start.
export const digestRun = async ({
  cwd = process.cwd(),
  project: named,
  session,
  env = process.env,
  outageMs,
  gh,
  glab,
  gt,
  http,
  wait = false
} = {}) => {
  const conn = keyedConnection(env);
  // Several parts read one path, so each is asked for once a run, until a write to it.
  const asked = new Map();
  const api = (path, opts = {}) => {
    const send = () => request(conn, path, {...opts, outageMs, env});
    if ((opts.method ?? 'GET') !== 'GET') {
      asked.delete(path);
      return send();
    }
    if (!asked.has(path)) asked.set(path, send());
    return asked.get(path);
  };
  const sure = strictly(api);
  // '' for a note or a file that is not there.
  const raw = async path => {
    const {status, text} = await sure(path);
    return status === 404 ? '' : text;
  };
  const jsonAt = async path => {
    const text = await raw(path);
    return text ? JSON.parse(text) : null;
  };
  const here = topOf(cwd);
  const own = here
    ? await projectAt(conn, here, api, env).catch(error => {
        if (named === undefined) throw error;
        return null;
      })
    : null;
  const found = named === undefined || own?.name === named ? own : null;
  // Another project's name leaves this checkout out: its forge and its drift are not that project's.
  const top = found === null ? '' : here;
  // A collection is written to the project, so its address is recorded first.
  const recorded = found === null ? null : await recordProject(conn, found, api, env);
  const collects = found === null || recorded !== null;
  const project = named ?? (recorded ?? found)?.name ?? projectNameOf(basename(cwd));
  const undecided = found && isUndecided(found) ? questionOf(found) : null;
  const problems = new Set();
  if (!collects && undecided === null)
    problems.add(`${found.identity} could not be recorded, so its forge was not read.`);
  const orElse = (promise, fallback, what) =>
    promise.catch(err => {
      problems.add(`${what} could not be read: ${err.message}`);
      return fallback;
    });
  const statePromise = api(`/system/resume-project?project=${encodeURIComponent(project)}`, {
    method: 'POST'
  }).then(async answer => {
    if (answer?.status === 401)
      throw new Error(refusedKeyLine(await appOf(conn, {env}), conn.source));
    return expectJson(answer, `the resume state of ${project}`);
  });
  // A name typed, or a folder's with no git, is a project the account has, so a mistyped one stops
  // here, before anything is read or written under it.
  if (found === null) {
    const {project: held} = await statePromise;
    const missing = holdsAnything(held)
      ? null
      : missingProject(project, await projectNames(api), named !== undefined);
    if (missing !== null) throw new Error(missing);
  }
  const queuePromise = orElse(queueOf(api, project), null, 'The queue');
  // Who holds each of the queue's items now, by the lease named after it.
  const takenPromise = orElse(
    jsonAt(`/leases?prefix=${encodeURIComponent(`item:${project}/`)}`).then(
      leases => new Map((leases?.items ?? []).map(l => [l.resource, l.holder]))
    ),
    new Map(),
    'Who holds the queue items'
  );
  // The start gave the checkout's project its rules where its lines reached the model; a project
  // named here, or a session with no mark, gets them in the digest.
  const who = session ?? sessionOf(env);
  if (who && who === env.CODEX_SESSION_ID && SESSION_ID.test(who) && !startRan(who, env))
    problems.add(CODEX_HOOKS_OFF);
  const given = whose => SESSION_ID.test(who) && rulesGiven(who, env, whose);
  const rulesOf = (had, path, label) =>
    had
      ? Promise.resolve('')
      : orElse(
          jsonAt(path).then(digest => digest?.text ?? ''),
          '',
          label
        );
  // A project picked up by name, or in a folder with no git, goes by the addresses recorded for it.
  const identitiesOf = async () => {
    if (found !== null) return addressesAt(top);
    const {items} = expectJson(await api('/projects/addresses'), "the projects' addresses");
    return items.filter(({name}) => name === project).map(({identity}) => identity);
  };
  const rulesPromise = Promise.all([
    given('team')
      ? ''
      : orElse(
          teamRulesFor(sure, identitiesOf).then(({text}) => text),
          '',
          "The team's rules"
        ),
    rulesOf(given('me'), '/rules/me', "The person's rules"),
    rulesOf(
      named === undefined && given('project'),
      `/projects/${project}/rules`,
      "The project's rules"
    )
  ]).then(([team, person, own]) => ({team, person, own}));
  const preparedPromise =
    session === undefined || named !== undefined
      ? Promise.resolve(null)
      : takePrepared(session, project, {dir: preparedDir(env)}).catch(() => null);
  const shownOf = kind => shownRuns(conn, project, kind, env);
  const lastEnded = statePromise.then(
    state => state.project.changes?.since?.ended ?? null,
    () => null
  );
  const githubPromise = Promise.all([queuePromise, preparedPromise]).then(([queue, prepared]) =>
    collects
      ? githubOf({
          top,
          project,
          trackers: queue?.trackers ?? {trackers: []},
          items: queue && itemsFrom(queue.notes),
          api,
          prepared,
          gh,
          glab,
          gt,
          http,
          env,
          capMs: wait ? Infinity : undefined,
          fresh: wait,
          shownOf,
          lastEnded,
          identitiesOf
        })
      : null
  );
  // The data model's retirement plan, read-only: its JSON reads throw past 299.
  const json = async (method, path) => {
    const answer = await api(path, {method});
    if (answer === null || answer.status >= 300) {
      throw new Error(`${answer?.status ?? 'no answer'} on ${method} ${path}`);
    }
    return jsonOf(answer.text);
  };
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n, i) => String(n).padStart(i === 0 ? 4 : 2, '0'))
    .join('-');
  const planPromise = orElse(
    gather({api: json, text: raw, project, today, links: false, cites: false}).then(planOf),
    null,
    'The retirement plan'
  );
  // The log that the state names, and the ones that ran beside it, once the state is here.
  const ofLastLog = read =>
    statePromise.then(
      ({project: p}) => (p.logs[0]?.dataPath ? read(p.logs[0]) : undefined),
      () => undefined
    );
  const readPlans = async () => {
    const folder = await orElse(jsonAt(`/notes/projects/${project}/plans/`), null, 'The plans');
    const plans = (folder?.files ?? [])
      .filter(f => f !== 'archive/' && !f.startsWith('.'))
      .map(f => `projects/${project}/plans/${f.replace(/\/$/, '')}`);
    // One kept as a folder of pieces is read whole, by the name its note would have.
    const planTexts = await pool(
      plans.map(path => () => orElse(raw(`/notes/${path.replace(/\.md$/, '')}.md`), '', 'The plan'))
    );
    return {plans, planTexts};
  };
  const readItems = async () => {
    const queue = await queuePromise;
    if (queue === null) return null;
    const listed = itemsFrom(queue.notes);
    const [open, taken] = await Promise.all([
      orElse(withOpenBlockers(api, listed), listed, "Which items the Backlog's wait for"),
      takenPromise
    ]);
    return open.map(i => ({...i, takenBy: taken.get(itemResource(project, i.path))}));
  };
  const [
    state,
    queue,
    items,
    {plans, planTexts},
    logBody = null,
    hidden,
    rules,
    drift,
    githubPart,
    draws,
    notices,
    pastBound,
    waiting,
    plan
  ] = await Promise.all([
    statePromise,
    queuePromise,
    readItems(),
    readPlans(),
    ofLastLog(({dataPath}) => orElse(raw(`/data/${dataPath}`), null, 'The last log')),
    ofLastLog(log =>
      orElse(hiddenLogs(raw, project, log), undefined, 'The logs beside the last one')
    ),
    rulesPromise,
    driftOf(api, top, project, named !== undefined),
    githubPromise,
    orElse(api(`/draws?limit=${DRAWS_READ}`).then(drawsOf), null, 'The draws'),
    // A server with no notices answers none.
    orElse(
      jsonAt('/system/notices').then(answer => answer?.notices ?? null),
      null,
      'The notices'
    ),
    orElse(pastBoundOf(api), [], 'The size bounds'),
    orElse(waitingOf(api, project, conn, env), null, 'The proposed rules'),
    planPromise
  ]);
  const p = state.project;
  const trackers = queue?.trackers ?? {trackers: [], problems: []};
  const bundle = {...state, project: {...p, trackers}};
  const owedItems = owedFrom(queue?.notes ?? [], p.changes?.since.ended ?? null);
  // Of this checkout's own sessions, so not for a project named here.
  const tool =
    named !== undefined || !top
      ? null
      : await orElse(
          reflectNotice({
            harness: callerOf(undefined, env),
            tops: [top, cwd],
            project,
            hasRules: async () =>
              Boolean(rules.own || (await jsonAt(`/projects/${project}/rules`))?.text),
            env
          }),
          null,
          'The sessions here'
        );
  const upkeep = sayUpkeep(
    conn,
    project,
    plan && [...upkeepLines(plan), ...memoryUpkeep(top, env)],
    env
  );
  const digest = digestOf({
    project,
    bundle,
    items,
    owed: owedOf(bundle, owedItems, draws),
    plans,
    isOrdered: planTexts.some(Boolean),
    ready: items === null ? [] : readyIn(items, planTexts),
    unplaced: items === null ? [] : unplacedIn(items, planTexts),
    logBody,
    hidden,
    lastMessage: holdsAnything(p) ? lastMessageOfUnlogged(p, cwd, env) : null,
    drift,
    github: githubPart,
    problems: [...problems],
    deletions: noticesOf(notices, 'deletion'),
    terms: noticesOf(notices, 'terms'),
    pastBound,
    proposals: waiting?.proposals ?? null,
    inbox: waiting?.inbox ?? null,
    undecided,
    upkeep: upkeep.lines,
    tool,
    rules
  });
  if (tool?.kind === 'new' && digest.includes(tool.text)) markReflectTold(env);
  try {
    upkeep.keep();
  } catch {
    // the next /pickup says them again
  }
  if (githubPart?.shown) {
    const shown = {...githubPart.shown, at: now.toISOString()};
    try {
      keepShown(conn, project, githubPart.forge ?? 'github', shown, env);
    } catch {
      // the next /pickup shows them again
    }
  }
  return {digest, project};
};

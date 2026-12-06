// What `/pickup` runs: the project's resume state, its queue, its plans, its last log, the
// checkout's drift, and its repository on its forge (GitHub or GitLab) read at once, then the digest
// written. It acts on nothing but filing a person's new threads and CVEs on the queue and advancing
// the forge's baseline. The session-start hook collects ahead, and the prompt hook takes that.

import {execFile} from 'node:child_process';
import {closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync} from 'node:fs';
import {readdirSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {basename, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {refusedKeyLine} from './brief.mjs';
import {projectNameOf, topOf} from './checkout.mjs';
import {
  NO_KEY,
  cacheDir,
  connectionOf,
  fileSafe,
  pruneOlder,
  shortHost,
  transcriptsDirOf
} from './common.mjs';
import {
  DRAWS_READ,
  digestOf,
  holdsAnything,
  intakeOf,
  lastMessageOf,
  laterThanLog,
  newestOf
} from './digest.mjs';
import {deletionsOf, owedOf, threadsToFile, upkeepLines} from './digest.mjs';
import {driftReport} from './drift.mjs';
import * as github from './github.mjs';
import {runGlab} from './gitlab.mjs';
import {runGt} from './forgejo.mjs';
import {SETTINGS_FOLDER, SETTINGS_PATH} from './lease.mjs';
import {forgeOf, placeRemote} from './forges/index.mjs';
import {appOf, jsonOf, request} from './http.mjs';
import {expectJson, fileItem, forgeRefs, itemsFrom, owedFrom, queueOf} from './queue.mjs';
import {isUndecided, projectAt, questionOf, recordProject} from './project.mjs';
import {gather, planOf} from './retire.mjs';
import {styledOf} from './style.mjs';

// Five times the 5 s a collection takes; past it the stored baseline answers.
const COLLECT_CAP_MS = 30_000;
// Nearly every pickup comes within five minutes of its session's start.
const PREPARED_MAX_AGE_MS = 5 * 60_000;
// What a session that never asked for its digest leaves behind.
const PREPARED_KEPT_MS = 24 * 3_600_000;
const COLLECTOR_POLL_MS = 50;
const TAIL_BYTES = 512 * 1024;
const notAdvanced = kind => `The ${forgeOf(kind).name} baseline did not advance.`;

export const preparedDir = (env = process.env) => join(cacheDir(env), 'pickup');

const preparedPaths = (session, dir) => ({
  json: join(dir, `${fileSafe(session)}.json`),
  pid: join(dir, `${fileSafe(session)}.pid`)
});

// An exit status is git's "none"; a stall, a signal, or no git is no answer, and never reads as none.
const gitConfig = (top, key) =>
  new Promise((resolve, reject) => {
    const args = ['-C', top, 'config', '--get', key];
    execFile('git', args, {encoding: 'utf8', timeout: 5_000, windowsHide: true}, (err, stdout) => {
      if (!err) resolve(stdout.trim());
      else if (Number.isInteger(err.code) && !err.killed) resolve('');
      else reject(new Error(`git did not answer: git ${args.join(' ')}`, {cause: err}));
    });
  });

const sameRepo = (a, b) => a.toLowerCase() === b.toLowerCase();

/**
 * The checkout's repository collected from its forge, as one entry of a run: `{skipped}` with no
 * remote a forge reads, `{problem}` when the forge's CLI is missing or signed out, else `{run}`, the
 * run to show and commit. Each but the first names the forge's `kind`, and a `host` other than its
 * own; `found` learns them as soon as they are known, for a collection the cap stops.
 */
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
  const cli = {gh, glab, gt, http, env};
  const remote = top ? await gitConfig(top, 'remote.origin.url') : '';
  const target = remote ? await placeRemote(remote, trackers, cli) : null;
  if (target === null) return {skipped: true};
  const {forge, host, path: repo, server} = target;
  const where = {kind: forge.kind, ...(host === forge.host ? {} : {host})};
  Object.assign(found, where);
  const login = await forge.signIn(host, cli);
  if (login.problem !== undefined) return {problem: login.problem, ...where};
  const tracked = forgeRefs(trackers, forge.kind).some(ref => sameRepo(ref, repo));
  let entry;
  let setting = null;
  try {
    const baseline = await github.readBaseline(api, project, forge.kind);
    const collect = asTracked =>
      forge.collect({
        host,
        path: repo,
        server,
        project,
        tracked: asTracked,
        baseline,
        login: login.login,
        fresh,
        ...cli
      });
    entry = await collect(tracked);
    // The account's setting is read only for a private repository the trackers don't name.
    if (entry.skipped && entry.reason === 'private' && !tracked) {
      setting = await privateSettingOf(api);
      if (setting.value === 'read') entry = await collect(true);
    }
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
  if (entry.skipped)
    return {
      skipped: true,
      ...where,
      ...(entry.reason === 'private' ? {private: repo} : {}),
      ...(setting?.invalid === undefined ? {} : {invalidSetting: setting.invalid})
    };
  return {...where, run: github.digestOf([entry], {mode: 'cwd', ghUser: login.login})};
};

/**
 * `collectCheckout` with its calls stopped at `capMs`: `{stopped}`, with what `found` knew. An
 * infinite cap, `/pc collect`'s, never stops it.
 */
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

/**
 * Collects ahead of a pickup. It only reads the forge, since advancing the baseline here would spend
 * the movement of a session that never asks for its digest.
 */
export const prepareCollection = async ({cwd, session, env = process.env, outageMs = 3_000}) => {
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
    const collected = await collectCapped({top, project, trackers, api, env});
    if (collected.stopped) return;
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

/**
 * The session's collection, taken: null when there is none, or it is stale or another project's.
 * Half of all pickups come within seconds of the start, with the collection still running, so it
 * waits for that one to end.
 */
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

const storedForge = async (api, project, problem, kind = 'github') => {
  try {
    const snapshot = await github.readBaseline(api, project, kind);
    if (snapshot === null) return {problem};
    return {
      problem,
      ...(kind === 'github' ? {} : {forge: kind}),
      repo: snapshot.repo,
      ...(snapshot.host ? {host: snapshot.host} : {}),
      snapshot,
      stored: true,
      filed: []
    };
  } catch {
    return {problem};
  }
};

// A busy repository's first collection, or one after a long gap, can need more than a hook's time.
const stoppedLine = name =>
  `${name} could not be read in the ${COLLECT_CAP_MS / 1000} seconds /pickup waits. Run \`/pc collect\` once: it reads with no time limit, which can take a few minutes for a busy repository, and later /pickups read only what moved after it.`;

const fileThreads = async (api, project, threads, kind) => {
  const filed = [];
  for (const thread of threads) {
    try {
      await fileItem(api, project, thread);
    } catch (err) {
      const why = err.message.split(/\r?\n/)[0];
      return {filed, problem: `Filing ${thread.source} failed: ${why}. ${notAdvanced(kind)}`};
    }
    filed.push(thread.title);
  }
  return {filed};
};

// The values `private_repositories` takes in the account's settings note.
const PRIVATE_SETTINGS = ['read', 'named'];

/**
 * The account's choice for a checkout's private repository, `private_repositories` in
 * `program-clerk/settings.md`: `read` reads it with no tracker entry, an account's choice to share
 * its threads' titles with everyone in it; `named`, the default, waits for one. A setting that can't
 * be read, or a value neither, keeps the default, the side that shares nothing by mistake.
 */
export const privateSettingOf = async api => {
  try {
    const answer = await api('/notes/query', {
      method: 'POST',
      body: {folder: SETTINGS_FOLDER, limit: 100}
    });
    const items = expectJson(answer, 'the account settings').items;
    const value = (Array.isArray(items) ? items : []).find(item => item?.path === SETTINGS_PATH)
      ?.frontmatter?.private_repositories;
    if (value === undefined) return {value: 'named'};
    return PRIVATE_SETTINGS.includes(value) ? {value} : {value: 'named', invalid: String(value)};
  } catch {
    return {value: 'named'};
  }
};

// A private repository is read only when the project's trackers name it, or the account reads
// every one of its checkouts', so a team opts in.
export const privateLine = (repo, project, kind = 'github', invalid) =>
  `${forgeOf(kind).name} ${repo} is private, and the project's trackers don't name it, so /pickup reads nothing from it. ${invalid === undefined ? '' : `private_repositories: "${invalid}" in ${SETTINGS_PATH} is neither read nor named, so it reads as named. `}To read it, add {kind: ${forgeOf(kind).kind}, ref: ${repo}} to the trackers: list in projects/${project}/queue/_about.md, or set private_repositories: read in ${SETTINGS_PATH} to read every checkout's private repository; the README shows both.`;

/**
 * The forge's part, named `github` as it was first: whatever fails in it becomes a line beside the
 * stored view, never a lost digest.
 */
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
  fresh
}) => {
  const found = {};
  let collected;
  try {
    collected =
      prepared ??
      (await collectCapped({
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
      }));
  } catch (err) {
    const {name} = forgeOf(found.kind);
    return storedForge(
      api,
      project,
      `${name} could not be read just now: ${err.message}`,
      found.kind
    );
  }
  const kind = collected.kind ?? found.kind ?? 'github';
  const {name} = forgeOf(kind);
  if (collected.skipped) {
    return collected.private
      ? {problem: privateLine(collected.private, project, kind, collected.invalidSetting)}
      : null;
  }
  if (collected.stopped) return storedForge(api, project, stoppedLine(name), kind);
  if (collected.problem !== undefined) {
    return storedForge(
      api,
      project,
      forgeOf(kind).loginLine(collected.problem, collected.host),
      kind
    );
  }
  const {run} = collected;
  const [entry] = run.repos;
  if (entry.error) {
    return storedForge(
      api,
      project,
      `${name} answered: ${entry.error.message ?? entry.error}`,
      kind
    );
  }
  const section = intakeOf(trackers, kind);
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
          section === null ? [] : threadsToFile(entry.events, items, section, kind),
          kind
        );
  let failure = problem;
  if (failure === undefined) {
    try {
      await github.commitBaseline(api, entry);
      await github.appendRuns(api, run);
    } catch {
      failure = notAdvanced(kind);
    }
  }
  return {
    ...(kind === 'github' ? {} : {forge: kind}),
    repo: entry.repo,
    ...(entry.host ? {host: entry.host} : {}),
    ...(entry.absent ? {absent: entry.absent} : {}),
    snapshot: entry.snapshot,
    ciError: entry.errors.find(e => e.where === 'ci')?.message,
    firstRun: entry.first_run,
    brief: entry.events.length > 0 ? github.renderBrief(run).trim() : '',
    filed,
    problem: failure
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

const driftOf = async (api, top, project) => {
  if (!top) return {problem: 'not inside a git checkout'};
  try {
    const answer = await api(`/vault/projects/${project}/state.md`);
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

/**
 * The digest for the checkout at `cwd`, or for `project`: `{digest, styled}`. `session`, when
 * given, takes that session's collection made at its start.
 */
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
  const conn = connectionOf(env);
  if (conn === null) throw new Error(NO_KEY);
  const api = (path, opts = {}) => request(conn, path, {...opts, outageMs, env});
  const top = topOf(cwd);
  const found = named === undefined && top ? await projectAt(conn, top, api, env) : null;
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
  const queuePromise = orElse(queueOf(api, project), null, 'The queue');
  const preparedPromise =
    session === undefined || named !== undefined
      ? Promise.resolve(null)
      : takePrepared(session, project, {dir: preparedDir(env)}).catch(() => null);
  const githubPromise = Promise.all([queuePromise, preparedPromise]).then(([queue, prepared]) =>
    !collects
      ? null
      : queue === null
        ? githubOf({
            top,
            project,
            trackers: {trackers: []},
            items: null,
            api,
            prepared,
            gh,
            glab,
            gt,
            http,
            env,
            capMs: wait ? Infinity : undefined,
            fresh: wait
          })
        : githubOf({
            top,
            project,
            trackers: queue.trackers,
            items: itemsFrom(queue.notes),
            api,
            prepared,
            gh,
            glab,
            gt,
            http,
            env,
            capMs: wait ? Infinity : undefined,
            fresh: wait
          })
  );
  // The data model's retirement plan, read-only: the JSON reads throw past 299, the text reads
  // answer '' for a note or a month with no file.
  const json = async (method, path) => {
    const answer = await api(path, {method});
    if (answer === null || answer.status >= 300) {
      throw new Error(`${answer?.status ?? 'no answer'} on ${method} ${path}`);
    }
    return jsonOf(answer.text);
  };
  const raw = async path => {
    const answer = await api(path);
    if (answer?.status === 404) return '';
    if (answer === null || answer.status >= 300) {
      throw new Error(`${answer?.status ?? 'no answer'} on GET ${path}`);
    }
    return answer.text;
  };
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n, i) => String(n).padStart(i === 0 ? 4 : 2, '0'))
    .join('-');
  const planPromise = orElse(
    gather({api: json, text: raw, project, today, links: false}).then(planOf),
    null,
    'The retirement plan'
  );
  const [state, queue, plansFolder, drift, githubPart, draws, notices, pastBound, proposals, plan] =
    await Promise.all([
      statePromise,
      queuePromise,
      orElse(
        api(`/vault/projects/${project}/plans/`).then(answer =>
          answer?.status === 200 ? JSON.parse(answer.text) : {files: []}
        ),
        {files: []},
        'The plans'
      ),
      driftOf(api, top, project),
      githubPromise,
      orElse(api(`/draws?limit=${DRAWS_READ}`).then(drawsOf), null, 'The draws'),
      // A server with no notices answers none.
      orElse(
        api('/system/notices').then(answer =>
          answer?.status === 200 ? (jsonOf(answer.text)?.notices ?? null) : null
        ),
        null,
        'The notices'
      ),
      // The account's notes past their size bound, which the integrity checks leave out of `ok`.
      orElse(
        api('/system/lint').then(answer =>
          answer?.status === 200 ? (jsonOf(answer.text)?.checks?.size_bound?.samples ?? []) : []
        ),
        [],
        'The size bounds'
      ),
      orElse(
        api('/proposals?status=open').then(answer => proposalsOf(answer, conn, env)),
        null,
        'The proposed rules'
      ),
      planPromise
    ]);
  const p = state.project;
  const trackers = queue?.trackers ?? {trackers: [], problems: []};
  const bundle = {...state, project: p === null ? null : {...p, trackers}};
  const owedItems = owedFrom(queue?.notes ?? [], p?.changes?.since.ended ?? null);
  const logBody = p?.logs?.[0]?.data_path
    ? await orElse(
        api(`/data/${p.logs[0].data_path}`).then(answer =>
          answer?.status === 200 ? answer.text : null
        ),
        null,
        'The last log'
      )
    : null;
  const plans = (plansFolder.files ?? [])
    .filter(f => f !== 'archive/' && !f.startsWith('.'))
    .map(f => `projects/${project}/plans/${f.replace(/\/$/, '')}`);
  const digest = digestOf({
    project,
    bundle,
    items: queue === null ? null : itemsFrom(queue.notes),
    owed: owedOf(bundle, owedItems, draws),
    plans,
    logBody,
    lastMessage: p && holdsAnything(p) ? lastMessageOfUnlogged(p, cwd, env) : null,
    drift,
    github: githubPart,
    problems: [...problems],
    deletions: deletionsOf(notices),
    pastBound,
    proposals,
    undecided,
    upkeep: upkeepLines(plan)
  });
  return {digest, styled: styledOf(digest)};
};

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  rmdirSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {
  SESSION_FILES_KEPT_MS,
  SESSION_ID,
  cacheDir,
  connectionTag,
  fileSafe,
  hashOf,
  holderOf,
  pageAt,
  pendingEndDir,
  pruneOlder,
  readText,
  sessionKeysDirOf,
  stateDir,
  tell,
  traceFileOf
} from './common.mjs';
import {missingGit} from './needs.mjs';
import {ON_SCREEN} from './on-screen.mjs';
import {callerOf, harnessOf} from './harness.mjs';
import {call, jsonOf} from './call.mjs';
import {SETTINGS_PATH, readSettings} from './settings.mjs';

export const MODES = ['checkout', 'repository'];

// A lookup is trusted this long, so a burst of edits costs one request.
export const LOOKUP_TTL = 10;
// After a lookup with no answer, a tool call's next one waits this long.
const LOOKUP_REST = 60;
// The harness says how long a session's lease lives.
const {name: HARNESS, lease: POLICY} = callerOf();
export const RENEW_EVERY = POLICY.renewEvery;
export const LEASE_TTL = POLICY.ttlSeconds;
// A renewal with no TTL resets the lease to the server's default.
const TTL = LEASE_TTL ? {ttlSeconds: LEASE_TTL} : {};

const writeSafely = (file, text) => {
  try {
    mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    writeFileSync(file, text, {mode: 0o600});
    return true;
  } catch {
    return false;
  }
};

export const leaseCache = (env = process.env) => join(cacheDir(env), 'lease');

// ── the mode, read once a session ───────────────────────────────────────

const sessionFile = (sessionId, env) => join(cacheDir(env), 'sessions', `${sessionId}.json`);

// The hash that names a session's own files for its checkout's lease, by what it is of: the session's
// record has it, so a tool call's hook hashes nothing.
const ownHashes = new Map();
const ownHashOf = (holder, resource) => {
  const own = `${holder}\t${resource}`;
  return ownHashes.get(own) ?? hashOf(own);
};

export const readSession = (sessionId, env = process.env) => {
  const session = jsonOf(readText(sessionFile(sessionId, env)));
  // It names a file, and an agent in a sandbox can write in the cache.
  if (/^[0-9a-f]{40}$/.test(session?.own))
    ownHashes.set(`${holderOf(sessionId)}\t${session.resource}`, session.own);
  return session;
};

export const saveSession = (sessionId, state, env = process.env) =>
  writeSafely(
    sessionFile(sessionId, env),
    JSON.stringify({
      ...state,
      ...(state.resource && {own: ownHashOf(holderOf(sessionId), state.resource)}),
      harness: HARNESS
    })
  );

export const dropSession = (sessionId, env = process.env) =>
  rmSync(sessionFile(sessionId, env), {force: true});

// Beside the session's record, and pruned with it: the session's model was given these rules at its
// start, the project's, or the team's or the person's own, so `/pickup` need not give them again.
const rulesMarkFile = (sessionId, env, whose) =>
  join(cacheDir(env), 'sessions', `${sessionId}.rules${whose === 'project' ? '' : `-${whose}`}`);

export const markRulesGiven = (sessionId, env = process.env, whose = 'project') =>
  writeSafely(rulesMarkFile(sessionId, env, whose), '');

export const rulesGiven = (sessionId, env = process.env, whose = 'project') =>
  existsSync(rulesMarkFile(sessionId, env, whose));

// Beside it: the session's start hooks ran, which a harness that runs no hook until the person
// trusts it, as Codex does, never says.
const startMarkFile = (sessionId, env) => join(cacheDir(env), 'sessions', `${sessionId}.start`);

// Holds the time of the first: a compaction or a resume starts the session again.
export const markStarted = (sessionId, env = process.env, now = new Date()) =>
  startRan(sessionId, env) || writeSafely(startMarkFile(sessionId, env), now.toISOString());

/** When the session started, in UTC to the second, or '' with no such mark. */
export const startedAt = (sessionId, env = process.env) => {
  const at = readText(startMarkFile(sessionId, env));
  return at && `${at.slice(0, 19)}Z`;
};

// The model its harness said the session runs on, at its start, a resume, or a compaction.
const modelFile = (sessionId, env) => join(cacheDir(env), 'sessions', `${sessionId}.model`);

export const markModel = (sessionId, model, env = process.env, now = new Date()) => {
  if (typeof model !== 'string' || !model) return;
  writeSafely(modelFile(sessionId, env), JSON.stringify({model, at: now.toISOString()}));
};

/** `{model, at}`, or null. */
export const markedModel = (sessionId, env = process.env) =>
  SESSION_ID.test(sessionId) ? jsonOf(readText(modelFile(sessionId, env))) : null;

// Read by `sessionOf`, and pruned with the rest.
export const markTrace = (sessionId, env = process.env) => {
  const file = traceFileOf(env);
  if (file !== null) writeSafely(file, sessionId);
};

export const startRan = (sessionId, env = process.env) => existsSync(startMarkFile(sessionId, env));

// Beside it: the checkout's lease that the session was told another holds, until it holds it itself.
const subordinateFile = (sessionId, env) =>
  join(cacheDir(env), 'sessions', `${sessionId}.subordinate`);

export const markSubordinate = (sessionId, resource, env = process.env) =>
  writeSafely(subordinateFile(sessionId, env), resource);

export const clearSubordinate = (sessionId, env = process.env) =>
  rmSync(subordinateFile(sessionId, env), {force: true});

const lastModeFile = (conn, env) => join(stateDir(env), `mode-${connectionTag(conn)}`);

// For the sessions that ended with no session-end event, such as Antigravity's or a crashed one.
// `conn`'s own mode stays however old: it answers when the setting can't be read.
export const pruneSessionFiles = (conn, env = process.env, now = Date.now()) => {
  const opts = {now};
  pruneOlder(join(cacheDir(env), 'sessions'), SESSION_FILES_KEPT_MS, opts);
  pruneOlder(leaseCache(env), SESSION_FILES_KEPT_MS, opts);
  pruneOlder(pendingEndDir(env), SESSION_FILES_KEPT_MS, opts);
  // An earlier version's session key files: a crash left its own until this age.
  pruneOlder(sessionKeysDirOf(env), SESSION_FILES_KEPT_MS, opts);
  const own = basename(lastModeFile(conn, env));
  const match = name => name.startsWith('mode-') && name !== own;
  pruneOlder(stateDir(env), SESSION_FILES_KEPT_MS, {now, match});
  const tokens = join(stateDir(env), 'tokens');
  let holders;
  try {
    holders = readdirSync(tokens);
  } catch {
    return;
  }
  // A holder's folder changes only when a token is added or dropped, so its tokens are judged.
  for (const holder of holders) {
    const dir = join(tokens, holder);
    pruneOlder(dir, SESSION_FILES_KEPT_MS, opts);
    try {
      rmdirSync(dir);
    } catch {
      // still holds a token
    }
  }
};

/** The account's lease mode: {mode, source, invalid?}. */
export const readMode = async (conn, deadline, env = process.env) => {
  const settings = await readSettings((path, opts) => call(conn, path, {...opts, deadline, env}));
  let invalid;
  if (settings !== null) {
    const value = settings.leases;
    if (value === undefined) {
      writeSafely(lastModeFile(conn, env), 'checkout');
      return {mode: 'checkout', source: 'default'};
    }
    if (MODES.includes(value)) {
      writeSafely(lastModeFile(conn, env), value);
      return {mode: value, source: 'account'};
    }
    invalid = String(value);
  }
  const last = readText(lastModeFile(conn, env)).trim();
  if (MODES.includes(last)) return {mode: last, source: 'last read', invalid};
  return {mode: 'checkout', source: 'fallback', invalid};
};

// A session keeps the mode it read at its start; one whose start did not run takes the machine's last.
export const sessionMode = (session, conn, env = process.env) => {
  if (MODES.includes(session?.mode)) return session.mode;
  const last = readText(lastModeFile(conn, env)).trim();
  return MODES.includes(last) ? last : 'checkout';
};

export const modeClause = ({mode, source, invalid}, resource) => {
  const keyed =
    mode === 'repository'
      ? 'Leases are keyed by repository'
      : `Leases are keyed by checkout (repo:<remote>@<host>:<path>, this one ${resource})`;
  const bad =
    invalid === undefined
      ? ''
      : `leases: "${invalid}" in ${SETTINGS_PATH} is neither checkout nor repository; `;
  const why = {
    account: `the account's setting in ${SETTINGS_PATH}`,
    default: `the default, with no setting in ${SETTINGS_PATH}`,
    'last read': 'the last value read on this machine, since the setting could not be read now',
    fallback: 'the default, since the setting could not be read'
  }[source];
  return `${keyed}: ${bad}${why}.`;
};

// ── claim tokens: renew and release present the claim's token ───────────

const tokenFile = (holder, resource, env) =>
  join(stateDir(env), 'tokens', fileSafe(holder), hashOf(resource));

export const tokenOf = (holder, resource, env = process.env) =>
  readText(tokenFile(holder, resource, env)).trim();

export const saveToken = (holder, resource, token, env = process.env) =>
  token && writeSafely(tokenFile(holder, resource, env), token);

// A renewed token's age starts again, so a live session's token outlasts the prune.
const keepToken = (holder, resource, env = process.env) => {
  const now = new Date();
  try {
    utimesSync(tokenFile(holder, resource, env), now, now);
  } catch {
    // no token kept: the claim came through MCP
  }
};

export const dropToken = (holder, resource, env = process.env) =>
  rmSync(tokenFile(holder, resource, env), {force: true});

// rank 10 takes a side lease at once; another session takes this one only after an hour unrenewed.
const RANK = 10;
const TAKEOVER_AFTER = 3600;

export const claimBody = (resource, holder, token) => ({
  resource,
  holder,
  kind: 'agent',
  rank: RANK,
  takeoverAfter: TAKEOVER_AFTER,
  ...TTL,
  ...(token ? {claimToken: token} : {})
});

export const tokenBody = (resource, holder, token) => ({
  resource,
  holder,
  ...(token ? {claimToken: token} : {})
});

// ── queue items a session took: its hooks renew them, and release them at its end ──

/** The lease that reserves a queue item, named after its project and its note's file. */
export const itemResource = (project, path) => `item:${project}/${basename(path, '.md')}`;

const itemsFile = (sessionId, env) => join(cacheDir(env), 'sessions', `${sessionId}.items`);

/** The resources of the queue items this session took. */
export const itemsTaken = (sessionId, env = process.env) => {
  const items = jsonOf(readText(itemsFile(sessionId, env)));
  return Array.isArray(items) ? items.filter(item => typeof item === 'string') : [];
};

/** Records that this session took, or let go of, an item's lease. */
export const keepItemTaken = (sessionId, resource, taken, env = process.env) => {
  const items = itemsTaken(sessionId, env).filter(item => item !== resource);
  if (taken) items.push(resource);
  if (items.length) writeSafely(itemsFile(sessionId, env), JSON.stringify(items));
  else rmSync(itemsFile(sessionId, env), {force: true});
};

/** Releases the items this session took, by the deadline; one left over lapses unrenewed. */
export const releaseItems = async (conn, sessionId, holder, deadline, env = process.env) => {
  for (const resource of itemsTaken(sessionId, env)) {
    const answer = await call(conn, '/leases/release', {
      method: 'POST',
      body: tokenBody(resource, holder, tokenOf(holder, resource, env)),
      deadline,
      env
    });
    if (!answer || ![200, 404, 409].includes(answer.status)) continue;
    forgetLease(holder, resource, env);
    dropToken(holder, resource, env);
    keepItemTaken(sessionId, resource, false, env);
  }
};

// ── what the machine's last lookup saw, and when each session last renewed ──

const holderFile = (resource, env) => join(leaseCache(env), hashOf(resource));
const ownFile = (holder, resource, env) => join(leaseCache(env), ownHashOf(holder, resource));
export const stampFile = (holder, resource, env = process.env) =>
  `${ownFile(holder, resource, env)}.renew`;

export const readHolder = (resource, env = process.env) =>
  jsonOf(readText(holderFile(resource, env)));

export const saveHolder = (resource, state, env = process.env) =>
  writeSafely(holderFile(resource, env), JSON.stringify(state));

export const readStamp = (holder, resource, env = process.env) => {
  const value = Number(readText(stampFile(holder, resource, env)).trim());
  return Number.isFinite(value) ? value : 0;
};

export const saveStamp = (holder, resource, seconds, env = process.env) =>
  writeSafely(stampFile(holder, resource, env), String(seconds));

const restFile = (holder, resource, env) => `${ownFile(holder, resource, env)}.unanswered`;

/** Whether this session's last lookup for a tool call got no answer, under a minute ago. */
export const isResting = (holder, resource, now, env = process.env) =>
  now - (Number(readText(restFile(holder, resource, env)).trim()) || 0) < LOOKUP_REST;

export const markRest = (holder, resource, seconds, env = process.env) =>
  writeSafely(restFile(holder, resource, env), String(seconds));

export const forgetLease = (holder, resource, env = process.env) => {
  rmSync(holderFile(resource, env), {force: true});
  rmSync(stampFile(holder, resource, env), {force: true});
};

// ── notes for the next PostToolUse of this session or sub-agent ──────────

export const notesFile = (sessionId, agentId, env = process.env) =>
  join(leaseCache(env), ['pending', sessionId, agentId ?? ''].map(fileSafe).join('-'));

// Appended, since a session's start hooks run at once.
export const addNote = (sessionId, agentId, text, env = process.env) => {
  const file = notesFile(sessionId, agentId, env);
  try {
    mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    appendFileSync(file, text + '\n', {mode: 0o600});
    return true;
  } catch {
    return false;
  }
};

/** The notes waiting for this session's or sub-agent's next tool result, taken; '' for none. */
export const takeNotes = (sessionId, agentId, env = process.env) => {
  const file = notesFile(sessionId, agentId, env);
  const text = readText(file).trim();
  if (text) rmSync(file, {force: true});
  return text;
};

// Kept for the first tool's result where the harness doesn't read a start hook's output. `onScreen`: what the
// person sees, where the harness can show it apart from the model's lines.
export const tellStart = (sessionId, text, onScreen = [], harness = harnessOf()) => {
  const plain = onScreen.filter(Boolean).join('\n\n');
  if (harness?.startWaitsForTool) addNote(sessionId, undefined, text.trimEnd());
  else tell('SessionStart', text, plain ? {plain} : undefined, harness);
};

export const refusedStamp = (holder, resource, env = process.env) =>
  `${ownFile(holder, resource, env)}.refused`;

// ── releases a session could not finish ─────────────────────────────────

const pendingDir = env => join(stateDir(env), 'pending-release');

export const markPending = (holder, env = process.env) =>
  writeSafely(join(pendingDir(env), fileSafe(holder)), holder);

export const clearPending = (holder, env = process.env) =>
  rmSync(join(pendingDir(env), fileSafe(holder)), {force: true});

export const pendingHolders = (env = process.env) => {
  try {
    return readdirSync(pendingDir(env)).map(name => ({
      name,
      holder: readText(join(pendingDir(env), name)).trim()
    }));
  } catch {
    return [];
  }
};

export const dropPendingFile = (name, env = process.env) =>
  rmSync(join(pendingDir(env), name), {force: true});

export const listLeases = async (conn, deadline, env = process.env) => {
  const answer = await call(conn, '/leases?prefix=repo%3A', {deadline, env});
  const items = answer?.status === 200 ? jsonOf(answer.text)?.items : undefined;
  return Array.isArray(items) ? items : null;
};

// At most `max` calls. `done` when nothing is left: released, gone (404), or not its to release
// (409: claimed through MCP, whose token the hooks never saw, so it lapses at its TTL).
export const releaseHeld = async (conn, holder, leases, max, deadline, env = process.env) => {
  let posts = 0;
  let done = true;
  for (const lease of leases) {
    if (lease?.holder !== holder || typeof lease.resource !== 'string') continue;
    if (posts >= max) {
      done = false;
      continue;
    }
    ++posts;
    const answer = await call(conn, '/leases/release', {
      method: 'POST',
      body: tokenBody(lease.resource, holder, tokenOf(holder, lease.resource, env)),
      deadline,
      env
    });
    if (answer && [200, 404, 409].includes(answer.status)) {
      forgetLease(holder, lease.resource, env);
      dropToken(holder, lease.resource, env);
    } else {
      done = false;
    }
  }
  return {posts, done};
};

// ── one checkout's lease, as an edit or a tool call meets it ──────────

export const lookup = async (conn, resource, now, deadline) => {
  const cached = readHolder(resource);
  if (cached && now - cached.at < LOOKUP_TTL) return {holder: cached.holder, kind: cached.kind};
  const answer = await call(conn, `/leases?resource=${encodeURIComponent(resource)}`, {deadline});
  if (!answer) return null;
  if (answer.status !== 200) return answer.status === 429 ? {refused: answer} : null;
  const items = jsonOf(answer.text)?.items;
  if (!Array.isArray(items)) return null;
  const lease = items[0] ?? {};
  const seen = {holder: lease.holder ?? '', kind: lease.holderKind ?? ''};
  saveHolder(resource, {at: now, ...seen});
  return seen;
};

/** Records a lease `me` got, from the server's answer. */
export const keepClaim = (resource, me, text, now) => {
  saveToken(me, resource, jsonOf(text)?.claimToken);
  saveHolder(resource, {at: now, holder: me, kind: 'agent'});
  saveStamp(me, resource, now);
};

/** The line owed to a session that holds its checkout after it was told that another does, once; else ''. */
export const heldNowLine = (sessionId, resource, me, env = process.env) => {
  if (readText(subordinateFile(sessionId, env)) !== resource) return '';
  clearSubordinate(sessionId, env);
  return `[pc] lease: this session (${me}) holds ${resource} now: whoever held it let it go. You are no longer SUBORDINATE: edit files here in place, with no worktree and no handoff. They may have changed, so read one again before you edit it, and bring in yourself what you put in a worktree or sent as a handoff meanwhile.`;
};

/**
 * The session that is `holder`, `{id, idle}`, when it is one of this harness's on this machine, and what
 * the harness keeps says whether it is at work; undefined otherwise. A harness that names the sessions
 * beside this one answers by itself.
 */
export const besideAs = async (payload, holder, env = process.env) => {
  if (payload.beside) return payload.beside.find(({id}) => holderOf(id) === holder);
  let names;
  try {
    names = readdirSync(join(cacheDir(env), 'sessions'));
  } catch {
    return undefined;
  }
  const ids = names.filter(name => name.endsWith('.json')).map(name => basename(name, '.json'));
  const id = ids.find(id => holderOf(id) === holder);
  if (id === undefined || readSession(id, env)?.harness !== HARNESS) return undefined;
  // Loaded for another's lease alone, which the common call never meets.
  const {isIdle} = await import('./idle.mjs');
  const idle = isIdle(HARNESS, id, env);
  return idle === undefined ? undefined : {id, idle};
};

/**
 * Moves the lease of session `from`, which is idle, to `me` in one step, and leaves `from` a note for its
 * next tool's result. The server's answer, or null where the lease stayed.
 */
export const takeFromIdle = async (conn, resource, from, me, now, deadline) => {
  const holder = holderOf(from);
  const answer = await call(conn, '/leases/transfer', {
    method: 'POST',
    body: {
      ...tokenBody(resource, holder, tokenOf(holder, resource)),
      toHolder: me,
      toRank: RANK,
      toTakeoverAfter: TAKEOVER_AFTER,
      ...TTL
    },
    deadline
  });
  if (answer?.status !== 200) return null;
  dropToken(holder, resource);
  keepClaim(resource, me, answer.text, now);
  addNote(
    from,
    undefined,
    `[pc] lease: while this session was idle, ${resource} went to ${me}, another session on this machine. Files here may have changed since: read one again before you edit it. Your next edit here takes the checkout back, once that session's turn has ended.`
  );
  return answer;
};

/** Tells session `to`, once until it reads it, that `me` edits files in the checkout it holds. */
export const noteEdits = (to, resource, me, env = process.env) => {
  const text = `[pc] lease: while this session was idle, ${me}, another session on this machine, edited files in ${resource}, which this session still holds. Read a file again before you edit it.`;
  if (!readText(notesFile(to, undefined, env)).includes(text)) addNote(to, undefined, text, env);
};

export const claimOwn = async (conn, resource, me, now, deadline) => {
  const answer = await call(conn, '/leases/claim', {
    method: 'POST',
    body: claimBody(resource, me, tokenOf(me, resource)),
    deadline
  });
  if (!answer) return null;
  if (answer.status === 200) {
    keepClaim(resource, me, answer.text, now);
    return {holder: me, kind: 'agent'};
  }
  if (answer.status === 409) {
    const current = jsonOf(answer.text)?.details?.current ?? {};
    if (!current.holder) return null;
    const seen = {holder: current.holder, kind: current.holderKind ?? ''};
    saveHolder(resource, {at: now, ...seen});
    return seen;
  }
  return {refusedLine: refusedLine(resource, answer.status, answer.text)};
};

export const renewIfDue = async (conn, resource, me, now, deadline) => {
  if (now - readStamp(me, resource) < RENEW_EVERY) return;
  const answer = await call(conn, '/leases/renew', {
    method: 'POST',
    body: {...tokenBody(resource, me, tokenOf(me, resource)), ...TTL},
    deadline
  });
  if (answer?.status === 200) keepToken(me, resource);
  saveStamp(me, resource, now);
};

// ── the lines a session reads ──────────────────────────────────────────

const errorCodeOf = text => {
  const body = jsonOf(text);
  return body && typeof body === 'object' && typeof body.code === 'string' ? body.code : '';
};

export const refusedLine = (resource, status, text) => {
  const code = errorCodeOf(text);
  return `[pc] lease: ${resource} — not claimed: the server answered HTTP ${status}${code ? ` (${code})` : ''}, so this session holds no lease. Behave as holding it, as when Program Clerk is unreachable; a 401 means the key is expired or recalled.`;
};

/** A session start whose git failed: no key to claim, until a later hook reads it. */
export const unreadLine = error =>
  missingGit(error)
    ? "[pc] git is not on this machine's PATH, so Program Clerk can't tell which project this is: the session holds no lease, and /pickup and /wrap fail. Tell the person: install git from https://git-scm.com/downloads, then start a new session."
    : `[pc] lease: not claimed, because ${error.message}. This session holds no lease yet: behave as holding it, as when Program Clerk is unreachable, and the next tool call tries the claim again.`;

const timeLeft = (expiresAt, now) => {
  const left = Date.parse(expiresAt ?? '') - now;
  if (!Number.isFinite(left)) return '';
  return left < 3600000
    ? ` (TTL ${Math.round(left / 60000)}m)`
    : ` (TTL ${Math.floor(left / 3600000)}h)`;
};

/** The line a session-start claim's answer earns, or '' for none. */
export const worktreeLine = role =>
  `[pc] lease: none claimed: this session works in a linked worktree of ${role}, and the repository's lease stays with its main checkout. Edits here need no lease.`;

export const claimLine = ({status, text}, {resource, role, me, app, other, now = Date.now()}) => {
  const body = jsonOf(text) ?? {};
  if (status === 200) {
    const ttl = timeLeft(body.lease?.expiresAt, now);
    const prior = body.prior ?? {};
    const after = `Renews on activity; ${POLICY.end}.`;
    if (body.status === 'preempted' && prior.takeoverAfter != null)
      return `[pc] lease: ${resource} — claimed (cwd) as ${me}${ttl}, taking over from ${prior.holder}, unrenewed since ${prior.renewedAt} (a cwd lease yields after an hour without renewal). ${after}`;
    if (body.status === 'preempted')
      return `[pc] lease: ${resource} — claimed (cwd) as ${me}${ttl}, preempting a side holder, which learns at its next edit. ${after}`;
    if (other)
      return `[pc] lease: ${resource} — claimed (cwd) as ${me}${ttl}, handed over by ${holderOf(other.id)}, an idle session on this machine: files it changed may be uncommitted here. ${after}`;
    const verb = body.status === 'renewed' ? 'renewed' : 'claimed';
    return `[pc] lease: ${resource} — ${verb} (cwd) as ${me}${ttl}. Yours; renews on activity; ${POLICY.end}.`;
  }
  if (status === 409) {
    if (body.code === 'claimTokenMismatch')
      return `[pc] lease: ${resource} is held under this session's holder id ${me} by a claim whose token this machine no longer has, so it cannot be renewed or released from here; it lapses at its TTL. Treat the checkout as held by you meanwhile.`;
    const current = body.details?.current ?? {};
    if (!current.holder) return '';
    if (current.holderKind === 'human')
      return `[pc] lease: ${resource} is held by ${current.holder} (a person). Ask before editing this working tree; work goes in a worktree and a handoff to "${role}" (the handoff skill).`;
    // Said so that it stays true once that turn ends: a start's lines can stay for the whole session.
    if (other?.idle === false)
      return `[pc] lease: ${resource} is held by ${current.holder}, another session on this machine that is at work now. Read freely: an edit here is refused until that session's turn ends, and your first edit after that takes the checkout. To edit sooner, work in a linked worktree and send the change as a handoff to "${role}" (the handoff skill).`;
    const how = current.takeoverAfter != null ? 'cwd' : 'side';
    return `[pc] lease: ${resource} is held by ${current.holder} (${how}, since ${current.claimedAt ?? '?'}, renewed ${current.renewedAt ?? '?'}): you are SUBORDINATE as ${me}. Read freely; every edit goes in a worktree and a handoff to "${role}" (the handoff skill files it and rings the holder). Taking the lease is a person's act, on the account's Agents page${pageAt(app, '/ui/agents')}. A cwd lease left unrenewed for an hour passes to the next session that starts here.`;
  }
  return refusedLine(resource, status, text);
};

/** What a claim another holder refused shows the person, or '' for any other answer. */
export const heldOnScreen = ({status, text}, other) => {
  const {code, details} = (status === 409 && jsonOf(text)) || {};
  const holder = code === 'claimTokenMismatch' ? undefined : details?.current?.holder;
  if (!holder) return '';
  if (details.current.holderKind === 'human') return ON_SCREEN.heldByPerson(holder);
  return other?.idle === false ? ON_SCREEN.atWork : ON_SCREEN.heldBySession(holder);
};

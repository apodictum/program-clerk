// SessionStart: claim the session's checkout for its life, and say where the session stands. Fails
// open: a session never waits on Program Clerk, and only a line it prints tells it its standing.

import {
  HOOK_BUDGET_MS,
  SESSION_ID,
  connectionOf,
  holderOf,
  readPayload,
  secondsNow
} from '../lib/common.mjs';
import {appOf, call, jsonOf} from '../lib/http.mjs';
import {keysOf, outsideLease, remoteOf, topOf} from '../lib/checkout.mjs';
import {
  besideAs,
  claimBody,
  claimLine,
  clearPending,
  clearSubordinate,
  dropPendingFile,
  dropToken,
  heldOnScreen,
  keepClaim,
  listLeases,
  markSubordinate,
  modeClause,
  pendingHolders,
  pruneSessionFiles,
  readMode,
  readSession,
  releaseHeld,
  saveSession,
  takeFromIdle,
  tellStart,
  tokenOf,
  unreadLine,
  worktreeLine
} from '../lib/lease.mjs';
import {missingGit} from '../lib/needs.mjs';
import {ON_SCREEN} from '../lib/on-screen.mjs';

const deadline = Date.now() + HOOK_BUDGET_MS;

const main = async () => {
  const conn = connectionOf();
  if (!conn) return;
  const payload = readPayload();
  if (payload.agent_id) return;
  const sessionId = payload.session_id;
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return;
  try {
    pruneSessionFiles(conn);
  } catch {
    // kept tidy, never needed
  }
  let top;
  let remote = '';
  try {
    top = topOf(payload.cwd, deadline);
    if (top) remote = remoteOf(top, deadline);
  } catch (error) {
    tellStart(sessionId, `${unreadLine(error)}\n`, [missingGit(error) && ON_SCREEN.noGit]);
    return;
  }
  if (!top) return;
  const me = holderOf(sessionId);
  // Resumed before its last end's release was finished: the lease is in use again.
  clearPending(me);

  // A session that ended here without finishing its release; two releases at most.
  const pending = pendingHolders();
  if (pending.length) {
    const leases = await listLeases(conn, deadline);
    if (leases) {
      let budget = 2;
      for (const {name, holder} of pending) {
        if (!holder) {
          dropPendingFile(name);
          continue;
        }
        const {posts, done} = await releaseHeld(conn, holder, leases, budget, deadline);
        if (done) dropPendingFile(name);
        budget -= posts;
        if (budget <= 0) break;
      }
    }
  }

  // A compacted or resumed session keeps the mode it started with.
  const known = readSession(sessionId);
  const mode = known?.mode ? known : await readMode(conn, deadline);
  const {resource, role} = keysOf(top, mode.mode, remote);
  saveSession(sessionId, {mode: mode.mode, source: mode.source, top, resource, role});
  if (outsideLease(top, mode.mode)) {
    tellStart(sessionId, `${worktreeLine(role)} ${modeClause(mode, resource)}\n`);
    return;
  }

  let answer = await call(conn, '/leases/claim', {
    method: 'POST',
    body: claimBody(resource, me, tokenOf(me, resource)),
    deadline
  });
  if (!answer) return;
  const now = secondsNow();
  let other;
  if (answer.status === 200) keepClaim(resource, me, answer.text, now);
  else if (answer.status === 409) {
    other = await besideAs(payload, jsonOf(answer.text)?.details?.current?.holder);
    if (other?.idle)
      answer = (await takeFromIdle(conn, resource, other.id, me, now, deadline)) ?? answer;
  }
  // Only another holder's line links a page, the Agents page.
  const app = answer.status === 409 ? await appOf(conn, {deadline}) : null;
  const line = claimLine(answer, {resource, role, me, app, other});
  const onScreen = heldOnScreen(answer, other);
  if (answer.status === 200) clearSubordinate(sessionId);
  if (onScreen) {
    // This start says it, so no later tool's result says again that the lease was lost.
    dropToken(me, resource);
    markSubordinate(sessionId, resource);
  }
  if (line) tellStart(sessionId, `${line} ${modeClause(mode, resource)}\n`, [onScreen]);
};

await main().catch(() => {});

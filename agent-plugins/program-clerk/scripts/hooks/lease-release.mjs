// SessionEnd. The marker is written first and removed once nothing is left, so the next start
// finishes a release cut short. Silent, and never forces.

import {
  SESSION_ID,
  connectionOf,
  holderOf,
  readPayload,
  sessionEndBudgetOf
} from '../lib/common.mjs';
import {
  clearPending,
  dropSession,
  listLeases,
  markPending,
  releaseHeld,
  releaseItems
} from '../lib/lease.mjs';

const deadline = Date.now() + sessionEndBudgetOf();

const main = async () => {
  const payload = readPayload();
  if (payload.agent_id) return;
  const sessionId = payload.session_id;
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return;
  const conn = connectionOf();
  if (!conn) return;
  dropSession(sessionId);
  const me = holderOf(sessionId);
  markPending(me);
  const leases = await listLeases(conn, deadline);
  if (leases) {
    const {done} = await releaseHeld(conn, me, leases, 100, deadline);
    if (done) clearPending(me);
  }
  // An item this cuts short lapses unrenewed, as another session may then take it.
  await releaseItems(conn, sessionId, me, deadline);
};

await main().catch(() => {});

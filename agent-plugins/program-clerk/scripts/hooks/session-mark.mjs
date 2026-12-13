// SessionStart, silent. A compaction or a resume keeps the first mark. It also points the bridge's
// launcher at this copy, and records whose session Devin's trace is.

import {existsSync} from 'node:fs';
import {HOOK_BUDGET_MS, SESSION_ID, connectionOf, readPayload} from '../lib/common.mjs';
import {keepLauncher} from '../lib/bridge-launcher.mjs';
import {keepMark, topOf} from '../lib/checkout.mjs';
import {sendPendingEnds} from '../lib/end-line.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {markModel, markStarted, markTrace} from '../lib/lease.mjs';

const deadline = Date.now() + HOOK_BUDGET_MS;

const main = async () => {
  const payload = readPayload();
  if (payload.agent_id) return;
  try {
    keepLauncher();
  } catch {
    // the next start writes it
  }
  const sessionId = payload.session_id;
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return;
  markStarted(sessionId);
  markModel(sessionId, payload.model);
  if (harnessOf()?.tracesSession) markTrace(sessionId);
  const conn = connectionOf();
  if (!conn) return;
  const {cwd} = payload;
  try {
    const top = cwd && existsSync(cwd) ? topOf(cwd, deadline) : '';
    if (top) keepMark(sessionId, top);
  } catch {
    // git did not answer: no mark, and the record judges the session without one
  }
  await sendPendingEnds(conn, deadline);
};

await main().catch(() => {});

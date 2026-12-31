// SessionStart, silent. A compaction or a resume keeps the first mark. It also points the bridge's
// launcher at this copy, and records whose session Devin's trace is; where a launcher lets the scripts
// out of a sandbox, that launcher and the checkout it runs in too.

import {existsSync} from 'node:fs';
import {HOOK_BUDGET_MS, SESSION_ID, connectionOf, readPayload} from '../lib/common.mjs';
import {keepMark, topOf} from '../lib/checkout.mjs';
import {sendPendingEnds} from '../lib/end-line.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {keepLauncher} from '../lib/launchers.mjs';
import {markModel, markStarted, markTrace} from '../lib/lease.mjs';
import {LAUNCHER, markCheckout} from '../lib/sandbox.mjs';

const deadline = Date.now() + HOOK_BUDGET_MS;

const main = async () => {
  const payload = readPayload();
  if (payload.agent_id) return;
  const harness = harnessOf();
  try {
    keepLauncher('mcp-bridge.mjs');
    if (harness?.sandbox?.launches) keepLauncher(LAUNCHER);
  } catch {
    // the next start writes it
  }
  const sessionId = payload.session_id;
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return;
  markStarted(sessionId);
  markModel(sessionId, payload.model);
  if (harness?.tracesSession) markTrace(sessionId);
  const {cwd} = payload;
  if (harness?.sandbox?.launches) {
    try {
      markCheckout(sessionId, cwd && existsSync(cwd) ? cwd : '');
    } catch {
      // with none on record, the launcher runs nothing
    }
  }
  const conn = connectionOf();
  if (!conn) return;
  try {
    const top = cwd && existsSync(cwd) ? topOf(cwd, deadline) : '';
    if (top) keepMark(sessionId, top);
  } catch {
    // git did not answer: no mark, and the record judges the session without one
  }
  await sendPendingEnds(conn, deadline);
};

await main().catch(() => {});

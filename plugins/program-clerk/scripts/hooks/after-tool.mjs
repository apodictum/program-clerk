// PostToolUse on every tool. Never blocks, and the common call costs a few file reads.

import {
  HOOK_BUDGET_MS,
  SESSION_ID,
  connectionOf,
  holderOf,
  pageAt,
  readPayload,
  secondsNow,
  tell
} from '../lib/common.mjs';
import {keysOf, outsideLease, remoteOf, topOf} from '../lib/checkout.mjs';
import {appOf} from '../lib/call.mjs';
import {
  RENEW_EVERY,
  claimOwn,
  dropToken,
  heldNowLine,
  isResting,
  itemsTaken,
  lookup,
  markRest,
  markSubordinate,
  readHolder,
  readSession,
  readStamp,
  renewIfDue,
  saveSession,
  saveStamp,
  sessionMode,
  takeNotes,
  tokenOf
} from '../lib/lease.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {newNotices} from '../lib/notices.mjs';

const deadline = Date.now() + HOOK_BUDGET_MS;

const leaseNews = async (conn, payload, sessionId) => {
  const waiting = takeNotes(sessionId, payload.agent_id);
  if (waiting) return waiting;
  // A sub-agent shares its parent's holder and never claims under a prefix of its own.
  if (payload.agent_id) return '';
  let session = readSession(sessionId);
  if (!session?.resource) {
    const top = topOf(payload.cwd, deadline);
    if (!top) return '';
    const mode = sessionMode(session, conn);
    session = {mode, source: 'last read', top, ...keysOf(top, mode, remoteOf(top, deadline))};
    saveSession(sessionId, session);
  }
  const {resource, role} = session;
  const me = holderOf(sessionId);
  const now = secondsNow();
  if (now - readStamp(me, resource) < RENEW_EVERY || isResting(me, resource, now)) return '';
  if (outsideLease(session.top, session.mode)) return '';
  // A claim through MCP leaves no token here, and another session's lookup overwrites the record.
  const held = tokenOf(me, resource) !== '' || readHolder(resource)?.holder === me;
  let seen = await lookup(conn, resource, now, deadline);
  if (!seen) markRest(me, resource, now);
  if (!seen || seen.refused) return '';
  if (!seen.holder) {
    seen = await claimOwn(conn, resource, me, now, deadline);
    if (seen?.refusedLine) {
      saveStamp(me, resource, now);
      return seen.refusedLine;
    }
    if (!seen?.holder) return '';
  }
  if (seen.holder === me) {
    await renewIfDue(conn, resource, me, now, deadline);
    return heldNowLine(sessionId, resource, me);
  }
  saveStamp(me, resource, now);
  if (!held) return '';
  dropToken(me, resource);
  markSubordinate(sessionId, resource);
  return seen.kind === 'human'
    ? `[pc] lease: ${resource} is now held by ${seen.holder} (a person); this session (${me}) no longer holds it. Ask before editing this working tree; work goes in a worktree and a handoff to "${role}" (the handoff skill).`
    : `[pc] lease: ${resource} is now held by ${seen.holder}; this session (${me}) no longer holds it (a cwd lease left unrenewed for an hour passes to the next session that starts in the checkout). You are SUBORDINATE now: read freely; every edit goes in a worktree and a handoff to "${role}" (the handoff skill files it and rings the holder). Taking it back is a person's act, on the account's Agents page${pageAt(await appOf(conn, {deadline}), '/ui/agents')}.`;
};

// Each queue item the session took, renewed with its lease's own stamp, as the checkout's is.
const renewItems = async (conn, sessionId) => {
  const me = holderOf(sessionId);
  const now = secondsNow();
  for (const resource of itemsTaken(sessionId)) await renewIfDue(conn, resource, me, now, deadline);
};

const skillNews = async payload => {
  const harness = harnessOf();
  if (!harness.skills?.afterTool) return '';
  const {skillLines} = await import('../lib/skill-folder.mjs');
  return skillLines(payload, harness).trimEnd();
};

const main = async () => {
  const payload = readPayload();
  const sessionId = payload.session_id;
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return;
  const conn = connectionOf();
  const skill = await skillNews(payload);
  // Where the start's lines wait for a tool, the one saying there is no key does too.
  if (!conn) {
    const waiting = [takeNotes(sessionId, payload.agent_id), skill].filter(Boolean).join('\n');
    if (waiting) tell('PostToolUse', waiting);
    return;
  }
  const [lease, , notices] = await Promise.all([
    leaseNews(conn, payload, sessionId).catch(() => ''),
    payload.agent_id
      ? ''
      : renewItems(conn, sessionId).then(
          () => '',
          () => ''
        ),
    payload.agent_id ? '' : newNotices(conn, sessionId, {atStart: false, deadline}).catch(() => '')
  ]);
  const text = [lease, notices, skill].filter(Boolean).join('\n');
  if (text) tell('PostToolUse', text);
};

await main().catch(() => {});

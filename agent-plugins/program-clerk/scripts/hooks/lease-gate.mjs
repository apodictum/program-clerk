// PreToolUse on the edit tools, and, where `/pc reflect`'s readers have them, on the account's. Fails
// open: a block always means a file of the plugin's own, a real, current lease of someone else's, or a run
// whose readers hold the person's words.

import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {
  HOOK_BUDGET_MS,
  SESSION_ID,
  connectionOf,
  holderOf,
  isInStateDir,
  readPayload,
  readText,
  refuse,
  secondsNow
} from '../lib/common.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {jsonOf} from '../lib/call.mjs';
import {keysOf, outsideLease, remoteOf, topOf, topOfPath} from '../lib/checkout.mjs';
import {
  LEASE_TTL,
  RENEW_EVERY,
  addNote,
  besideAs,
  claimOwn,
  heldNowLine,
  lookup,
  noteEdits,
  readSession,
  refusedStamp,
  renewIfDue,
  sessionMode,
  takeFromIdle
} from '../lib/lease.mjs';

const EDIT_TOOLS = harnessOf()?.editTools;
const deadline = Date.now() + HOOK_BUDGET_MS;

const noteRefused = (payload, me, resource, refused, now) => {
  const stamp = refusedStamp(me, resource);
  const last = Number(readText(stamp).trim()) || 0;
  if (now - last < RENEW_EVERY) return;
  try {
    mkdirSync(dirname(stamp), {recursive: true});
    writeFileSync(stamp, String(now));
  } catch {
    return;
  }
  const code = jsonOf(refused.text)?.code;
  addNote(
    payload.session_id,
    payload.agent_id,
    `[pc] lease: the check of ${resource} was refused (HTTP ${refused.status}${code ? `, ${code}` : ''}), so this edit went through unchecked, as when Program Clerk is unreachable. If another session holds ${resource}, move the change to a worktree and a handoff addressed to it (the handoff skill). Said once per ${RENEW_EVERY / 60} minutes a checkout.`
  );
};

const ownMessage = target =>
  `Edit blocked: ${target} is in the folder where Program Clerk's plugin keeps this machine's key, the
person's answers to its questions, and its own records.

Only the plugin's scripts and the person change that folder, so don't change it by a command either.
Tell the person what you meant to change there and why, so they can do it themselves.
`;

const workingMessage = ({resource, role, top, holder}) =>
  `Edit blocked: ${resource} is held by ${holder}, another session on this machine that is at work now.

Editing the working tree now would mix your changes into its own. Once its turn ends, your next edit
here goes through.

Tell the person that, so they can wait for that session or stop it. To go on meanwhile, work in a
linked worktree (git -C "${top}" worktree add <folder> -b <topic>), and send the change as a handoff
addressed to "${role}": the handoff skill says how.
`;

const blockMessage = ({resource, role, top, holder, kind, me}) =>
  kind === 'human'
    ? `Edit blocked: ${resource} is held by ${holder} (a person).

A person's lease is never preempted and never expires, so taking work from it is ask-first.

Ask before touching this working tree. If you have work for it, put it in a linked worktree and
send it as a handoff addressed to "${role}": the handoff skill says how.
`
    : `Edit blocked: ${resource} is held by ${holder}.

This session is ${me}, so that lease is not yours: editing the working tree directly would mix your
changes into whatever that agent has in flight.

Do this instead: work in a linked worktree (git -C "${top}" worktree add <folder> -b <topic>), and
send the change as a handoff addressed to "${role}". The handoff skill files it, attaches the
patch, and rings the holder.

If this checkout is your session's working directory, a session claim preempts an agent's side
lease, so try

  lease_claim({resource: "${resource}", holder: "${me}", rank: 10, takeoverAfter: 3600${LEASE_TTL ? `, ttlSeconds: ${LEASE_TTL}` : ''}})

If that answers 409, the holder is another session working here and you are subordinate: read
freely, and send edits through the worktree and handoff above. Taking the lease is a person's act.
`;

/** The refusal for an edit into `target`, or null to let it through. */
const refusalFor = async (conn, payload, target) => {
  const sessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
  const session = SESSION_ID.test(sessionId) ? readSession(sessionId) : null;
  // The session's file has its checkout's top and lease, which git would take two processes to say.
  const known = session?.resource ? session : null;
  const top = topOfPath(target, deadline, known?.top);
  if (!top) return null;
  const mode = sessionMode(session, conn);
  if (outsideLease(top, mode)) return null;
  const {resource, role} = top === known?.top ? known : keysOf(top, mode, remoteOf(top, deadline));
  const me = holderOf(sessionId);
  const now = secondsNow();
  const isOwn = () => top === (session?.top ?? topOf(payload.cwd, deadline));
  const goesOn = () => {
    const line = heldNowLine(sessionId, resource, me);
    if (line) addNote(sessionId, undefined, line);
    return null;
  };
  let seen = await lookup(conn, resource, now, deadline);
  if (!seen) return null;
  if (seen.refused) {
    noteRefused(payload, me, resource, seen.refused, now);
    return null;
  }
  if (!seen.holder) {
    if (!isOwn()) return null;
    seen = await claimOwn(conn, resource, me, now, deadline);
    if (!seen?.holder) return null;
  }
  if (seen.holder === me) {
    await renewIfDue(conn, resource, me, now, deadline);
    return goesOn();
  }
  const other = await besideAs(payload, seen.holder);
  if (other?.idle) {
    // A checkout this session doesn't work in stays its holder's, as an unheld one stays unclaimed.
    if (!isOwn()) {
      noteEdits(other.id, resource, me);
      return null;
    }
    if (await takeFromIdle(conn, resource, other.id, me, now, deadline)) return goesOn();
  }
  const held = {resource, role, top, holder: seen.holder, kind: seen.kind, me};
  return other?.idle === false ? workingMessage(held) : blockMessage(held);
};

const main = async () => {
  const payload = readPayload();
  if (payload.account_tool) {
    const {heldMessage} = await import('../lib/reflect-hold.mjs');
    const held = heldMessage(payload);
    if (held !== null) {
      refuse(held);
      return;
    }
  }
  if (EDIT_TOOLS !== null && !EDIT_TOOLS.includes(payload.tool_name)) return;
  // One edit can write several files on some harnesses; the first refused one refuses the call.
  const targets = payload.editTargets ?? [];
  const own = targets.find(target => isInStateDir(target));
  if (own !== undefined) {
    refuse(ownMessage(own));
    return;
  }
  const conn = connectionOf();
  if (!conn) return;
  for (const target of targets) {
    const message = await refusalFor(conn, payload, target);
    if (message !== null) {
      refuse(message);
      return;
    }
  }
};

await main().catch(() => {});

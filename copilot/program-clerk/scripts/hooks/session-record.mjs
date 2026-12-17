// SessionEnd: one JSON line, its fields the server's contract for
// `projects/<name>/data/sessions/<YYYY-MM>.jsonl`. Kept on the machine first, so the next start
// sends an end cut short.

import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  SESSION_ID,
  connectionOf,
  holderOf,
  readPayload,
  sessionEndBudgetOf,
  transcriptsDirOf
} from '../lib/common.mjs';
import {call} from '../lib/http.mjs';
import {changedSinceMark, git, identityOf, topOf} from '../lib/checkout.mjs';
import {keepEnd, sendEnd} from '../lib/end-line.mjs';
import {findProject, keptProject} from '../lib/project.mjs';
import {readTranscript} from '../lib/transcript.mjs';

const deadline = Date.now() + sessionEndBudgetOf();

/** The commits since `since`, or undefined when git does not answer. */
const commitsSince = (top, since) => {
  try {
    return git(top, ['log', `--since=${since}`, '--format=%h'], {until: deadline})
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, 20);
  } catch {
    return undefined;
  }
};

const main = async () => {
  const payload = readPayload();
  if (payload.agent_id) return;
  const sessionId = payload.session_id;
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return;
  const conn = connectionOf();
  if (!conn) return;
  const {cwd} = payload;
  if (!cwd || !existsSync(cwd)) return;
  const top = topOf(cwd, deadline);
  if (!top) return;
  const who = identityOf(top, deadline);
  const project =
    keptProject(conn, who) ??
    (await findProject(conn, who, (path, opts) => call(conn, path, {...opts, deadline})));
  if (!project) return;
  const reason = /^[a-z_-]+$/.test(payload.reason ?? '') ? payload.reason : 'other';
  const ended = new Date().toISOString().slice(0, 19) + 'Z';
  let transcript = typeof payload.transcript_path === 'string' ? payload.transcript_path : '';
  if (!transcript || !existsSync(transcript))
    transcript = join(transcriptsDirOf(cwd), `${sessionId}.jsonl`);
  let {started, wrote} = {started: '', wrote: []};
  try {
    ({started, wrote} = readTranscript(readFileSync(transcript, 'utf8')));
  } catch {
    // no transcript: the session's end alone
  }
  started ||= ended;
  // Kept before the append, since the reads may take the whole budget. A read that does not answer
  // leaves its field out; commits first, since they say more than `changed`.
  const commits = commitsSince(top, started);
  const changed = changedSinceMark(sessionId, top, deadline - Date.now());
  const line = {
    kind: 'end',
    ended,
    holder: holderOf(sessionId),
    started,
    reason,
    ...(commits === undefined ? {} : {commits}),
    wrote,
    ...(changed === undefined ? {} : {changed})
  };
  await sendEnd(conn, project, line, keepEnd(conn, project, line), deadline);
};

await main().catch(() => {});

// SessionEnd: append one JSON line about this session's end to the project's month file, so a
// session that ends without a wrap leaves what it did where the next brief finds it. The line's
// fields are the server's contract for projects/<name>/data/sessions/<YYYY-MM>.jsonl. The line is
// kept on the machine first, so an end cut short is sent by the next session start.

import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  SESSION_END_BUDGET_MS,
  SESSION_ID,
  connectionOf,
  holderOf,
  readPayload,
  transcriptsDirOf
} from '../lib/common.mjs';
import {PROJECT, changedSinceMark, projectOf, topOf} from '../lib/checkout.mjs';
import {keepEnd, sendEnd} from '../lib/end-line.mjs';
import {readTranscript} from '../lib/transcript.mjs';

const deadline = Date.now() + SESSION_END_BUDGET_MS;
// The checkout's mark and the commits' read take a quarter of the budget each, so the line is kept
// on the machine early and the append has the rest.
const LOCAL_MS = SESSION_END_BUDGET_MS / 4;

const commitsSince = (top, since) => {
  try {
    return execFileSync('git', ['-C', top, 'log', `--since=${since}`, '--format=%h'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: LOCAL_MS,
      windowsHide: true
    })
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, 20);
  } catch {
    return [];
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
  const project = projectOf(top, deadline);
  if (!PROJECT.test(project)) return;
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
  const changed = changedSinceMark(sessionId, top, LOCAL_MS);
  const line = {
    kind: 'end',
    ended,
    holder: holderOf(sessionId),
    started,
    reason,
    commits: commitsSince(top, started),
    wrote,
    ...(changed === undefined ? {} : {changed})
  };
  await sendEnd(conn, project, line, keepEnd(conn, project, line), deadline);
};

await main().catch(() => {});

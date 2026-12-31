// One folder a session, so the driver finds a pass's report from the holder alone.

import {mkdirSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {cacheDir, fileSafe, pruneOlder, readText, sessionOf} from './common.mjs';
import {jsonOf} from './call.mjs';

const KEEP_MS = 7 * 864e5;
// Past any `prepare`, one that waits out an outage included.
const PREPARE_MS = 5 * 60_000;

export const sweepRoot = (env = process.env) => join(cacheDir(env), 'sweep');

export const sweepDir = (env = process.env) =>
  join(sweepRoot(env), fileSafe(sessionOf(env) || 'manual'));

export const worksheetPathFor = (holder, env = process.env) =>
  join(sweepDir(env), `triage-${fileSafe(holder)}.json`);

export const reportPathFor = (holder, env = process.env) =>
  join(sweepDir(env), `triage-${fileSafe(holder)}.report.json`);

/**
 * What a command answers in its own place once the pass of `holder` left its report, `''` before: a lead can
 * start an agent again, and a pass run again would replace the report that the driver reads. `writes`: the
 * command writes the judgments, and run again it finishes a pass that had failures.
 */
export const endedPass = (holder, env, {writes = false} = {}) => {
  const text = holder ? readText(reportPathFor(holder, env)) : '';
  const report = jsonOf(text);
  if (report === null || (writes && report.failures.length > 0)) return '';
  return `this pass has ended, and its report follows. Reply with it, and run nothing more.\n${text}`;
};

/**
 * Takes `file` for the worksheet of a pass that is about to claim its batch: answers '' once it is taken, and
 * else what the command answers in its own place. A lead can start an agent twice at once, and the second's
 * worksheet would replace the one copy of the first's token. A claim given back, or lapsed, holds nothing.
 */
export const takenPass = (file, now = Date.now()) => {
  mkdirSync(dirname(file), {recursive: true, mode: 0o700});
  try {
    writeFileSync(file, '', {flag: 'wx'});
    return '';
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const sheet = jsonOf(readText(file));
  const until = sheet
    ? Date.parse(sheet.claimExpires ?? sheet.claim?.expiresAt)
    : statSync(file).mtimeMs + PREPARE_MS;
  if (until > now) {
    const [state, then] = sheet
      ? [`prepared already, and its worksheet is ${file}`, 'go on with show']
      : ['being prepared by a command that has not ended', 'run it again in a minute'];
    return `this pass is ${state}. If you started that, ${then}. If not, another agent works on it: reply so, and run nothing more.`;
  }
  writeFileSync(file, '');
  return '';
};

/** The session's folder, made; another session's folder untouched for a week is removed. */
export const readySweepDir = (env = process.env, now = Date.now()) => {
  const root = sweepRoot(env);
  mkdirSync(root, {recursive: true, mode: 0o700});
  pruneOlder(root, KEEP_MS, {now});
  const dir = sweepDir(env);
  mkdirSync(dir, {recursive: true, mode: 0o700});
  return dir;
};

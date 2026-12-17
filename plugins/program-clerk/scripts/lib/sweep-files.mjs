// One folder a session, so the driver finds a pass's report from the holder alone.

import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {cacheDir, fileSafe, pruneOlder, readText, sessionOf} from './common.mjs';
import {jsonOf} from './http.mjs';

const KEEP_MS = 7 * 864e5;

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
  const report = holder ? readText(reportPathFor(holder, env)) : '';
  if (!report || (writes && jsonOf(report)?.failures.length > 0)) return '';
  return `this pass has ended, and its report follows. Reply with it, and run nothing more.\n${report}`;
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

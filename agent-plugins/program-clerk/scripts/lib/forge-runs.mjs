// A project's collections share one baseline, whoever runs them: this machine's /pickup, a
// teammate's, a sweep over many repositories. Each moves it past what it saw, so the next /pickup
// finds nothing there to report. Each also stores its run, a line in an append-only file a month,
// and a machine keeps how far it has read.

import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {connectionTag, fileSafe, pruneOlder, readText, stateDir} from './common.mjs';
import {runsPath} from './github.mjs';
import {jsonOf} from './http.mjs';
import {storedRecord} from './stored-names.mjs';

const MONTHS_READ = 12;
const KEPT_MS = 365 * 864e5;

const fileOf = (conn, project, kind, env) =>
  join(stateDir(env), 'shown-runs', `${connectionTag(conn)}-${fileSafe(project)}-${kind}.json`);

/**
 * What this machine showed of a project's runs, or null: `lines` of the file of `month`, `own`, the
 * time of the run it stored itself after them, and `at`, when.
 */
export const shownRuns = (conn, project, kind, env = process.env) => {
  const shown = jsonOf(readText(fileOf(conn, project, kind, env)));
  return /^\d{4}-\d\d$/.test(shown?.month) && Number.isInteger(shown.lines) ? shown : null;
};

export const keepShown = (conn, project, kind, shown, env = process.env) => {
  const file = fileOf(conn, project, kind, env);
  mkdirSync(dirname(file), {recursive: true});
  pruneOlder(dirname(file), KEPT_MS);
  writeFileSync(file, `${JSON.stringify(shown)}\n`);
};

// From `first` to now, the newest `MONTHS_READ` of them.
const monthsFrom = (first, now) => {
  const months = [];
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  for (let left = MONTHS_READ; left > 0; --left) {
    const month = day.toISOString().slice(0, 7);
    months.unshift(month);
    if (month <= first) break;
    day.setUTCMonth(day.getUTCMonth() - 1);
  }
  return months;
};

/**
 * The stored runs this machine has not shown, oldest first, and how far they reach. With no record
 * here, those collected after `from`, the project's last session's end; with neither, none.
 */
export const newRuns = async (api, project, kind, {shown, from, now = new Date()}) => {
  const months = monthsFrom(shown?.month ?? from?.slice(0, 7) ?? '9999-12', now);
  const files = await Promise.all(
    months.map(async month => {
      const path = runsPath(project, month, kind);
      const answer = await api(path);
      if (answer?.status === 404) return [];
      if (answer?.status !== 200)
        throw new Error(`${answer?.status ?? 'no answer'} on GET ${path}`);
      return answer.text.split(/\r?\n/).filter(Boolean);
    })
  );
  const isNew = run =>
    shown !== null
      ? run.mode !== 'cwd' || run.collectedAt !== shown.own
      : from !== null && Date.parse(run.collectedAt) > Date.parse(from);
  const runs = files.flatMap((lines, i) =>
    lines
      .slice(months[i] === shown?.month ? shown.lines : 0)
      .map(line => storedRecord(jsonOf(line)))
      .filter(run => Array.isArray(run?.repos) && isNew(run))
  );
  return {runs, reached: {month: months.at(-1), lines: files.at(-1).length}};
};

const subjectOf = e => e.number ?? e.id ?? e.login ?? e.tag ?? e.package ?? e.name ?? '';

/** Events oldest first, as one collection would have found them: one a subject and kind. */
export const mergeEvents = events => {
  const merged = new Map();
  for (const e of events) {
    const key = `${e.kind}\t${e.sigil ?? ''}${subjectOf(e)}`;
    const was = merged.get(key);
    merged.set(
      key,
      was === undefined
        ? e
        : {
            ...e,
            ...('from' in was ? {from: was.from} : {}),
            ...('delta' in was && 'delta' in e ? {delta: was.delta + e.delta} : {})
          }
    );
  }
  return [...merged.values()].filter(e => !('from' in e) || e.from !== e.to);
};

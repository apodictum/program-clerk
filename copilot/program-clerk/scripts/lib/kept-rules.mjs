// The rules each start gave, kept on the machine for a start that gets no answer from the server. A file a
// key, a kind of rules, a place, and an agent, since each of those can get a text of its own.

import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {connectionTag, hashOf, pruneOlder, readText, stateDir, writePrivate} from './common.mjs';
import {isSuspended, jsonOf} from './http.mjs';

// As long as a project's name is kept: rules from before that say little of how the work goes now.
export const KEPT_RULES_MS = 90 * 864e5;

const LABELS = {project: "the project's rules", team: "the team's rules", me: "the person's rules"};

export const keptRulesDir = (env = process.env) => join(stateDir(env), 'rules');

export const removeKeptRules = (env = process.env) =>
  rmSync(keptRulesDir(env), {recursive: true, force: true});

const fileOf = (conn, {whose, place, harness}, env) =>
  join(
    keptRulesDir(env),
    `${connectionTag(conn)}-${whose}-${hashOf([place, harness.name].join('\t'))}.json`
  );

// A start whose lines reach no model has `/pickup` give the rules.
const isRead = harness => harness?.startReachesModel || harness?.startWaitsForTool;

/**
 * `ask` with what its answers came to in `seen`: `isSure` while each said what there is, or that there is
 * nothing, and `isOut` once the server could not say. A refused key is neither.
 */
export const watched = ask => {
  const seen = {isSure: true, isOut: false};
  const asked = async (...args) => {
    const answer = await ask(...args);
    const status = answer?.status ?? 0;
    if (status !== 200 && status !== 404) seen.isSure = false;
    if (status === 0 || status === 429 || (status >= 500 && !isSuspended(answer)))
      seen.isOut = true;
    return answer;
  };
  return {ask: asked, seen};
};

/** Keeps what a start gave, or with '' forgets what an earlier one did. */
export const keepRules = (conn, at, text, env = process.env, now = new Date()) => {
  if (!isRead(at.harness)) return;
  const file = fileOf(conn, at, env);
  try {
    pruneOlder(keptRulesDir(env), KEPT_RULES_MS, {now: now.getTime()});
    if (text) writePrivate(file, JSON.stringify({at: now.toISOString(), text}));
    else rmSync(file, {force: true});
  } catch {
    // an outage then finds an older one, or none
  }
};

/** What the last start with an answer gave here, under a line that says from when, or ''. */
export const keptRules = (conn, at, env = process.env, now = Date.now()) => {
  if (!isRead(at.harness)) return '';
  const kept = jsonOf(readText(fileOf(conn, at, env)));
  if (typeof kept?.text !== 'string' || !(now - Date.parse(kept.at) < KEPT_RULES_MS)) return '';
  const day = kept.at.slice(0, 16).replace('T', ' ');
  return `[pc] Program Clerk's server did not answer as this session started, so these are ${LABELS[at.whose]} as of ${day} UTC. One may have changed or been retired since.\n${kept.text}`;
};

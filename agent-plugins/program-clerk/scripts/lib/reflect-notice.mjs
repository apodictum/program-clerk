// What `/pickup` says of `/pc reflect`: that it exists, once on a machine, and after a first run in a
// project, that one is due. By the sessions' dates and their first lines alone, since a busy project's
// transcripts pass a gigabyte.

import {existsSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {sessionOf, stateDir, writePrivate} from './common.mjs';
import {readState, stateNameOf, statesDir} from './reflect-state.mjs';
import {readerOf} from './sessions/index.mjs';
import {PAST_MS} from './turns.mjs';

// A wish shows as one in two sessions.
const ENOUGH = 2;
// A week before the oldest is out of a run's reach.
const OLD_MS = PAST_MS - 7 * 864e5;

const toldFile = env => join(stateDir(env), 'told-reflect');

export const markReflectTold = env => writePrivate(toldFile(env), '');

const isKnown = env => {
  if (existsSync(toldFile(env))) return true;
  try {
    return readdirSync(statesDir(env)).length > 0;
  } catch {
    return false;
  }
};

// The times of the sessions a run would read, the oldest first.
const waiting = ({reader, tops, read = {}, env, now}) => {
  const current = sessionOf(env);
  return reader
    .filesFor(tops, env)
    .map(({id, file}) => ({id, file, changed: statSync(file).mtimeMs}))
    .filter(
      ({id, changed}) =>
        id !== current &&
        now - changed <= PAST_MS &&
        new Date(changed).toISOString() > (read[id] ?? '')
    )
    .filter(({file}) => reader.isPersons(file, tops))
    .map(({changed}) => changed)
    .toSorted((a, b) => a - b);
};

/** `{kind, text}`, its kind `new` or `due`, or null. `hasRules` is asked only when it decides. */
export const reflectNotice = async ({
  harness,
  tops,
  project,
  hasRules,
  env = process.env,
  now = Date.now()
}) => {
  const reader = readerOf(harness, env);
  if (reader === null) return null;
  const {read, last} = readState(stateNameOf(harness, project), env);
  if (last === undefined) {
    if (isKnown(env) || waiting({reader, tops, env, now}).length < ENOUGH || !(await hasRules()))
      return null;
    return {
      kind: 'new',
      text: `\`${reader.command} reflect\` reads what you told your agents in this project's sessions of the last 30 days, finds what you keep having to say, and proposes each as a rule for you to accept or reject. It spends tokens, and runs only when you type it.`
    };
  }
  const times = waiting({reader, tops, read, env, now});
  if (times.length < ENOUGH || now - times[0] < OLD_MS) return null;
  const cost = last.tokens
    ? ` The last run read about ${(Math.round(last.tokens / 1000) * 1000).toLocaleString('en-US')} tokens.`
    : '';
  return {
    kind: 'due',
    text: `${times.length} sessions here wait for \`${reader.command} reflect\` since its run on ${last.at.slice(0, 10)}, and it reads back 30 days at most, so the oldest are soon past its reach: run it, or let them go.${cost}`
  };
};

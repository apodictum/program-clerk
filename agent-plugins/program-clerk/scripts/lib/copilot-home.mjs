// Copilot CLI's own folder, where each session has one of its name, with its log in it.

import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const LIVE_MS = 3600_000;

export const copilotHomeOf = env => env.COPILOT_HOME || join(homedir(), '.copilot');

export const sessionsDirOf = env => join(copilotHomeOf(env), 'session-state');

const roots = new Map();

/**
 * The session an id belongs to. Copilot gives an agent two ids, one its hooks name and one its shell
 * does, and no folder: the log of the session it works for holds both. An id no live log holds stands
 * for itself.
 */
export const copilotSessionOf = (id, env = process.env, now = Date.now()) => {
  const dir = sessionsDirOf(env);
  if (!id || existsSync(join(dir, id))) return id;
  const key = dir + '\t' + id;
  if (roots.has(key)) return roots.get(key);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return id;
  }
  const logs = names.flatMap(name => {
    const file = join(dir, name, 'events.jsonl');
    try {
      const changed = statSync(file).mtimeMs;
      return now - changed < LIVE_MS ? [{name, file, changed}] : [];
    } catch {
      return [];
    }
  });
  const root = logs
    .toSorted((a, b) => b.changed - a.changed)
    .find(({file}) => readFileSync(file, 'utf8').includes(`"${id}"`))?.name;
  if (root === undefined) return id;
  roots.set(key, root);
  return root;
};

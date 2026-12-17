// Kiro CLI's sessions: a folder a session, under one for its workspace, with its messages in it. An
// agent's is a session of its own, and works on after the turn that started it.

import {existsSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join} from 'node:path';
import {readText} from '../common.mjs';
import {jsonOf} from '../http.mjs';
import {lastEnded, rowsOf} from './rows.mjs';

const homeOf = env => env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || homedir();

const kiroHomeOf = ({KIRO_HOME: own = '', ...env}) =>
  isAbsolute(own) ? own : join(homeOf(env), '.kiro');
const sessionsDir = env => join(kiroHomeOf(env), 'sessions');

const foldersIn = folder => {
  try {
    return readdirSync(folder).map(name => join(folder, name));
  } catch {
    return [];
  }
};

const aboutOf = folder => jsonOf(readText(join(folder, 'session.json'))) ?? {};
const messagesIn = folder => join(folder, 'messages.jsonl');

// ── whether it is at work ───────────────────────────────────────────────

const turnEnded = folder => {
  const types = rowsOf(messagesIn(folder), /"type":"turn_(?:start|end)"/).map(
    ({payload}) => payload?.type
  );
  return lastEnded(
    types.filter(type => type === 'turn_start' || type === 'turn_end'),
    'turn_start'
  );
};

/** Whether a session's turn has ended, and its agents' theirs; undefined where a log doesn't say. */
export const isIdle = (id, env) => {
  const folder = foldersIn(sessionsDir(env))
    .map(workspace => join(workspace, id))
    .find(existsSync);
  if (folder === undefined) return undefined;
  const agents = foldersIn(dirname(folder)).filter(other => aboutOf(other).parentSessionId === id);
  const ended = [folder, ...agents].map(turnEnded);
  return ended.includes(false) ? false : ended.includes(undefined) ? undefined : true;
};

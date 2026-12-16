// Kiro CLI's sessions: a folder a session, under one for its workspace, with its messages in it. An
// agent's is a session of its own, and the turn that started it waits for it.

import {existsSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {lastEnded, rowsOf} from './rows.mjs';

const homeOf = env => env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || homedir();

const fileOf = (id, env) => {
  const root = join(homeOf(env), '.kiro', 'sessions');
  try {
    return readdirSync(root)
      .map(name => join(root, name, id, 'messages.jsonl'))
      .find(file => existsSync(file));
  } catch {
    return undefined;
  }
};

/** Whether a session's turn has ended; undefined where its messages don't say. */
export const isIdle = (id, env) => {
  const file = fileOf(id, env);
  if (file === undefined) return undefined;
  const types = rowsOf(file, /"type":"turn_(?:start|end)"/).map(({payload}) => payload?.type);
  return lastEnded(
    types.filter(type => type === 'turn_start' || type === 'turn_end'),
    'turn_start'
  );
};

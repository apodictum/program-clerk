// Kiro's own folder: a folder a session, under one for its workspace, with its messages in it, and the
// history of the terminal's prompt beside them.

import {existsSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join} from 'node:path';

const homeOf = env => env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || homedir();

export const kiroHomeOf = ({KIRO_HOME: own = '', ...env}) =>
  isAbsolute(own) ? own : join(homeOf(env), '.kiro');
export const sessionsDirOf = env => join(kiroHomeOf(env), 'sessions');

export const foldersIn = folder => {
  try {
    return readdirSync(folder).map(name => join(folder, name));
  } catch {
    return [];
  }
};

export const messagesIn = folder => join(folder, 'messages.jsonl');

/** A session's folder, undefined where Kiro keeps none. */
export const folderOf = (id, env) =>
  foldersIn(sessionsDirOf(env))
    .map(workspace => join(workspace, id))
    .find(existsSync);

// It is one file a session, or, where the person set `chat.historyMode` to `global`, one for all with the
// last 1000 entries. A headless run has none.
export const historyFile = (id, env) =>
  [
    join(sessionsDirOf(env), 'cli', `${id}.history`),
    join(kiroHomeOf(env), '.cli_bash_history')
  ].find(existsSync);

/** A message as the history has it: a line break is written `\n`, and a backslash stays as it is. */
export const entryOf = text => text.replace(/\r?\n/g, '\\n').trim();

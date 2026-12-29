// Goose's own record of its sessions, a database in its data folder, and the history of its terminal's
// prompt. An agent's session there names the one that started it, which nothing a hook or a shell is given
// does.

import {existsSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {homeFolderOf} from './home-folder.mjs';
import {openSqlite} from './sqlite.mjs';

const XDG = {
  config: ['XDG_CONFIG_HOME', '.config'],
  data: ['XDG_DATA_HOME', '.local', 'share'],
  state: ['XDG_STATE_HOME', '.local', 'state']
};

/** Where Goose can keep its `config`, its `data`, or its `state`, the likeliest first. */
const dirsOf = (kind, env) => {
  if (isAbsolute(env.GOOSE_PATH_ROOT ?? '')) return [join(env.GOOSE_PATH_ROOT, kind)];
  if (process.platform === 'win32') {
    const roaming = env.APPDATA || join(homeFolderOf(env), 'AppData', 'Roaming');
    return [join(roaming, 'Block', 'goose', kind === 'state' ? 'data' : kind)];
  }
  const [variable, ...folders] = XDG[kind];
  return [
    join(env[variable] || join(homeFolderOf(env), ...folders), 'goose'),
    join(homeFolderOf(env), 'Library', 'Application Support', 'Block', 'goose')
  ];
};

/** The path of a file of Goose's, where it stands or would. */
export const gooseFile = (kind, name, env = process.env) => {
  const files = dirsOf(kind, env).map(dir => join(dir, name));
  return files.find(existsSync) ?? files[0];
};

/** None where there is no database, or it can't be read. */
export const gooseRows = (env, sql, ...values) => {
  const db = openSqlite(gooseFile('data', join('sessions', 'sessions.db'), env));
  if (db === null) return [];
  try {
    return db.prepare(sql).all(...values);
  } catch {
    return [];
  } finally {
    db.close();
  }
};

/** The session an id works for, up to the one a person opened; the id itself with no record of it. */
export const gooseSessionOf = (id, env = process.env) => {
  const met = new Set();
  let root = id;
  while (!met.has(root)) {
    met.add(root);
    const [row] = gooseRows(
      env,
      'SELECT parent_session_id AS parent FROM sessions WHERE id = ?',
      root
    );
    root = row?.parent || root;
  }
  return root;
};

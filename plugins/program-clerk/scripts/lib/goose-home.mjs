// Goose's own record of its sessions, a database in its data folder. An agent's session there names
// the one that started it, which nothing a hook or a shell is given does.

import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join} from 'node:path';

const dataDirsOf = env => {
  if (isAbsolute(env.GOOSE_PATH_ROOT ?? '')) return [join(env.GOOSE_PATH_ROOT, 'data')];
  if (process.platform === 'win32')
    return [join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Block', 'goose', 'data')];
  return [
    join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'goose'),
    join(homedir(), 'Library', 'Application Support', 'Block', 'goose')
  ];
};

// Node 22 has it without a flag since 22.13, and warns on stderr as it loads, which a refusal's message
// is read from.
const sqliteOf = () => {
  const {emitWarning} = process;
  process.emitWarning = () => {};
  try {
    return process.getBuiltinModule?.('node:sqlite');
  } finally {
    process.emitWarning = emitWarning;
  }
};

/** The session an id works for, up to the one a person opened; the id itself with no record of it. */
export const gooseSessionOf = (id, env = process.env) => {
  const sqlite = sqliteOf();
  const file = dataDirsOf(env)
    .map(dir => join(dir, 'sessions', 'sessions.db'))
    .find(existsSync);
  if (!id || !sqlite || file === undefined) return id;
  let db;
  try {
    db = new sqlite.DatabaseSync(file, {readOnly: true});
    const parentOf = db.prepare('SELECT parent_session_id AS parent FROM sessions WHERE id = ?');
    const met = new Set();
    let root = id;
    while (!met.has(root)) {
      met.add(root);
      root = parentOf.get(root)?.parent || root;
    }
    return root;
  } catch {
    return id;
  } finally {
    db?.close();
  }
};

// OpenCode's own record of its sessions, a database in its data folder. Version 2 keeps its tables beside
// version 1's in one file, and copies a session of version 1 into its own under the same ids.

import {existsSync, readdirSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {homeFolderOf} from './home-folder.mjs';
import {openSqlite} from './sqlite.mjs';

const dataDirOf = env =>
  join(env.XDG_DATA_HOME || join(homeFolderOf(env), '.local', 'share'), 'opencode');

const filesOf = env => {
  const dir = dataDirOf(env);
  const named = env.OPENCODE_DB;
  if (named) return [isAbsolute(named) ? named : join(dir, named)].filter(existsSync);
  try {
    return readdirSync(dir)
      .filter(name => /^opencode.*\.db$/.test(name))
      .map(name => join(dir, name));
  } catch {
    return [];
  }
};

/** The table of sessions of each version. */
export const SESSIONS = {1: 'session', 2: 'session_v2'};

/**
 * What `ask` answers of each database, in one list. It is given `rows(version, sql, ...values)`, which
 * answers none where the database has no table of that version's. One that can't be read gives none.
 */
export const fromDatabases = (env, ask) =>
  filesOf(env).flatMap(file => {
    const db = openSqlite(file);
    if (db === null) return [];
    try {
      const tables = new Set(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all()
          .map(({name}) => name)
      );
      const rows = (version, sql, ...values) =>
        tables.has(SESSIONS[version]) ? db.prepare(sql).all(...values) : [];
      return ask(rows);
    } catch {
      return [];
    } finally {
      db.close();
    }
  });

const PARENT = version => `SELECT parent_id AS parent FROM ${SESSIONS[version]} WHERE id = ?`;

/**
 * The session an id works for, up to the one a person opened: version 2 names an agent's own session to
 * the agent's shell. The id itself with no record of it.
 */
export const opencodeSessionOf = (id, env = process.env) => {
  if (!id) return id;
  const [root] = fromDatabases(env, rows => {
    const parentOf = id =>
      [2, 1].flatMap(version => rows(version, PARENT(version), id)).find(row => row.parent)?.parent;
    const met = new Set();
    let root = id;
    while (!met.has(root)) {
      met.add(root);
      root = parentOf(root) ?? root;
    }
    return root === id ? [] : [root];
  });
  return root ?? id;
};

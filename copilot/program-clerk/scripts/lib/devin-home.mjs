// The Devin CLI's own record of its sessions, one database. A message is a node after its parent, and a
// tool's call is in the node of the message that makes it before a hook on the call runs.

import {join} from 'node:path';
import {homeFolderOf} from './home-folder.mjs';
import {openSqlite} from './sqlite.mjs';

// Devin's shell and its hooks name the file, which a setting of the person's can move.
const fileOf = env =>
  env.CHISEL_SESSION_DB ||
  join(homeFolderOf(env), '.local', 'share', 'devin', 'cli', 'sessions.db');

/** None where there is no database, or it can't be read. */
export const devinRows = (env, sql, ...values) => {
  const db = openSqlite(fileOf(env));
  if (db === null) return [];
  try {
    return db.prepare(sql).all(...values);
  } catch {
    return [];
  } finally {
    db.close();
  }
};

export const of = path => `json_extract(chat_message, '$.${path}')`;
// What the terminal sends has an id of the terminal's own. A headless run's prompt, a `!` command, and an
// agent's task have none.
export const TYPED = `json_type(chat_message, '$.metadata.extensions."chisel/client-message-id"') IS NOT NULL`;

const ASKED_FOR = `WITH RECURSIVE above(node, parent, role, typed) AS (
    SELECT node_id, parent_node_id, ${of('role')}, ${TYPED} FROM message_nodes
      WHERE session_id = ? AND EXISTS (
        SELECT 1 FROM json_each(chat_message, '$.tool_calls') WHERE json_extract(value, '$.id') = ?)
    UNION SELECT node_id, parent_node_id, ${of('role')}, ${TYPED}
      FROM message_nodes JOIN above ON node_id = above.parent
      WHERE session_id = ? AND above.role <> 'user'
  ) SELECT typed FROM above WHERE role = 'user' LIMIT 1`;

/**
 * Whether someone would see a question about this call: the message it works for, the nearest above it,
 * came from the terminal. A headless run cancels a question, and an agent has no tool to ask one.
 */
export const canAskInDevin = (session, call, env = process.env) =>
  devinRows(env, ASKED_FOR, session, call, session).some(({typed}) => typed);

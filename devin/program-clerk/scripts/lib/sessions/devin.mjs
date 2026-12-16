// The Devin CLI's sessions, in one database. A message is a node that Devin stores again, under the same
// id, each time it builds the context anew. An agent's messages are in the session that started it, in
// a chain of their own that its task opens.

import {homedir} from 'node:os';
import {join} from 'node:path';
import {sessionOf} from '../common.mjs';
import {jsonOf} from '../http.mjs';
import {hasSqlite, openSqlite} from '../sqlite.mjs';
import {isInside} from './inside.mjs';

// Devin's shell names the file, which a setting of the person's can move.
const fileOf = env =>
  env.CHISEL_SESSION_DB || join(homedir(), '.local', 'share', 'devin', 'cli', 'sessions.db');

const rowsOf = (env, sql, ...values) => {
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

const sessionsFor = (tops, env) =>
  rowsOf(env, 'SELECT id, working_directory AS directory, last_activity_at AS active FROM sessions')
    .filter(({directory}) => isInside(directory, tops))
    // Devin keeps whole seconds, and its last message came within one.
    .map(({id, active}) => ({id, changed: active * 1000 + 999}));

const of = path => `json_extract(chat_message, '$.${path}')`;
// What the terminal sends has an id of the terminal's own. A headless run's prompt, a `!` command, and an
// agent's task have none.
const TYPED = `json_type(chat_message, '$.metadata.extensions."chisel/client-message-id"') IS NOT NULL`;

// The text of a person and of the model alone: a tool's output can be as long as a file.
const MESSAGES = `SELECT node_id AS node, parent_node_id AS parent,
    ${of('message_id')} AS id, ${of('role')} AS role, ${of('metadata.telemetry.source')} AS source,
    ${of('metadata.created_at')} AS at, ${TYPED} AS typed,
    json_type(chat_message, '$.content') AS kind,
    CASE WHEN ${of('role')} IN ('user', 'assistant') THEN ${of('content')} END AS content,
    ${of('metadata.request_id')} AS request, ${of('metadata.generation_model')} AS model,
    ${of('metadata.metrics.context_input_tokens')} AS input,
    ${of('metadata.metrics.cache_read_tokens')} AS cacheRead,
    ${of('metadata.metrics.cache_creation_tokens')} AS cacheWrite,
    ${of('metadata.metrics.output_tokens')} AS output
  FROM message_nodes WHERE session_id = ? ORDER BY node_id`;

/** Each message of a session once, in order, with the `agent` whose chain it is in, '' for none. */
const messagesOf = (session, env) => {
  const agents = new Map();
  const met = new Set();
  return rowsOf(env, MESSAGES, session)
    .map(row => {
      const agent = row.source === 'subagent_task' ? row.id : (agents.get(row.parent) ?? '');
      agents.set(row.node, agent);
      return {...row, agent, at: new Date(row.at).toISOString()};
    })
    .filter(({id}) => !met.has(id) && met.add(id));
};

const textOf = ({kind, content}) =>
  kind === 'array'
    ? jsonOf(content)
        .filter(part => part.type === 'text')
        .map(part => part.text)
        .join('\n')
    : (content ?? '');

const read = ({id}, _, env) => {
  const lines = messagesOf(id, env)
    .filter(({agent}) => !agent)
    .flatMap(message => {
      if (message.typed) return [{at: message.at, said: textOf(message)}];
      return message.role === 'assistant' ? [{replied: textOf(message)}] : [];
    });
  return lines.some(line => 'said' in line) ? lines : null;
};

const isPersons = ({id}, _, env) =>
  rowsOf(env, `SELECT 1 FROM message_nodes WHERE session_id = ? AND ${TYPED} LIMIT 1`, id).length >
  0;

const usageSince = (since, env) => {
  const messages = messagesOf(sessionOf(env), env);
  if (messages.length === 0) return null;
  const met = new Set();
  const totals = new Map();
  for (const {request, at, agent, model, input, cacheRead, cacheWrite, output} of messages) {
    // A retry is stored beside the first try, under one request.
    if (!request || at < since || met.has(request)) continue;
    met.add(request);
    const who = agent ? 'agents' : 'session';
    const key = who + '\t' + model;
    const zero = {who, model, calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0};
    const total = totals.get(key) ?? {row: zero, agents: new Set()};
    totals.set(key, total);
    const {row, agents} = total;
    ++row.calls;
    row.input += input ?? 0;
    row.cacheRead += cacheRead ?? 0;
    row.cacheWrite += cacheWrite ?? 0;
    row.output += output ?? 0;
    if (agent) row.agents = agents.add(agent).size;
  }
  return [...totals.values()].map(({row}) => row);
};

const configDirOf = env =>
  process.platform === 'win32' ? join(env.APPDATA, 'devin') : join(homedir(), '.config', 'devin');

export const sessions = {
  name: 'Devin',
  command: '/program-clerk:pc',
  lacks: () => (hasSqlite() ? '' : "Devin's sessions take Node.js 22.13 or later to read"),
  sessionsFor,
  read,
  isPersons,
  marksPastes: false,
  usageSince,
  noModelInCall: () =>
    "Devin takes no model for one run: set `agent.subagent_model` in its config.json, as the README's section on the agents' model shows",
  ruleFiles: (top, env) => [
    ['~/.config/devin/AGENTS.md', join(configDirOf(env), 'AGENTS.md')],
    ['~/.claude/CLAUDE.md', join(homedir(), '.claude', 'CLAUDE.md')],
    ...[
      ...['AGENTS.md', 'AGENTS.local.md', 'AGENT.md', 'CLAUDE.md', '.windsurfrules'],
      '.devin/global_rules.md'
    ].map(name => [name, join(top, name)])
  ]
};

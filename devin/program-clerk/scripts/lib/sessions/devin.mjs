// The Devin CLI's sessions (`devin-home.mjs`). Devin stores a message again, in a new node under the same
// id, each time it builds the context anew. An agent's messages are in the session that started it, in
// a chain of their own that its task opens.

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {sessionOf} from '../common.mjs';
import {TYPED, devinRows, of} from '../devin-home.mjs';
import {homeFolderOf} from '../home-folder.mjs';
import {jsonOf} from '../call.mjs';
import {hasSqlite} from '../sqlite.mjs';
import {isInside} from './inside.mjs';
import {markdownIn} from './markdown-in.mjs';
import {allEnded} from './rows.mjs';

const sessionsFor = (tops, env) =>
  devinRows(
    env,
    'SELECT id, working_directory AS directory, last_activity_at AS active FROM sessions'
  )
    .filter(({directory}) => isInside(directory, tops))
    // Devin keeps whole seconds, and its last message came within one.
    .map(({id, active}) => ({id, changed: active * 1000 + 999}));

// The text of a person and of the model alone: a tool's output can be as long as a file.
const MESSAGES = `SELECT node_id AS node, parent_node_id AS parent,
    ${of('message_id')} AS id, ${of('role')} AS role, ${of('metadata.telemetry.source')} AS source,
    ${of('metadata.created_at')} AS at, ${TYPED} AS typed,
    ${of('metadata.extensions."chisel/acp-content-blocks"')} AS blocks,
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
  return devinRows(env, MESSAGES, session)
    .map(row => {
      const agent = row.source === 'subagent_task' ? row.id : (agents.get(row.parent) ?? '');
      agents.set(row.node, agent);
      return {...row, agent, at: new Date(row.at).toISOString()};
    })
    .filter(({id}) => !met.has(id) && met.add(id));
};

const textIn = parts =>
  parts
    .filter(({type}) => type === 'text')
    .map(({text}) => text)
    .join('\n');

// The content of a command a person typed is the skill's whole text: `blocks` has it as typed.
const textOf = ({kind, content, blocks}) => {
  if (blocks) return textIn(jsonOf(blocks));
  return kind === 'array' ? textIn(jsonOf(content)) : (content ?? '');
};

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
  devinRows(env, `SELECT 1 FROM message_nodes WHERE session_id = ? AND ${TYPED} LIMIT 1`, id)
    .length > 0;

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

// ── whether a session is at work ────────────────────────────────────────

// Devin keeps the node that a session's own messages end in, and the one that each of its agents' do.
const LAST = `SELECT ${of('role')} AS role, ${of('metadata.telemetry.source')} AS source,
    ${of('metadata.finish_reason')} AS finish,
    ${of('metadata.extensions."chisel/tool_failure".reason')} AS failure
  FROM message_nodes WHERE session_id = ? AND node_id IN (
    SELECT main_chain_id FROM sessions WHERE id = ?
    UNION SELECT chain_node_id FROM subagent_heads WHERE session_id = ?)`;

const BEFORE_AN_ANSWER = new Set(['user', 'tool', 'system']);

const turnEnded = ({role, source, finish, failure}) => {
  // An answer, or the person's stop of one or of a tool.
  if (finish === 'stop' || source === 'response_interrupted' || failure === 'Canceled') return true;
  return finish === 'tool_calls' || BEFORE_AN_ANSWER.has(role) ? false : undefined;
};

/**
 * Whether a session's turn has ended, and its agents' theirs; undefined where Devin has no record of it, or
 * one in a form unknown here. An agent in a turn that the person stops stands still until the session's
 * next one, and nothing tells it from one at work, so it counts as that.
 */
export const isIdle = (id, env) => {
  const last = devinRows(env, LAST, id, id, id);
  return last.length === 0 ? undefined : allEnded(last.map(turnEnded));
};

// ── the person's own setup ──────────────────────────────────────────────

const configDirOf = env =>
  process.platform === 'win32'
    ? join(env.APPDATA, 'devin')
    : join(homeFolderOf(env), '.config', 'devin');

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
    ['~/.claude/CLAUDE.md', join(homeFolderOf(env), '.claude', 'CLAUDE.md')],
    ['~/.devin/global_rules.md', join(homeFolderOf(env), '.devin', 'global_rules.md')],
    ...markdownIn(join(homeFolderOf(env), '.devin', 'rules'), '~/.devin/rules/'),
    ...['AGENTS.md', 'AGENTS.local.md', 'AGENT.md', 'CLAUDE.md', '.windsurfrules'].map(name => [
      name,
      join(top, name)
    ]),
    // The first stands in for the second.
    ...['.devin/global_rules.md', '.windsurf/global_rules.md']
      .map(name => [name, join(top, name)])
      .filter(([, path]) => existsSync(path))
      .slice(0, 1),
    ...markdownIn(join(top, '.devin', 'rules'), '.devin/rules/'),
    ...markdownIn(join(top, '.windsurf', 'rules'), '.windsurf/rules/'),
    ...markdownIn(join(top, '.cursor', 'rules'), '.cursor/rules/', {ends: ['.md', '.mdc']})
  ]
};

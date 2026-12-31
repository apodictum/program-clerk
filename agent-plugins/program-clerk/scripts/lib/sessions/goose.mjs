// The Goose CLI's sessions (`goose-home.mjs`). Goose hides from the person every message that it adds
// itself, and notes in a session that its terminal opened it. The session after a `/new` or a `/clear`
// has no such note, and neither has a headless run (`goose run`): there the history of the terminal's
// prompt, the last 100 entries, says what was typed. Its Desktop app and its other clients keep theirs
// in the same database under types of their own.

import {join} from 'node:path';
import {readText, sessionOf} from '../common.mjs';
import {gooseFile, gooseRows} from '../goose-home.mjs';
import {homeFolderOf} from '../home-folder.mjs';
import {jsonOf} from '../call.mjs';
import {hasSqlite} from '../sqlite.mjs';
import {isInside} from './inside.mjs';

// ── a person's words ────────────────────────────────────────────────────

const sessionsFor = (tops, env) =>
  gooseRows(
    env,
    "SELECT id, working_dir AS directory, unixepoch(updated_at) AS updated FROM sessions WHERE session_type = 'user'"
  )
    .filter(({directory}) => isInside(directory, tops))
    // Goose keeps whole seconds, and its last message came within one.
    .map(({id, updated}) => ({id, changed: updated * 1000 + 999}));

const MESSAGES = `SELECT role, created_timestamp AS at,
    json_extract(metadata_json, '$.operations.entry_hook.session_start') AS opens,
    (SELECT group_concat(json_extract(value, '$.text'), char(10)) FROM json_each(content_json)
      WHERE json_extract(value, '$.type') = 'text') AS text
  FROM messages
  WHERE session_id = ? AND (opens OR coalesce(json_extract(metadata_json, '$.userVisible'), 1))
  ORDER BY created_timestamp, id`;

// A line break in an entry, and a backslash, are escaped.
const historyOf = env =>
  new Set(
    readText(gooseFile('state', 'history.txt', env))
      .split(/\r?\n/)
      .map(line => line.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c)).trim())
      .filter(Boolean)
  );

// A `!` command, and what Goose writes for a `/skills` one.
const NOT_WORDS = /^\s*!|^Use the load_skill tool to load the following skills: /;

const linesOf = (id, env) => {
  const history = historyOf(env);
  let opened = false;
  return gooseRows(env, MESSAGES, id).flatMap(({role, at, opens, text}) => {
    if (opens) opened = true;
    if (opens || text === null) return [];
    if (role === 'assistant') return [{replied: text}];
    // One added by `goose run --resume` has no other mark.
    const unsure = !history.has(text.trim());
    if (NOT_WORDS.test(text) || (!opened && unsure)) return [];
    return [{at: new Date(at * 1000).toISOString(), said: text, unsure}];
  });
};

const read = ({id}, _, env) => {
  const lines = linesOf(id, env);
  return lines.some(line => 'said' in line) ? lines : null;
};

// ── models and tokens ───────────────────────────────────────────────────

const LAST_MODEL = `SELECT json_extract(metadata_json, '$.inference.requestedModel') AS model,
    created_timestamp AS at
  FROM messages WHERE session_id = ? AND role = 'assistant' AND model IS NOT NULL
  ORDER BY created_timestamp DESC, id DESC LIMIT 1`;

const lastModelOf = env => {
  const [last] = gooseRows(env, LAST_MODEL, sessionOf(env));
  return last ? {model: last.model, at: new Date(last.at * 1000).toISOString()} : null;
};

// The input counts what came from the cache and what went into it. A row with no model carries over
// what an earlier version of Goose had counted.
const USAGE = `WITH RECURSIVE family(id) AS (
    SELECT id FROM sessions WHERE id = ?
    UNION SELECT s.id FROM sessions s JOIN family f ON s.parent_session_id = f.id
  )
  SELECT iif(session_id = ?, 'session', 'agents') AS who, model, count(*) AS calls,
    total(input_tokens) AS input, total(cache_write_tokens) AS cacheWrite,
    total(cache_read_tokens) AS cacheRead, total(output_tokens) AS output,
    count(DISTINCT session_id) AS agents
  FROM usage_ledger WHERE session_id IN family AND created_timestamp >= ? AND model IS NOT NULL
  GROUP BY who, model ORDER BY who DESC, min(id)`;

const usageSince = (since, env) => {
  const session = sessionOf(env);
  if (gooseRows(env, 'SELECT 1 FROM sessions WHERE id = ?', session).length === 0) return null;
  const from = Math.floor((Date.parse(since) || 0) / 1000);
  return gooseRows(env, USAGE, session, session, from).map(({agents, ...row}) =>
    row.who === 'agents' ? {...row, agents} : row
  );
};

// ── whether a session is at work ────────────────────────────────────────

// The last message that the person or the model sees: a note of Goose's own follows each call.
const LAST = `SELECT role, content_json AS content,
    json_extract(metadata_json, '$.operations.foreground_subagent.cancelled') AS cancelled
  FROM sessions LEFT JOIN messages ON messages.id = (
    SELECT max(id) FROM messages WHERE session_id = sessions.id
      AND (coalesce(json_extract(metadata_json, '$.userVisible'), 1)
        OR coalesce(json_extract(metadata_json, '$.agentVisible'), 1)))
  WHERE sessions.id = ?`;

// What Goose gives for a tool's result when the person stops it.
const STOPPED = 'Tool call was interrupted before completing';

/**
 * Whether a session's turn has ended, its agents' within it; undefined where Goose has no record of it, or
 * one in a form unknown here. Goose notes nothing when the person stops it while its model thinks, so that
 * turn counts as at work until the next one ends.
 */
export const isIdle = (id, env) => {
  const [last] = gooseRows(env, LAST, id);
  if (last === undefined) return undefined;
  // Nobody typed in it yet.
  if (last.role === null || last.cancelled) return true;
  const parts = jsonOf(last.content) ?? [];
  if (last.role === 'user')
    return parts.some(({toolResult}) => toolResult?.value?.content?.[0]?.text === STOPPED);
  if (last.role !== 'assistant') return undefined;
  if (parts.some(({type}) => /tool|action/i.test(type))) return false;
  return parts.some(({type}) => type === 'text') ? true : undefined;
};

// ── the person's own setup ──────────────────────────────────────────────

const OWN_MODEL = /^GOOSE_SUBAGENT_MODEL:\s*["']?([^\s"'#]+)/m;

export const sessions = {
  name: 'Goose CLI',
  command: '/program-clerk:pc',
  lacks: () => (hasSqlite() ? '' : "Goose's sessions take Node.js 22.13 or later to read"),
  keeps: env =>
    !gooseRows(env, 'SELECT session_type AS type FROM sessions WHERE id = ?', sessionOf(env)).some(
      ({type}) => type !== 'user'
    ),
  sessionsFor,
  read,
  isPersons: (session, tops, env) => read(session, tops, env) !== null,
  marksPastes: false,
  lastModelOf,
  usageSince,
  agentsModel: "`GOOSE_SUBAGENT_MODEL` in Goose's config.yaml",
  agentsModelOf: env =>
    env.GOOSE_SUBAGENT_MODEL ||
    (OWN_MODEL.exec(readText(gooseFile('config', 'config.yaml', env)))?.[1] ?? ''),
  agentModelOf: model => model,
  noModelInCall: env =>
    env.GOOSE_SUBAGENT_MODEL
      ? 'Goose takes the model in your environment, GOOSE_SUBAGENT_MODEL, over one named for a run: change it there, or leave --model out'
      : '',
  sweepLead: '',
  ruleFiles: (top, env) => [
    ['~/.config/goose/.goosehints', gooseFile('config', '.goosehints', env)],
    ['~/.config/goose/AGENTS.md', gooseFile('config', 'AGENTS.md', env)],
    ['~/.agents/AGENTS.md', join(homeFolderOf(env), '.agents', 'AGENTS.md')],
    ...['.goosehints', 'AGENTS.md'].map(name => [name, join(top, name)])
  ]
};

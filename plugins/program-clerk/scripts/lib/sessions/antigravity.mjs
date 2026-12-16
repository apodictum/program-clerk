// Antigravity CLI's sessions: a folder a conversation, an agent's among them, with its log in it. A run
// with no one there (`agy -p`) leaves the rows a person's leaves, and the history of the terminal's
// prompt alone says what was typed, when, and where. Its App and its IDE keep theirs in other folders.

import {existsSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {cliFolderOf} from '../agy-home.mjs';
import {SESSION_ID, sessionOf} from '../common.mjs';
import {openSqlite} from '../sqlite.mjs';
import {isInside} from './inside.mjs';
import {filed, rowsOf} from './rows.mjs';

// The folder Antigravity itself takes for the person's.
const homeOf = env => env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || homedir();

// The other log beside it cuts a long message.
const LOG = join('.system_generated', 'logs', 'transcript_full.jsonl');

const folderOf = (id, env) => join(cliFolderOf(homeOf(env)), 'brain', id);
const fileOf = (id, env) => join(folderOf(id, env), LOG);

// ── a person's words ────────────────────────────────────────────────────

// A row with a `type` is a command of the CLI's own or of the shell. The first one of a conversation
// stands twice, once with no id.
const typedIn = (cli, tops, wanted = /"conversationId"/) =>
  rowsOf(join(cli, 'history.jsonl'), wanted).filter(
    ({type, conversationId, workspace}) =>
      !type && SESSION_ID.test(conversationId) && isInside(workspace, tops)
  );

const sessionsFor = (tops, env) =>
  [...new Set(typedIn(cliFolderOf(homeOf(env)), tops).map(row => row.conversationId))]
    .map(id => ({id, file: fileOf(id, env)}))
    .filter(({file}) => existsSync(file))
    .map(filed);

const REQUEST =
  /^<USER_REQUEST>\r?\n([\s\S]*?)\r?\n<\/USER_REQUEST>(?:\r?\n<ADDITIONAL_METADATA>|\s*$)/;
const SECOND = 1000;

/**
 * A log's rows as lines, with the times (`sent`) a person sent something. A row is theirs when they sent
 * something since the row before it: its text differs from what was typed, as several messages sent while
 * the agent works make one row. A row's time is cut to the second.
 */
export const linesOf = (rows, sent) => {
  let before = 0;
  return rows.flatMap(({source, type, created_at: created, content}) => {
    if (type === 'PLANNER_RESPONSE') return [{replied: String(content ?? '')}];
    if (type !== 'USER_INPUT' || source !== 'USER_EXPLICIT') return [];
    const from = before;
    const at = Date.parse(created);
    before = at + SECOND;
    if (!sent.some(time => time >= from && time < before)) return [];
    return [{at: new Date(at).toISOString(), said: REQUEST.exec(content)?.[1] ?? ''}];
  });
};

const read = ({file}, tops) => {
  const folder = join(dirname(file), '..', '..');
  const id = basename(folder);
  const sent = typedIn(join(folder, '..', '..'), tops, new RegExp(id))
    .filter(row => row.conversationId === id)
    .map(row => row.timestamp);
  const lines = linesOf(rowsOf(file, /"type":"(?:USER_INPUT|PLANNER_RESPONSE)"/), sent);
  return lines.some(line => 'said' in line) ? lines : null;
};

// ── models and tokens ───────────────────────────────────────────────────

const nameOf = model => model.split('/').at(-1);

const lastModelOf = env => {
  const last = rowsOf(fileOf(sessionOf(env), env), /"type":"PLANNER_RESPONSE"/).findLast(
    ({model}) => typeof model === 'string' && model
  );
  return last === undefined ? null : {model: nameOf(last.model), at: last.created_at};
};

const STARTED = /^Created the following subagent/m;
const AGENT = /"conversationId":\s*"([\w-]+)"/g;

const usageSince = (since, env) => {
  const session = sessionOf(env);
  if (!existsSync(fileOf(session, env))) return null;
  const totals = new Map();
  const met = new Set();
  const add = id => {
    if (met.has(id)) return;
    met.add(id);
    const who = id === session ? 'session' : 'agents';
    const used = new Set();
    for (const row of rowsOf(
      fileOf(id, env),
      /"type":"PLANNER_RESPONSE"|Created the following subagent/
    )) {
      const content = String(row.content ?? '');
      if (row.type === 'GENERIC' && STARTED.test(content))
        for (const [, agent] of content.matchAll(AGENT)) add(agent);
      if (row.type !== 'PLANNER_RESPONSE' || !row.model || row.created_at < since) continue;
      const model = nameOf(row.model);
      const key = who + '\t' + model;
      const zero = {who, model, calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0};
      const total = totals.get(key) ?? zero;
      totals.set(key, total);
      used.add(total);
      const cached = row.cache_read_tokens ?? 0;
      ++total.calls;
      total.input += (row.input_tokens ?? 0) + cached;
      total.cacheRead += cached;
      total.output += row.output_tokens ?? 0;
    }
    if (who === 'agents') for (const total of used) total.agents = (total.agents ?? 0) + 1;
  };
  add(session);
  return [...totals.values()];
};

// ── whether it is at work ───────────────────────────────────────────────

const RUNS = `WITH RECURSIVE ours(id) AS (
    VALUES (?)
    UNION SELECT conversation_id FROM conversation_summaries JOIN ours ON parent_conversation_id = id
  )
  SELECT status FROM conversation_summaries WHERE conversation_id IN ours`;

/**
 * Whether a conversation's turn has ended, and its agents' theirs, by the CLI's index, which is up to a
 * second late; undefined with no row of it. The log says nothing of a turn stopped while the model
 * thinks, and the index's `not_fully_idle` is set while a command left in the background runs, such as a
 * server.
 */
export const isIdle = (id, env) => {
  const db = openSqlite(join(cliFolderOf(homeOf(env)), 'conversation_summaries.db'));
  if (db === null) return undefined;
  try {
    const runs = db.prepare(RUNS).all(id);
    if (runs.length === 0) return undefined;
    return runs.every(({status}) => status === 'CASCADE_RUN_STATUS_IDLE');
  } catch {
    return undefined;
  } finally {
    db.close();
  }
};

// ── the person's own setup ──────────────────────────────────────────────

const RULES = ['AGENTS.md', 'GEMINI.md'];

const rulesIn = (folder, name) => {
  let files = [];
  try {
    files = readdirSync(join(folder, 'rules')).filter(file => file.endsWith('.md'));
  } catch {
    // none there
  }
  return [...RULES, ...files.toSorted().map(file => `rules/${file}`)].map(file => [
    `${name}${file}`,
    join(folder, file)
  ]);
};

export const sessions = {
  name: 'Antigravity CLI',
  command: '/program-clerk:pc',
  keeps: env => existsSync(folderOf(sessionOf(env), env)),
  sessionsFor,
  read,
  // `sessionsFor` names no other.
  isPersons: () => true,
  marksPastes: false,
  lastModelOf,
  usageSince,
  agentsModel: '',
  agentsModelOf: () => '',
  // The call names a tier, or this.
  agentModelOf: () => 'inherit',
  sweepLead: '',
  ruleFiles: (top, env) => {
    const gemini = join(homeOf(env), '.gemini');
    return [
      ...RULES.map(file => [`~/.gemini/${file}`, join(gemini, file)]),
      ...rulesIn(join(gemini, 'config'), '~/.gemini/config/'),
      ...RULES.map(file => [file, join(top, file)]),
      ...rulesIn(join(top, '.agents'), '.agents/')
    ];
  }
};

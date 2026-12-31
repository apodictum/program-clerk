// OpenCode's sessions, of both its versions (`opencode-home.mjs`). A message of version 1 is a row with its
// text in parts, where OpenCode marks what it adds itself as synthetic; version 2 has a type for each.

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {readText, sessionOf} from '../common.mjs';
import {homeFolderOf} from '../home-folder.mjs';
import {jsonOf} from '../call.mjs';
import {SESSIONS, fromDatabases} from '../opencode-home.mjs';
import {historyOf, lineIn} from '../opencode-typed.mjs';
import {hasSqlite} from '../sqlite.mjs';
import {isInside} from './inside.mjs';

const listOf = value => (Array.isArray(value) ? value : []);

// ── a person's words ────────────────────────────────────────────────────

// `opencode run` has nobody to answer, so version 1 starts its session with no questions allowed. What a
// run adds to a session a person opened, or to a fork, has no mark there.
const isHeadless = ({permission}) =>
  listOf(jsonOf(permission)).some(
    rule => rule?.permission === 'question' && rule.pattern === '*' && rule.action === 'deny'
  );

const OPENED = version =>
  `SELECT id, directory, permission, time_created AS created, time_updated AS changed
   FROM ${SESSIONS[version]} WHERE parent_id IS NULL`;

const sessionsFor = (tops, env) => {
  const found = new Map();
  for (const {version, ...session} of fromDatabases(env, rows =>
    [1, 2].flatMap(version => rows(version, OPENED(version)).map(row => ({...row, version})))
  )) {
    if (!isInside(session.directory, tops)) continue;
    const {id, created, changed} = session;
    const known = found.get(id) ?? {id, created, changed, headless: false};
    known.changed = Math.max(known.changed, changed);
    if (version === 1) known.headless = isHeadless(session);
    found.set(id, known);
  }
  return [...found.values()];
};

// The plugin's own commands, in a session from before the glue noted what was typed: a person's words come
// after the line that names the skill.
const COMMAND = /^Load Program Clerk's `[\w-]+` skill with the skill tool, and follow it\.\s*/;

const textIn = parts =>
  parts
    .filter(part => part?.type === 'text' && !part.synthetic && !part.ignored)
    .map(part => String(part.text ?? ''))
    .join('\n');

// Only the parts that hold text: a tool's output can be as long as a file.
const MESSAGES = {
  1: `SELECT m.id, m.data, (
        SELECT json_group_array(json(p.data)) FROM (
          SELECT data FROM part WHERE message_id = m.id AND json_extract(data, '$.type') = 'text' ORDER BY id
        ) p
      ) AS parts
      FROM message m WHERE m.session_id = ? ORDER BY m.time_created, m.id`,
  2: `SELECT m.id, m.type, m.data, (
        SELECT json_group_array(json(p.data)) FROM (
          SELECT data FROM session_part WHERE message_id = m.id AND type = 'text' ORDER BY ordinal
        ) p
      ) AS parts
      FROM session_message m
      WHERE m.session_id = ? AND m.type IN ('user', 'assistant') ORDER BY m.seq`
};

// Of version 2, only a message from a terminal's or an app's prompt has a list of agents, empty or not.
const typedOf = {
  1: ({data, parts}, headless) =>
    data.role === 'user' && !headless
      ? {text: textIn(parts), line: parts.map(part => lineIn(part?.metadata)).find(Boolean)}
      : null,
  2: ({type, data}) =>
    type === 'user' && Array.isArray(data.agents)
      ? {text: String(data.text), line: lineIn(data.metadata)}
      : null
};
const wordsOf = ({text, line}) =>
  line === undefined ? text.replace(COMMAND, '') : line.replace(/^\/\S+\s*/, '');
const repliedOf = {
  1: ({data, parts}) => (data.role === 'assistant' ? textIn(parts) : null),
  2: ({type, data, parts}) =>
    type === 'assistant' ? textIn(parts.length ? parts : listOf(data.content)) : null
};

const read = ({id, created, headless}, env) => {
  const history = new Set(historyOf(env));
  const met = new Set();
  const lines = fromDatabases(env, rows =>
    [1, 2].flatMap(version =>
      rows(version, MESSAGES[version], id)
        .map(row => ({
          ...row,
          version,
          data: jsonOf(row.data) ?? {},
          parts: listOf(jsonOf(row.parts))
        }))
        // Version 2's copy of a message of version 1.
        .filter(row => !met.has(row.id) && met.add(row.id))
    )
  )
    // A fork opens with copies of its parent's messages, their times kept.
    .filter(({data}) => data.time?.created >= created)
    .toSorted((a, b) => a.data.time.created - b.data.time.created)
    .flatMap(row => {
      const typed = typedOf[row.version](row, headless);
      const at = new Date(row.data.time.created).toISOString();
      if (typed !== null) {
        const {text, line = text} = typed;
        // A message that a run added to version 1's has no other mark.
        const unsure = row.version === 1 && history.size > 0 && !history.has(line.trim());
        return text.trim() ? [{at, said: wordsOf(typed), unsure}] : [];
      }
      const replied = repliedOf[row.version](row);
      return replied === null ? [] : [{replied}];
    });
  return lines.some(line => 'said' in line) ? lines : null;
};

const TYPED = {
  1: `SELECT 1 FROM message m JOIN part p ON p.message_id = m.id
      WHERE m.session_id = ? AND json_extract(m.data, '$.role') = 'user'
        AND json_extract(p.data, '$.type') = 'text' AND json_extract(p.data, '$.synthetic') IS NULL
      LIMIT 1`,
  2: `SELECT 1 FROM session_message
      WHERE session_id = ? AND type = 'user' AND json_type(data, '$.agents') = 'array' LIMIT 1`
};

const isPersons = ({id, headless}, env) =>
  fromDatabases(env, rows => [...(headless ? [] : rows(1, TYPED[1], id)), ...rows(2, TYPED[2], id)])
    .length > 0;

// ── models and tokens ───────────────────────────────────────────────────

const FAMILY = version => `WITH RECURSIVE family(id) AS (
    SELECT id FROM ${SESSIONS[version]} WHERE id = ?
    UNION SELECT s.id FROM ${SESSIONS[version]} s JOIN family f ON s.parent_id = f.id
  )`;
const ANSWERS = {
  1: `${FAMILY(1)} SELECT m.session_id AS session, m.id, m.data FROM message m JOIN family f ON m.session_id = f.id
      WHERE json_extract(m.data, '$.role') = 'assistant' ORDER BY m.time_created, m.id`,
  2: `${FAMILY(2)} SELECT m.session_id AS session, m.id, m.data FROM session_message m JOIN family f ON m.session_id = f.id
      WHERE m.type IN ('assistant', 'compaction') ORDER BY m.time_created, m.id`
};

const nameOf = {
  1: ({providerID, modelID}) => (modelID ? `${providerID}/${modelID}` : ''),
  2: ({model}) => (model?.id ? `${model.providerID}/${model.id}` : '')
};

/** The answers of the session a script runs in and of its agents, each once, in the order given. */
const answersOf = env => {
  const session = sessionOf(env);
  const met = new Set();
  return fromDatabases(env, rows =>
    [1, 2].flatMap(version =>
      rows(version, ANSWERS[version], session)
        .filter(({id}) => !met.has(id) && met.add(id))
        .map(row => {
          const data = jsonOf(row.data) ?? {};
          const at = new Date(data.time?.created ?? 0).toISOString();
          return {session: row.session, at, model: nameOf[version](data), tokens: data.tokens};
        })
    )
  );
};

const lastModelOf = env => {
  const session = sessionOf(env);
  const last = answersOf(env).findLast(answer => answer.session === session && answer.model);
  return last === undefined ? null : {model: last.model, at: last.at};
};

const usageSince = (since, env) => {
  const session = sessionOf(env);
  const answers = answersOf(env);
  if (answers.length === 0) return null;
  const totals = new Map();
  for (const {session: own, at, model, tokens} of answers) {
    if (at < since || !tokens) continue;
    const who = own === session ? 'session' : 'agents';
    const key = who + '\t' + model;
    const zero = {who, model, calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0};
    const total = totals.get(key) ?? {row: zero, agents: new Set()};
    totals.set(key, total);
    const {row, agents} = total;
    const {read = 0, write = 0} = tokens.cache ?? {};
    ++row.calls;
    row.input += (tokens.input ?? 0) + read + write;
    row.cacheRead += read;
    row.cacheWrite += write;
    row.output += (tokens.output ?? 0) + (tokens.reasoning ?? 0);
    if (who === 'agents') row.agents = agents.add(own).size;
  }
  return [...totals.values()].map(({row}) => row);
};

// ── the person's own setup ──────────────────────────────────────────────

const configDirOf = env =>
  join(env.XDG_CONFIG_HOME || join(homeFolderOf(env), '.config'), 'opencode');

// OpenCode takes comments and a trailing comma in both of its files.
const plainJson = text =>
  text
    .replace(/("(?:[^"\\]|\\.)*")|\/\/.*|\/\*[\s\S]*?\*\//g, '$1')
    .replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, '$1');

const ownModelOf = (env, job) => {
  const name = `program-clerk:${job}`;
  for (const file of ['opencode.jsonc', 'opencode.json']) {
    const config = jsonOf(plainJson(readText(join(configDirOf(env), file))));
    const model = config?.agent?.[name]?.model ?? config?.agents?.[name]?.model;
    if (typeof model === 'string') return model;
  }
  return '';
};

/** Whether the session a script runs in is one of version 1, which has no row in version 2's table. */
const isFirst = env =>
  fromDatabases(env, rows => rows(2, 'SELECT 1 FROM session_v2 WHERE id = ?', sessionOf(env)))
    .length === 0;

export const sessions = {
  name: 'OpenCode',
  command: '/pc',
  lacks: () => (hasSqlite() ? '' : "OpenCode's sessions take Node.js 22.13 or later to read"),
  sessionsFor,
  read: (session, _, env) => read(session, env),
  isPersons: (session, _, env) => isPersons(session, env),
  marksPastes: false,
  lastModelOf,
  usageSince,
  agentsModel: "the agent's `model` in opencode.json",
  agentsModelOf: ownModelOf,
  agentModelOf: model => model,
  noModelInCall: env =>
    isFirst(env)
      ? "OpenCode 1 takes no model for one run: set it as the agent's own, as the README's section on the agents' model shows"
      : '',
  sweepLead: '',
  // `CLAUDE.md` stands in for an `AGENTS.md` that is missing.
  ruleFiles: (top, env) =>
    [
      [
        ['~/.config/opencode/AGENTS.md', join(configDirOf(env), 'AGENTS.md')],
        ['~/.claude/CLAUDE.md', join(homeFolderOf(env), '.claude', 'CLAUDE.md')]
      ],
      ['AGENTS.md', 'CLAUDE.md'].map(name => [name, join(top, name)])
    ].flatMap(files => files.filter(([, path]) => existsSync(path)).slice(0, 1))
};

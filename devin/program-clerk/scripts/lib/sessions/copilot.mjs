// Copilot CLI's sessions: a folder a session, with its log in it, an agent's rows among the session's.
// GitHub publishes the rows in github/copilot-sdk, `nodejs/src/generated/session-events.ts`.

import {existsSync, readdirSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {readText, sessionOf} from '../common.mjs';
import {copilotHomeOf, sessionsDirOf, typedIn} from '../copilot-home.mjs';
import {jsonOf} from '../call.mjs';
import {isInside} from './inside.mjs';
import {markdownIn} from './markdown-in.mjs';
import {filed, headOf, rowsIn, rowsOf} from './rows.mjs';

const fileOf = (id, env) => join(sessionsDirOf(env), id, 'events.jsonl');

const sessionsFor = (_, env) => {
  let names;
  try {
    names = readdirSync(sessionsDirOf(env));
  } catch {
    return [];
  }
  return names
    .map(id => ({id, file: fileOf(id, env)}))
    .filter(({file}) => existsSync(file))
    .map(filed);
};

const valueIn = (yaml, name) => {
  const value = new RegExp(`^${name}: (.*)$`, 'm').exec(yaml)?.[1].trim() ?? '';
  if (value.startsWith('"')) return jsonOf(value) ?? '';
  return value.startsWith("'") ? value.slice(1, -1).replaceAll("''", "'") : value;
};

const aboutOf = file => {
  const yaml = readText(join(dirname(file), 'workspace.yaml'));
  return {cwd: valueIn(yaml, 'cwd'), created: valueIn(yaml, 'created_at')};
};

// A long log goes on in a new file, which names the one before it and opens with copies of its rows.
const journalOf = (file, wanted) => {
  const parts = [];
  const read = new Set();
  for (let path = file; path && !read.has(path);) {
    read.add(path);
    const rows = rowsOf(path, wanted);
    parts.unshift(rows.filter(row => !row.checkpoint));
    const link = rows.find(row => row.type === 'session.journal_link')?.data?.previousFile;
    path = typeof link === 'string' ? join(dirname(file), basename(link)) : '';
  }
  return parts.flat();
};

// ── a person's words ────────────────────────────────────────────────────

const TALK =
  /"type":"(?:user\.message|assistant\.message|system\.message|session\.(?:resume|journal_link))"/;

export const linesOf = rows => {
  const typed = new Set(typedIn(rows));
  return rows.flatMap(row => {
    const text = String(row.data?.content ?? '');
    if (typed.has(row)) return [{at: row.timestamp, said: text}];
    return row.type === 'assistant.message' && !row.agentId ? [{replied: text}] : [];
  });
};

const read = ({file}, tops) => {
  const {cwd, created} = aboutOf(file);
  if (!isInside(cwd, tops)) return null;
  // A fork opens with its parent's rows, their times included.
  const lines = linesOf(journalOf(file, TALK).filter(({timestamp}) => timestamp >= created));
  return lines.some(line => 'said' in line) ? lines : null;
};

const isPersons = ({file}, tops) =>
  isInside(aboutOf(file).cwd, tops) && typedIn(rowsIn(headOf(file), TALK)).length > 0;

// ── models and tokens ───────────────────────────────────────────────────

const lastModelOf = env => {
  const last = journalOf(
    fileOf(sessionOf(env), env),
    /"type":"session\.(?:model_change|journal_link)"/
  ).findLast(({agentId, data}) => !agentId && typeof data?.newModel === 'string');
  return last === undefined ? null : {model: last.data.newModel, at: last.timestamp};
};

const usageSince = (since, env) => {
  const file = fileOf(sessionOf(env), env);
  if (!existsSync(file)) return null;
  const totals = new Map();
  const seen = new Set();
  for (const {type, agentId, timestamp, data} of journalOf(
    file,
    /"type":"session\.(?:usage_record|journal_link)"/
  )) {
    if (type !== 'session.usage_record' || timestamp < since) continue;
    const {model, accounting = {}, ...used} = data?.usage ?? {};
    const call = accounting.sourceSessionId + '\t' + accounting.sequence;
    if (seen.has(call)) continue;
    seen.add(call);
    const who = agentId ? 'agents' : 'session';
    const key = who + '\t' + model;
    if (!totals.has(key))
      totals.set(key, {
        row: {who, model, calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0},
        agents: new Set()
      });
    const {row, agents} = totals.get(key);
    ++row.calls;
    row.input += used.inputTokens ?? 0;
    row.cacheWrite += used.cacheWriteTokens ?? 0;
    row.cacheRead += used.cacheReadTokens ?? 0;
    row.output += used.outputTokens ?? 0;
    if (agentId) row.agents = agents.add(agentId).size;
  }
  return [...totals.values()].map(({row}) => row);
};

// ── whether it is at work ───────────────────────────────────────────────

const WORK =
  /"type":"(?:user\.message|assistant\.turn_(?:start|end)|abort|subagent\.(?:started|completed|failed)|session\.journal_link)"/;
const ENDS = new Set(['assistant.turn_end', 'abort']);

/** Whether a session's turn has ended, and its agents' theirs; undefined with no log of it. */
export const isIdle = (id, env) => {
  const rows = journalOf(fileOf(id, env), WORK);
  const last = rows.findLast(({type, agentId}) => !agentId && type !== 'session.journal_link');
  if (last === undefined) return undefined;
  const agents = new Map();
  for (const {type, agentId} of rows)
    if (agentId && type.startsWith('subagent.')) agents.set(agentId, type);
  return ENDS.has(last.type) && ![...agents.values()].includes('subagent.started');
};

// ── the person's own setup ──────────────────────────────────────────────

const ownModelOf = (env, job) => {
  const text = readText(join(copilotHomeOf(env), 'settings.json')).replace(/^\s*\/\/.*$/gm, '');
  const model = jsonOf(text)?.subagents?.agents?.[`program-clerk:${job}`]?.model;
  return typeof model === 'string' ? model : '';
};

const modularIn = (folder, name) =>
  markdownIn(join(folder, 'instructions'), `${name}instructions/`, {
    deep: true,
    ends: ['.instructions.md']
  });

export const sessions = {
  name: 'Copilot',
  command: '/program-clerk:pc',
  sessionsFor,
  read,
  isPersons,
  marksPastes: false,
  lastModelOf,
  usageSince,
  agentsModel: "the agent's model in `/subagents`",
  agentsModelOf: ownModelOf,
  agentModelOf: model => model,
  sweepLead: '',
  ruleFiles: (top, env) => [
    ['~/.copilot/copilot-instructions.md', join(copilotHomeOf(env), 'copilot-instructions.md')],
    ...modularIn(copilotHomeOf(env), '~/.copilot/'),
    ['.github/copilot-instructions.md', join(top, '.github', 'copilot-instructions.md')],
    ...modularIn(join(top, '.github'), '.github/'),
    ...['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', 'GEMINI.md'].map(name => [
      name,
      join(top, name)
    ])
  ]
};

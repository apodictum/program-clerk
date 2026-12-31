// Codex's sessions: a rollout a thread, under the day it started or among the archived ones. An agent's
// is a rollout of its own, which names the session it works for. OpenAI calls the format unstable: an
// older rollout holds a person's words as `user_message`, a newer one as a completed `UserMessage`.

import {closeSync, openSync, readSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {readText, sessionOf} from '../common.mjs';
import {homeFolderOf} from '../home-folder.mjs';
import {jsonOf} from '../call.mjs';
import {isInside} from './inside.mjs';
import {allEnded, filed, lastEnded, rowsOf} from './rows.mjs';

const ROLLOUT = /^rollout-.*-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/;
const HEAD_STEP = 65_536;
// The first line holds the session's whole instructions.
const HEAD_MAX = 4 * 1024 * 1024;
// What its editors put before the person's words.
const REQUEST = '## My request for Codex:';
// A fork holds its parent's rows again, all stamped as it began.
const FORK_MS = 1000;

const homeOf = env => env.CODEX_HOME || join(homeFolderOf(env), '.codex');

// By a setting that is off as Codex comes, a rollout is compressed a week after its last change.
const COMPRESSED = /^rollout-.*-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl\.zst$/;

const filesOf = (form, env) =>
  ['sessions', 'archived_sessions'].flatMap(folder => {
    const root = join(homeOf(env), folder);
    let names;
    try {
      names = readdirSync(root, {recursive: true}).map(String);
    } catch {
      return [];
    }
    return names.flatMap(name => {
      const id = form.exec(name.replace(/\\/g, '/').split('/').pop())?.[1];
      return id ? [{id, file: join(root, name)}] : [];
    });
  });

const filesFor = (_, env) => filesOf(ROLLOUT, env);

// The session's own description, from its first line alone: most rollouts are another folder's.
const metaOf = file => {
  const fd = openSync(file, 'r');
  try {
    let head = Buffer.alloc(0);
    while (head.length < HEAD_MAX) {
      const step = Buffer.alloc(HEAD_STEP);
      const size = readSync(fd, step, 0, HEAD_STEP, head.length);
      head = Buffer.concat([head, step.subarray(0, size)]);
      const end = head.indexOf(10);
      if (end < 0 && size > 0) continue;
      const row = jsonOf(head.subarray(0, end < 0 ? head.length : end).toString('utf8'));
      return row?.type === 'session_meta' ? (row.payload ?? null) : null;
    }
    return null;
  } finally {
    closeSync(fd);
  }
};

// ── a person's words ────────────────────────────────────────────────────

const textOf = content =>
  (Array.isArray(content) ? content : [])
    .map(part => part?.text)
    .filter(text => typeof text === 'string')
    .join('\n');

const asked = text => {
  const at = text.indexOf(REQUEST);
  return at < 0 ? text : text.slice(at + REQUEST.length);
};

// A message's id says who made it: Codex's terminal and its editor extension give a typed one a random
// UUID, and `codex queue`, by which another agent can send one, a UUID that holds the time. A program's
// `codex exec resume` gives none, and neither do some editors' clients.
const versionOf = id => /^[0-9a-f]{8}-[0-9a-f]{4}-(\d)/.exec(id)?.[1];
const TYPED = '4';
const QUEUED = '7';

const saidIn = (at, {client_id: id, content}) => {
  const version = versionOf(id);
  if (version === QUEUED) return [];
  return [{at, said: asked(textOf(content)), unsure: version !== TYPED}];
};

export const linesOf = rows =>
  rows.flatMap(({timestamp: at, type, payload}) => {
    if (type !== 'event_msg') return [];
    const {item, message} = payload ?? {};
    switch (payload?.type === 'item_completed' ? item?.type : payload?.type) {
      case 'UserMessage':
        return saidIn(at, item);
      case 'AgentMessage':
        return [{replied: textOf(item.content)}];
      case 'user_message':
        return [{at, said: asked(String(message ?? ''))}];
      case 'agent_message':
        return [{replied: String(message ?? '')}];
      default:
        return [];
    }
  });

// `exec` is a program's run, `mcp` another agent's, and an object names the agent Codex started.
const isTyped = source => typeof source === 'string' && source !== 'exec' && source !== 'mcp';

const isOf = (meta, tops) => meta !== null && isInside(meta.cwd, tops) && isTyped(meta.source);

const read = ({file}, tops) => {
  const meta = metaOf(file);
  if (!isOf(meta, tops)) return null;
  const copies = meta.forked_from_id && !meta.history_base;
  const from = copies ? Date.parse(meta.timestamp) + FORK_MS : 0;
  const rows = rowsOf(file, /"(?:UserMessage|AgentMessage|user_message|agent_message)"/);
  return linesOf(rows.filter(row => !(Date.parse(row.timestamp) < from)));
};

// ── models and tokens ───────────────────────────────────────────────────

const lastModelOf = env => {
  const session = sessionOf(env);
  const file = filesFor([], env).find(({id}) => id === session)?.file;
  if (file === undefined) return null;
  const rows = rowsOf(file, /"(?:turn_context|thread_settings_applied)"/);
  const modelIn = ({type, payload}) =>
    type === 'turn_context' ? payload?.model : payload?.thread_settings?.model;
  const last = rows.findLast(row => typeof modelIn(row) === 'string');
  return last === undefined ? null : {model: modelIn(last), at: last.timestamp};
};

// A row stands for one answer, and a resumed or forked rollout can hold it again.
const usageSince = (since, env) => {
  const session = sessionOf(env);
  const started = Date.parse(since);
  const own = filesFor([], env)
    .filter(({file}) => statSync(file).mtimeMs >= started)
    .filter(({file}) => metaOf(file)?.session_id === session);
  if (own.length === 0) return null;
  const totals = new Map();
  const seen = new Set();
  for (const {id, file} of own) {
    const who = id === session ? 'session' : 'agents';
    const used = new Set();
    for (const {timestamp, payload} of rowsOf(file, /"token_usage_record"/)) {
      const {response_id: answer, thread_id: thread, model, usage = {}} = payload ?? {};
      if (thread !== id || Date.parse(timestamp) < started || seen.has(answer)) continue;
      seen.add(answer);
      const key = who + '\t' + model;
      const zero = {who, model, calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0};
      const row = totals.get(key) ?? zero;
      totals.set(key, row);
      used.add(row);
      ++row.calls;
      row.input += usage.input_tokens ?? 0;
      row.cacheWrite += usage.cache_write_input_tokens ?? 0;
      row.cacheRead += usage.cached_input_tokens ?? 0;
      row.output += usage.output_tokens ?? 0;
    }
    if (who === 'agents') for (const row of used) row.agents = (row.agents ?? 0) + 1;
  }
  return [...totals.values()];
};

// ── whether it is at work ───────────────────────────────────────────────

const TURN = new Set(['task_started', 'task_complete', 'turn_aborted']);

/**
 * Whether a session's turn has ended, and its agents' theirs; undefined where a rollout of one is missing or
 * doesn't say.
 */
export const isIdle = (id, env) => {
  const files = new Map(filesFor([], env).map(({id, file}) => [id, file]));
  const turns = new Map();
  const read = id => {
    if (turns.has(id)) return;
    const wanted = /"type":"(?:task_started|task_complete|turn_aborted|SubAgentActivity)"/;
    const events = (files.has(id) ? rowsOf(files.get(id), wanted) : []).flatMap(
      ({type, payload}) => (type === 'event_msg' && payload ? [payload] : [])
    );
    const types = events.map(({type}) => type).filter(type => TURN.has(type));
    turns.set(id, lastEnded(types, 'task_started'));
    for (const {item} of events) if (item?.agent_thread_id) read(item.agent_thread_id);
  };
  read(id);
  return allEnded([...turns.values()]);
};

// ── the person's own setup ──────────────────────────────────────────────

const OWN_MODEL = /^(?!\s*#).*\bdefault_subagent_model\s*=\s*["']([^"']+)["']/m;

export const sessions = {
  name: 'Codex',
  command: '$program-clerk:pc',
  sessionsFor: (tops, env) => filesFor(tops, env).map(filed),
  compressed: env => filesOf(COMPRESSED, env).map(filed),
  read,
  isPersons: ({file}, tops) => isOf(metaOf(file), tops),
  marksPastes: false,
  lastModelOf,
  usageSince,
  agentsModel: '`default_subagent_model` under `[agents]` in config.toml',
  agentsModelOf: env => OWN_MODEL.exec(readText(join(homeOf(env), 'config.toml')))?.[1] ?? '',
  agentModelOf: model => model,
  sweepLead: '',
  ruleFiles: (top, env) => [
    ['~/.codex/AGENTS.md', join(homeOf(env), 'AGENTS.md')],
    ['AGENTS.md', join(top, 'AGENTS.md')]
  ]
};

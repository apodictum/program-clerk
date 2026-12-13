// What a stretch of a session cost in tokens, from the transcripts Claude Code keeps: the session's
// own, and one for each sub-agent it started. Another harness keeps none here, and gets no answer.

import {existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {SESSION_ID, projectsDirOf, readText, sessionOf} from './common.mjs';
import {jsonOf} from './http.mjs';

const namesIn = dir => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

// A call's rows, one for each block of its answer, repeat its usage: the last one stands for it.
const callsOf = (file, since) => {
  const calls = new Map();
  for (const line of readText(file).split(/\r?\n/)) {
    const entry = jsonOf(line);
    if (entry?.type === 'assistant' && entry.timestamp >= since && entry.message?.usage)
      calls.set(entry.message.id, entry.message);
  }
  return [...calls.values()];
};

// A session's transcript without its extension, beside which its agents' folder stands; null for none.
const sessionBaseOf = env => {
  const session = sessionOf(env);
  if (!SESSION_ID.test(session)) return null;
  const root = projectsDirOf(env);
  const project = namesIn(root).find(name => existsSync(join(root, name, `${session}.jsonl`)));
  return project === undefined ? null : join(root, project, session);
};

const SWITCHED = /^<local-command-stdout>Set model to `?([^`<]+)/;

const modelIn = row => {
  if (row?.isSidechain) return '';
  if (row?.type === 'user') return SWITCHED.exec(row.message?.content)?.[1] ?? '';
  const model = row?.type === 'assistant' ? row.message?.model : '';
  return typeof model === 'string' && model !== '<synthetic>' ? model : '';
};

/** `{model, at}` of the session's last reply or `/model`, whichever came later; null for neither. */
export const lastModelOf = (env = process.env) => {
  const base = sessionBaseOf(env);
  if (base === null) return null;
  const lines = readText(`${base}.jsonl`).split(/\r?\n/);
  for (const line of lines.reverse()) {
    if (!/"assistant"|Set model to/.test(line)) continue;
    const row = jsonOf(line);
    const model = modelIn(row);
    if (model) return {model, at: row.timestamp};
  }
  return null;
};

// `input` is all the calls read, `cacheWrite` and `cacheRead` the parts of it written to the cache
// and read from it. Null when this session keeps no transcript.
export const usageSince = (since, env = process.env) => {
  const base = sessionBaseOf(env);
  if (base === null) return null;

  const rows = new Map();
  const add = (who, model, usage) => {
    const key = who + '\t' + model;
    if (!rows.has(key))
      rows.set(key, {who, model, calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0});
    const row = rows.get(key);
    const write = usage.cache_creation_input_tokens ?? 0;
    const read = usage.cache_read_input_tokens ?? 0;
    ++row.calls;
    row.input += (usage.input_tokens ?? 0) + write + read;
    row.cacheWrite += write;
    row.cacheRead += read;
    row.output += usage.output_tokens ?? 0;
    return row;
  };
  // A call's own totals leave an advisor's tokens out: they are in its `iterations` alone.
  const addCall = (who, {model, usage}) => {
    const row = add(who, model, usage);
    for (const part of usage.iterations ?? [])
      if (part.type === 'advisorMessage') add('advisor', part.model, part);
    return row;
  };

  for (const call of callsOf(`${base}.jsonl`, since)) addCall('session', call);
  const agents = join(base, 'subagents');
  for (const name of namesIn(agents).filter(name => name.endsWith('.jsonl'))) {
    const used = new Set(callsOf(join(agents, name), since).map(call => addCall('agents', call)));
    for (const row of used) row.agents = (row.agents ?? 0) + 1;
  }
  return [...rows.values()];
};

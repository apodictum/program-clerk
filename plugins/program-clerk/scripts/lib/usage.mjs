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

/**
 * The tokens spent since `since`, a row for each of who spent them (`session`, `agents`, or
 * `advisor`) and the model: `input` is all the calls read, with `cache_write` and `cache_read` the
 * parts of it written to the cache and read from it. Null when this session keeps no transcript.
 */
export const usageSince = (since, env = process.env) => {
  const session = sessionOf(env);
  if (!SESSION_ID.test(session)) return null;
  const root = projectsDirOf(env);
  const project = namesIn(root).find(name => existsSync(join(root, name, `${session}.jsonl`)));
  if (project === undefined) return null;

  const rows = new Map();
  const add = (who, model, usage) => {
    const key = who + '\t' + model;
    if (!rows.has(key))
      rows.set(key, {who, model, calls: 0, input: 0, cache_write: 0, cache_read: 0, output: 0});
    const row = rows.get(key);
    const write = usage.cache_creation_input_tokens ?? 0;
    const read = usage.cache_read_input_tokens ?? 0;
    ++row.calls;
    row.input += (usage.input_tokens ?? 0) + write + read;
    row.cache_write += write;
    row.cache_read += read;
    row.output += usage.output_tokens ?? 0;
    return row;
  };
  // A call's own totals leave an advisor's tokens out: they are in its `iterations` alone.
  const addCall = (who, {model, usage}) => {
    const row = add(who, model, usage);
    for (const part of usage.iterations ?? [])
      if (part.type === 'advisor_message') add('advisor', part.model, part);
    return row;
  };

  for (const call of callsOf(join(root, project, `${session}.jsonl`), since))
    addCall('session', call);
  const agents = join(root, project, session, 'subagents');
  for (const name of namesIn(agents).filter(name => name.endsWith('.jsonl'))) {
    const used = new Set(callsOf(join(agents, name), since).map(call => addCall('agents', call)));
    for (const row of used) row.agents = (row.agents ?? 0) + 1;
  }
  return [...rows.values()];
};

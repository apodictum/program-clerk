// Grok Build's own folder. An agent's transcript is under the folder of the session it works for.

import {existsSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

export const grokHomeOf = env => env.GROK_HOME || join(homedir(), '.grok');

const sessionsOf = env => join(grokHomeOf(env), 'agent-host', 'sessions');

export const sessionFolderOf = (id, env) => join(sessionsOf(env), id);

const namesIn = folder => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

const transcriptFoldersOf = env => {
  const projects = join(grokHomeOf(env), 'agent-host', 'projects');
  return namesIn(projects).map(name => join(projects, name, 'agent-transcripts'));
};

export const sessionIdsOf = env => namesIn(sessionsOf(env));

/** A session's transcript, '' where it has none. */
export const transcriptOf = (id, env) =>
  transcriptFoldersOf(env)
    .map(folder => join(folder, id, `${id}.jsonl`))
    .find(file => existsSync(file)) ?? '';

/** The transcripts of the agents that work for a session. */
export const agentFilesOf = (id, env) =>
  transcriptFoldersOf(env).flatMap(folder => {
    const agents = join(folder, id, 'subagents');
    return namesIn(agents)
      .filter(name => name.endsWith('.jsonl'))
      .map(name => join(agents, name));
  });

const roots = new Map();

/** The session an id belongs to: an agent's shell names the agent. One no transcript holds stands for itself. */
export const grokSessionOf = (id, env = process.env) => {
  if (!id) return id;
  const key = grokHomeOf(env) + '\t' + id;
  if (roots.has(key)) return roots.get(key);
  for (const folder of transcriptFoldersOf(env)) {
    if (existsSync(join(folder, id))) return id;
    const root = namesIn(folder).find(name =>
      existsSync(join(folder, name, 'subagents', `${id}.jsonl`))
    );
    if (root === undefined) continue;
    roots.set(key, root);
    return root;
  }
  return id;
};

/** What was sent from each folder: rows with `session_id` and `timestamp`, `is_bash` for a `!` command. */
export const promptFilesOf = env => {
  const folders = join(grokHomeOf(env), 'sessions');
  return namesIn(folders)
    .map(name => join(folders, name, 'prompt_history.jsonl'))
    .filter(file => existsSync(file));
};

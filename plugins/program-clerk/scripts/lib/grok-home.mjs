// Grok Build's own folder. An agent's transcript is under the folder of what started it.

import {existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {homeFolderOf} from './home-folder.mjs';

export const grokHomeOf = env => env.GROK_HOME || join(homeFolderOf(env), '.grok');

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

/** The transcripts of the agents that work for a session, and of the agents those started. */
export const agentFilesOf = (id, env) =>
  transcriptFoldersOf(env).flatMap(folder => {
    const agents = join(folder, id, 'subagents');
    return namesIn(agents)
      .filter(name => name.endsWith('.jsonl'))
      .flatMap(name => [join(agents, name), ...agentFilesOf(name.slice(0, -'.jsonl'.length), env)]);
  });

const roots = new Map();

// What started an agent: the session, or another agent, which then has a folder of its own as a session has.
const starterOf = (id, env) => {
  for (const folder of transcriptFoldersOf(env)) {
    const starter = namesIn(folder).find(name =>
      existsSync(join(folder, name, 'subagents', `${id}.jsonl`))
    );
    if (starter !== undefined) return starter;
  }
  return '';
};

/** The session an id belongs to: an agent's shell names the agent. One no transcript holds stands for itself. */
export const grokSessionOf = (id, env = process.env) => {
  const key = grokHomeOf(env) + '\t' + id;
  if (!id || roots.has(key)) return roots.get(key) ?? id;
  let session = id;
  for (let starter = starterOf(id, env); starter; starter = starterOf(starter, env)) {
    session = starter;
  }
  if (session !== id) roots.set(key, session);
  return session;
};

/** What was sent from each folder: rows with `session_id` and `timestamp`, `is_bash` for a `!` command. */
export const promptFilesOf = env => {
  const folders = join(grokHomeOf(env), 'sessions');
  return namesIn(folders)
    .map(name => join(folders, name, 'prompt_history.jsonl'))
    .filter(file => existsSync(file));
};

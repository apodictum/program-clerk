// grok's sessions: a folder each, whose files say how it stands. What the person sent is kept beside them,
// in a file for each folder it was sent from.

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {readText} from '../common.mjs';
import {agentFilesOf, promptFilesOf, sessionFolderOf} from '../grok-home.mjs';
import {jsonOf} from '../http.mjs';
import {allEnded, rowsOf} from './rows.mjs';

const ENDED = 'turn_ended';

const agentEnded = file => {
  const rows = rowsOf(file, /\S/);
  return rows.length === 0 ? undefined : rows.at(-1).type === ENDED;
};

const lastPromptAt = (id, env) =>
  Math.max(
    ...promptFilesOf(env)
      .flatMap(file => rowsOf(file, new RegExp(`"${id}"`)))
      .filter(row => !row.is_bash)
      .map(({timestamp}) => Date.parse(timestamp))
  );

// The mark of a running turn is a file, so its absence says nothing by itself after an update: the last
// prompt must have an end after it too.
const turnEnded = (id, env) => {
  const folder = sessionFolderOf(id, env);
  if (!existsSync(folder)) return undefined;
  if (existsSync(join(folder, 'grok-started-run'))) return false;
  const sent = lastPromptAt(id, env);
  if (sent === -Infinity) return true;
  const ended = Date.parse(jsonOf(readText(join(folder, 'usage.json')))?.turns?.at(-1)?.endedAt);
  return Number.isNaN(ended) ? undefined : ended >= sent;
};

/** Whether a session's turn has ended, and its agents' theirs, which work on in the background after it. */
export const isIdle = (id, env) =>
  allEnded([turnEnded(id, env), ...agentFilesOf(id, env).map(agentEnded)]);

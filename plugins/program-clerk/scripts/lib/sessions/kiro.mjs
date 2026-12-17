// Kiro CLI's sessions (`kiro-home.mjs`). An agent's is a session of its own, and works on after the turn
// that started it. A headless run's, and a note that Kiro adds, look like a person's: the history of the
// terminal's prompt alone says what was typed.

import {existsSync, readdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {readText, sessionOf} from '../common.mjs';
import {jsonOf} from '../http.mjs';
import {
  entryOf,
  folderOf,
  foldersIn,
  historyFile,
  kiroHomeOf,
  messagesIn,
  sessionsDirOf
} from '../kiro-home.mjs';
import {isInside} from './inside.mjs';
import {filed, headOf, lastEnded, rowsIn, rowsOf} from './rows.mjs';

const aboutOf = folder => jsonOf(readText(join(folder, 'session.json'))) ?? {};

// ── a person's words ────────────────────────────────────────────────────

const sessionsFor = (tops, env) =>
  foldersIn(sessionsDirOf(env))
    .flatMap(foldersIn)
    .filter(folder => existsSync(messagesIn(folder)))
    .map(folder => ({folder, about: aboutOf(folder)}))
    .filter(
      ({about: {parentSessionId, workspacePaths}}) =>
        !parentSessionId && workspacePaths?.some(path => isInside(path, tops))
    )
    .map(({folder, about: {id}}) => filed({id, file: messagesIn(folder)}));

const TALK = /"type":"(?:user|assistant)"/;

// A message typed while Kiro works is in no history. Its row says nothing more, or has it as typed beside
// what a hook added, where Kiro's own notes and an agent's messages say what they are.
const steeredIn = ({content, _meta}) => (_meta ? _meta.kiro?.displayText : content);

const linesOf = (id, rows, env) => {
  const history = new Set(
    readText(historyFile(id, env) ?? '')
      .split(/\r?\n/)
      .map(entryOf)
  );
  let isPersons = false;
  return rows.flatMap(({timestamp, payload}) => {
    const {type, content, source} = payload;
    if (type === 'assistant') return [{replied: content}];
    if (type !== 'user') return [];
    const isPrompt = source !== 'steer' && history.has(entryOf(content));
    isPersons ||= isPrompt;
    const said = isPrompt ? content : source === 'steer' && isPersons && steeredIn(payload);
    return said ? [{at: timestamp, said}] : [];
  });
};

const hasWords = lines => lines.some(line => 'said' in line);

const read = ({id, file}, _, env) => {
  const lines = linesOf(id, rowsOf(file, TALK), env);
  return hasWords(lines) ? lines : null;
};

// ── the person's own setup ──────────────────────────────────────────────

const steeringIn = (folder, name) => {
  let files = [];
  try {
    files = readdirSync(folder, {recursive: true});
  } catch {
    // none there
  }
  return files
    .map(file => file.replace(/\\/g, '/'))
    .filter(file => file.endsWith('.md'))
    .toSorted()
    .map(file => [name + file, join(folder, file)]);
};

export const sessions = {
  name: 'Kiro CLI',
  command: '/pc',
  keeps: env => historyFile(sessionOf(env), env) !== undefined,
  sessionsFor,
  read,
  isPersons: ({id, file}, _, env) => hasWords(linesOf(id, rowsIn(headOf(file), TALK), env)),
  marksPastes: false,
  // Kiro counts credits alone, and shows them after each turn, the agents' included.
  usageSince: () => null,
  noModelInCall: () =>
    "Kiro runs its agents on the session's model: pick one with `/model`, and run this again without --model",
  ruleFiles: (top, env) => [
    ...steeringIn(join(kiroHomeOf(env), 'steering'), '~/.kiro/steering/'),
    ...steeringIn(join(top, '.kiro', 'steering'), '.kiro/steering/'),
    ['AGENTS.md', join(top, 'AGENTS.md')]
  ]
};

// ── whether it is at work ───────────────────────────────────────────────

const turnEnded = folder => {
  const types = rowsOf(messagesIn(folder), /"type":"turn_(?:start|end)"/).map(
    ({payload}) => payload?.type
  );
  return lastEnded(
    types.filter(type => type === 'turn_start' || type === 'turn_end'),
    'turn_start'
  );
};

/** Whether a session's turn has ended, and its agents' theirs; undefined where a log doesn't say. */
export const isIdle = (id, env) => {
  const folder = folderOf(id, env);
  if (folder === undefined) return undefined;
  const agents = foldersIn(dirname(folder)).filter(other => aboutOf(other).parentSessionId === id);
  const ended = [folder, ...agents].map(turnEnded);
  return ended.includes(false) ? false : ended.includes(undefined) ? undefined : true;
};

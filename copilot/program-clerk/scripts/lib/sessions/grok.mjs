// grok's sessions: a folder each, whose files say how it stands. What was typed is kept beside them, in a
// file for each folder it was typed in, with a headless run's prompts, whose session says so. The replies
// are in a transcript, which grok can empty.

import {existsSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {readText, sessionOf} from '../common.mjs';
import {
  agentFilesOf,
  grokHomeOf,
  promptFilesOf,
  sessionFolderOf,
  sessionIdsOf,
  transcriptOf
} from '../grok-home.mjs';
import {homeFolderOf} from '../home-folder.mjs';
import {jsonOf} from '../call.mjs';
import {isInside} from './inside.mjs';
import {markdownIn} from './markdown-in.mjs';
import {allEnded, rowsOf} from './rows.mjs';

// ── a person's words ────────────────────────────────────────────────────

// A `!` command is none of the person's words.
const promptsOf = (id, env) =>
  promptFilesOf(env)
    .flatMap(file => rowsOf(file, new RegExp(`"${id}"`)))
    .filter(row => row.session_id === id && !row.is_bash)
    .toSorted((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    .map(({timestamp, prompt}) => ({at: timestamp, said: prompt}));

// NaN for a session with none.
const lastPromptAt = (id, env) => Date.parse(promptsOf(id, env).at(-1)?.at);

// grok gives a session its `updatedAtMs` once a turn of it has finished.
const changedOf = (id, {updatedAtMs, createdAtMs}, env) =>
  updatedAtMs ?? (lastPromptAt(id, env) || createdAtMs);

const sessionsFor = (tops, env) =>
  sessionIdsOf(env).flatMap(id => {
    const about = jsonOf(readText(join(sessionFolderOf(id, env), 'meta.json')));
    return isInside(about?.workspacePaths?.[0], tops)
      ? [{id, changed: changedOf(id, about, env)}]
      : [];
  });

const textOf = ({message}) =>
  (message?.content ?? [])
    .filter(({type}) => type === 'text')
    .map(({text}) => text)
    .join('\n');

const ASKED = '<user_query>';

const askedIn = text => {
  const from = text.indexOf(ASKED) + ASKED.length;
  const end = text.indexOf('</user_query>', from);
  return from < ASKED.length || end < 0 ? null : text.slice(from, end).trim();
};

// The prompts in their places among the replies, and the rest, where the transcript has none, at its end.
const linesOf = (id, env) => {
  const left = promptsOf(id, env);
  const rows = rowsOf(transcriptOf(id, env), /"role":"(?:user|assistant)"/);
  const lines = rows.flatMap(row => {
    if (row.role === 'assistant') return [{replied: textOf(row)}];
    const asked = askedIn(textOf(row));
    return left.splice(0, left.findIndex(({said}) => said.trim() === asked) + 1);
  });
  return [...lines, ...left];
};

const isHeadless = (id, env) => existsSync(join(sessionFolderOf(id, env), 'grok-headless'));

const isPersons = ({id}, _, env) => !isHeadless(id, env) && promptsOf(id, env).length > 0;

const read = (session, tops, env) =>
  isPersons(session, tops, env) ? linesOf(session.id, env) : null;

// ── whether it is at work ───────────────────────────────────────────────

const ENDED = 'turn_ended';

const agentEnded = file => {
  const rows = rowsOf(file, /\S/);
  return rows.length === 0 ? undefined : rows.at(-1).type === ENDED;
};

// The mark of a running turn is a file, so its absence says nothing by itself after an update: the last
// prompt must have an end after it too. grok writes its tally at each end, of a turn that failed as well, for
// which it can leave no usage.
const turnEnded = (id, env) => {
  const folder = sessionFolderOf(id, env);
  if (!existsSync(folder)) return undefined;
  if (existsSync(join(folder, 'grok-started-run'))) return false;
  const sent = lastPromptAt(id, env);
  if (Number.isNaN(sent)) return true;
  const tally = join(folder, 'grok-session-tally');
  return existsSync(tally) ? statSync(tally).mtimeMs >= sent : undefined;
};

/** Whether a session's turn has ended, and its agents' theirs, which work on in the background after it. */
export const isIdle = (id, env) =>
  allEnded([turnEnded(id, env), ...agentFilesOf(id, env).map(agentEnded)]);

// ── the person's own setup ──────────────────────────────────────────────

// The model it was set to last, by the name a call takes.
const lastModelOf = env => {
  const file = join(sessionFolderOf(sessionOf(env), env), 'grok-session-model');
  const model = readText(file).trim();
  return model ? {model, at: new Date(statSync(file).mtimeMs).toISOString()} : null;
};

const OWN_MODELS = /^\[subagents\.models\][^\n]*\n((?:(?!\[).*(?:\n|$))*)/m;

const ownModelOf = (env, job) => {
  const [, models = ''] = OWN_MODELS.exec(readText(join(grokHomeOf(env), 'config.toml'))) ?? [];
  return (
    new RegExp(`^\\s*"program-clerk:${job}"\\s*=\\s*["']([^"']+)`, 'm').exec(models)?.[1] ?? ''
  );
};

export const sessions = {
  name: 'Grok Build',
  command: '/program-clerk:pc',
  sessionsFor,
  read,
  isPersons,
  marksPastes: false,
  lastModelOf,
  // It counts a session's tokens by turn, once the turn is over, and an agent's nowhere.
  usageSince: () => null,
  agentsModel: "the agent's model under `[subagents.models]` in grok's config.toml",
  agentsModelOf: ownModelOf,
  agentModelOf: model => model,
  sweepLead: '',
  ruleFiles: (top, env) => [
    ['~/.grok/AGENTS.md', join(grokHomeOf(env), 'AGENTS.md')],
    ['~/.claude/CLAUDE.md', join(homeFolderOf(env), '.claude', 'CLAUDE.md')],
    ...markdownIn(join(homeFolderOf(env), '.claude', 'rules'), '~/.claude/rules/'),
    ...['AGENTS.md', 'CLAUDE.md'].map(name => [name, join(top, name)]),
    ...markdownIn(join(top, '.grok', 'rules'), '.grok/rules/'),
    ...markdownIn(join(top, '.claude', 'rules'), '.claude/rules/'),
    ...markdownIn(join(top, '.cursor', 'rules'), '.cursor/rules/', {ends: ['.md', '.mdc']})
  ]
};

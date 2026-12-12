// What a person typed in a checkout's Claude Code sessions, from the transcripts it keeps.

import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {projectsDirOf, transcriptsDirOf} from './common.mjs';
import {jsonOf} from './http.mjs';

// A transcript written to this lately is a session still open: its end is not there yet.
const OPEN_MS = 120_000;
const WORDS_MAX = 1200;
const BEFORE_MAX = 700;
const AFTER_MAX = 400;

// What the harness, a hook, or another agent put in a person's row. A command's arguments are the
// person's, so only its name goes.
const MACHINE = [
  /<(system-reminder|local-command-stdout|local-command-stderr|local-command-caveat|command-message|command-name|task-notification|bash-input|bash-stdout|bash-stderr)\b[^>]*>[\s\S]*?<\/\1[^>]*>/g,
  /<pasted_content id="([^"]*)">[\s\S]*?<\/pasted_content id="\1">/g,
  /<\/?command-args>|<artifact-content-authored-by-others\/>/g,
  /<(?:cross-session-message|agent-message)\b[\s\S]*/g,
  /Another Claude session sent a message:\s*$/,
  /^\s*\[Request interrupted by user[^\]]*\]/,
  /^\s*This session is being continued from a previous conversation[\s\S]*/,
  /^\s*Base directory for this skill:[\s\S]*/m
];
const SIDE_NOTE =
  /^\s*Here is a note offered by a side agent:[ \t]*\r?\n(?:[ \t]*\r?\n|>.*(?:\r?\n|$))*/;

export const wordsOf = text =>
  MACHINE.reduce((left, pattern) => left.replace(pattern, ''), text)
    .replace(SIDE_NOTE, '')
    .trim();

const textOf = content => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n');
};

// An answer to a question form is a tool's result. A label picked is the agent's own text, so only
// what the person typed counts.
const answersOf = ({answers, questions, annotations}) =>
  Object.entries(answers)
    .flatMap(([question, given]) => {
      const asked = Array.isArray(questions) ? questions.find(q => q?.question === question) : null;
      const labels = new Set((asked?.options ?? []).map(option => option?.label));
      const bare = typeof given === 'string' ? given.replace(/^"([^"]*)"$/, '$1') : '';
      const picked = labels.has(bare) || bare.split(', ').every(part => labels.has(part));
      return [picked ? '' : bare, annotations?.[question]?.notes];
    })
    .filter(text => typeof text === 'string' && text.trim())
    .join('\n');

// A message typed while the agent works is an attachment's row.
const typedIn = row => {
  if (row.isMeta || row.isSidechain || row.isCompactSummary) return '';
  if (row.type === 'attachment') {
    const {type, commandMode, prompt} = row.attachment ?? {};
    const typed = type === 'queued_command' && commandMode === 'prompt';
    return typed && typeof prompt === 'string' ? wordsOf(prompt) : '';
  }
  if (row.type !== 'user') return '';
  if (typeof row.origin?.kind === 'string' && row.origin.kind !== 'human') return '';
  const result = row.toolUseResult;
  if (result?.answers && typeof result.answers === 'object') return answersOf(result);
  return wordsOf(textOf(row.message?.content));
};

const oneLine = text => text.replace(/\s+/g, ' ').trim();
const headOf = (text, max) => (text.length > max ? `${text.slice(0, max)} …` : text);
const tailOf = (text, max) => (text.length > max ? `… ${text.slice(-max)}` : text);

/** The turns typed after `since`, each with the end of the reply before and the start of the next. */
export const turnsOf = (rows, since = '') => {
  const turns = [];
  let before = '';
  let open = null;
  for (const row of rows) {
    if (row?.type === 'assistant' && !row.isSidechain) {
      const reply = oneLine(textOf(row.message?.content));
      if (!reply) continue;
      if (open) open.after = headOf(reply, AFTER_MAX);
      open = null;
      before = reply;
      continue;
    }
    const at = row?.timestamp;
    if (typeof at !== 'string' || at <= since) continue;
    const words = oneLine(typedIn(row));
    if (!words) continue;
    open = {at, words: headOf(words, WORDS_MAX), before: tailOf(before, BEFORE_MAX), after: ''};
    turns.push(open);
  }
  return turns;
};

const rowsOf = file =>
  readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(line => /"(?:user|assistant|queued_command)"/.test(line))
    .map(jsonOf)
    .filter(Boolean);

const namesIn = dir => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

const unixOf = path => path.replace(/\\/g, '/');

const isInside = (cwd, tops) =>
  typeof cwd === 'string' &&
  tops.some(top => unixOf(cwd) === top || unixOf(cwd).startsWith(`${top}/`));

/**
 * The sessions of the checkout at `tops`, its path in each form known, that hold turns `read` has not
 * passed: `read` maps a session to the time it was read up to. `kept` names every transcript
 * there, and `open` counts the sessions left for a later run.
 */
export const unreadSessions = ({tops, read, current, env, now = Date.now()}) => {
  const root = projectsDirOf(env);
  const own = [...new Set(tops)].map(top => transcriptsDirOf(top, env).slice(root.length + 1));
  const folders = namesIn(root).filter(name =>
    own.some(folder => name === folder || name.startsWith(`${folder}-`))
  );
  const sessions = [];
  const kept = [];
  const seen = new Set();
  let open = 0;
  for (const folder of folders) {
    for (const name of namesIn(join(root, folder)).filter(name => name.endsWith('.jsonl'))) {
      const id = name.slice(0, -'.jsonl'.length);
      const file = join(root, folder, name);
      const changed = statSync(file).mtimeMs;
      kept.push(id);
      if (id === current || new Date(changed).toISOString() <= (read[id] ?? '')) continue;
      const rows = rowsOf(file);
      if (!isInside(rows.find(row => row.cwd)?.cwd, tops.map(unixOf))) continue;
      if (rows.some(row => row.entrypoint === 'sdk-cli')) continue;
      if (now - changed < OPEN_MS) {
        ++open;
        continue;
      }
      // A resumed session copies the turns before it into a file of its own.
      const turns = turnsOf(rows, read[id]).filter(({at, words}) => {
        const key = at + '\t' + words;
        return !seen.has(key) && seen.add(key);
      });
      if (turns.length) sessions.push({id, turns, changed: new Date(changed).toISOString()});
    }
  }
  return {sessions, kept, open};
};

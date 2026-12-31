// Claude Code's sessions: a transcript a session, in a folder named for its working folder, and one for
// each agent the session started, in a folder beside it.

import {existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {claudeFolderOf} from '../account-rules.mjs';
import {SESSION_ID, projectsDirOf, readText, sessionOf, transcriptsDirOf} from '../common.mjs';
import {jsonOf} from '../call.mjs';
import {isInside} from './inside.mjs';
import {markdownIn} from './markdown-in.mjs';
import {filed, headOf, rowsIn, rowsOf} from './rows.mjs';

const namesIn = dir => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

// ── a person's words ────────────────────────────────────────────────────

// What the harness, a hook, or another agent put in a person's row. A command's arguments are the
// person's, so only its name goes.
const TAG =
  '(system-reminder|local-command-stdout|local-command-stderr|local-command-caveat|command-message|command-name|task-notification|bash-input|bash-stdout|bash-stderr)';
// Each kind of block by what opens one and what closes one, which name it alike.
const BLOCKS = [
  [new RegExp(`<${TAG}\\b[^<>]*>`, 'g'), new RegExp(`</${TAG}[^<>]*>`, 'g')],
  [/<(pasted_content id="[^"<>]*">)/g, /<\/(pasted_content id="[^"<>]*">)/g]
];
const MACHINE = [
  /<\/?command-args>|<artifact-content-authored-by-others\/>/g,
  /<(?:cross-session-message|agent-message)\b[\s\S]*/g,
  /Another Claude session sent a message:\s*$/,
  /^\s*\[Request interrupted by user[^\]]*\]/,
  /^\s*This session is being continued from a previous conversation[\s\S]*/,
  /^[ \t]*Base directory for this skill:[\s\S]*/m
];
const SIDE_NOTE =
  /^\s*Here is a note offered by a side agent:[ \t]*\r?\n(?:[ \t]*\r?\n|>.*(?:\r?\n|$))*/;

// `text` without its blocks, each to the first mark that closes it. The last of each name is found first, so
// one that nothing closes costs no search.
const withoutBlocks = (text, [opening, closing]) => {
  const last = new Map();
  for (const {1: name, index} of text.matchAll(closing)) last.set(name, index);
  let left = '';
  let past = 0;
  for (const {0: open, 1: name, index} of text.matchAll(opening)) {
    const from = index + open.length;
    if (index < past || !(last.get(name) >= from)) continue;
    left += text.slice(past, index);
    past = text.indexOf('>', text.indexOf(`</${name}`, from)) + 1;
  }
  return left + text.slice(past);
};

export const wordsOf = text =>
  MACHINE.reduce((left, pattern) => left.replace(pattern, ''), BLOCKS.reduce(withoutBlocks, text))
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

const isOthers = origin => typeof origin?.kind === 'string' && origin.kind !== 'human';

// A message typed while the agent works is an attachment's row, as is one a peer sent meanwhile.
const typedIn = row => {
  if (row.isMeta || row.isSidechain || row.isCompactSummary) return '';
  if (row.type === 'attachment') {
    const {type, commandMode, prompt, origin, isMeta} = row.attachment ?? {};
    const typed =
      type === 'queued_command' && commandMode === 'prompt' && !isMeta && !isOthers(origin);
    return typed && typeof prompt === 'string' ? wordsOf(prompt) : '';
  }
  if (row.type !== 'user' || isOthers(row.origin)) return '';
  const result = row.toolUseResult;
  if (result?.answers && typeof result.answers === 'object') return answersOf(result);
  return wordsOf(textOf(row.message?.content));
};

export const linesOf = rows =>
  rows.map(row => {
    const replied = row?.type === 'assistant' && !row.isSidechain;
    if (replied) return {replied: textOf(row.message?.content)};
    return {at: row?.timestamp, said: typedIn(row)};
  });

const filesFor = (tops, env) => {
  const root = projectsDirOf(env);
  const own = [...new Set(tops)].map(top => transcriptsDirOf(top, env).slice(root.length + 1));
  return namesIn(root)
    .filter(name => own.some(folder => name === folder || name.startsWith(`${folder}-`)))
    .flatMap(folder =>
      namesIn(join(root, folder))
        .filter(name => name.endsWith('.jsonl'))
        .map(name => ({id: name.slice(0, -'.jsonl'.length), file: join(root, folder, name)}))
    );
};

const read = ({file}, tops) => {
  const rows = rowsOf(file, /"(?:user|assistant|queued_command)"/);
  if (!isInside(rows.find(row => row.cwd)?.cwd, tops)) return null;
  return rows.some(row => row.entrypoint === 'sdk-cli') ? null : linesOf(rows);
};

const isPersons = ({file}, tops) => {
  const row = rowsIn(headOf(file), /"cwd"/).find(row => row.cwd);
  return isInside(row?.cwd, tops) && row.entrypoint !== 'sdk-cli';
};

// ── models and tokens ───────────────────────────────────────────────────

// The model of a row no model wrote, such as a tool's that a `REPL` script called.
const NO_MODEL = '<synthetic>';

// A call's rows, one for each block of its answer, repeat its usage: the last one stands for it.
const callsOf = (file, since) => {
  const calls = new Map();
  for (const line of readText(file).split(/\r?\n/)) {
    const entry = jsonOf(line);
    if (entry?.type !== 'assistant' || !(entry.timestamp >= since)) continue;
    const {message} = entry;
    if (message?.usage && message.model !== NO_MODEL) calls.set(message.id, message);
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
  return typeof model === 'string' && model !== NO_MODEL ? model : '';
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

// ── the person's own setup ──────────────────────────────────────────────

const AGENTS_MODEL = 'CLAUDE_CODE_SUBAGENT_MODEL';

export const sessions = {
  name: 'Claude Code',
  command: '/pc',
  sessionsFor: (tops, env) => filesFor(tops, env).map(filed),
  read,
  isPersons,
  marksPastes: true,
  lastModelOf,
  usageSince,
  agentsModel: AGENTS_MODEL,
  agentsModelOf: env => env[AGENTS_MODEL] ?? '',
  sweepLead: 'sonnet',
  agentModelOf: model => /sonnet|opus|haiku|fable/.exec(model.toLowerCase())?.[0] ?? '',
  ruleFiles: (top, env) => [
    ['~/.claude/CLAUDE.md', join(claudeFolderOf(env), 'CLAUDE.md')],
    // The plugin's own folder there holds the person's note, which each caller reads from the account.
    ...markdownIn(join(claudeFolderOf(env), 'rules'), '~/.claude/rules/', {deep: true}).filter(
      ([name]) => !name.startsWith('~/.claude/rules/program-clerk/')
    ),
    ...['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md'].map(name => [
      name,
      join(top, name)
    ]),
    ...markdownIn(join(top, '.claude', 'rules'), '.claude/rules/', {deep: true})
  ]
};

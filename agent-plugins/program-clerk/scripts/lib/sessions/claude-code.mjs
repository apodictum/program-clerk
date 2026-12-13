// Claude Code's sessions: a transcript a session, in a folder named for its working folder, and one for
// each agent the session started, in a folder beside it.

import {closeSync, existsSync, openSync, readFileSync, readSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {claudeFolderOf} from '../account-rules.mjs';
import {SESSION_ID, projectsDirOf, readText, sessionOf, transcriptsDirOf} from '../common.mjs';
import {jsonOf} from '../http.mjs';
import {isInside} from './inside.mjs';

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

const read = (file, tops) => {
  const rows = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(line => /"(?:user|assistant|queued_command)"/.test(line))
    .map(jsonOf)
    .filter(Boolean);
  if (!isInside(rows.find(row => row.cwd)?.cwd, tops)) return null;
  return rows.some(row => row.entrypoint === 'sdk-cli') ? null : linesOf(rows);
};

// The first lines say whose a session is, and its first answer stands within them.
const HEAD_BYTES = 262_144;

const isPersons = (file, tops) => {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(HEAD_BYTES);
    const text = head.toString('utf8', 0, readSync(fd, head, 0, HEAD_BYTES, 0));
    const row = text
      .split(/\r?\n/)
      .map(jsonOf)
      .find(row => row?.cwd);
    return isInside(row?.cwd, tops) && row.entrypoint !== 'sdk-cli';
  } finally {
    closeSync(fd);
  }
};

// ── models and tokens ───────────────────────────────────────────────────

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

// ── the person's own setup ──────────────────────────────────────────────

const AGENTS_MODEL = 'CLAUDE_CODE_SUBAGENT_MODEL';

export const sessions = {
  name: 'Claude Code',
  command: '/pc',
  filesFor,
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
    ['CLAUDE.md', join(top, 'CLAUDE.md')],
    ['AGENTS.md', join(top, 'AGENTS.md')]
  ]
};

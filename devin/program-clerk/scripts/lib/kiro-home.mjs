// Kiro's own folder: a folder a session, under one for its workspace, with its messages in it, and the
// history of the terminal's prompt beside them.

import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {processOf} from './process-above.mjs';

const homeOf = env => env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || homedir();

export const kiroHomeOf = ({KIRO_HOME: own = '', ...env}) =>
  isAbsolute(own) ? own : join(homeOf(env), '.kiro');
export const sessionsDirOf = env => join(kiroHomeOf(env), 'sessions');

export const foldersIn = folder => {
  try {
    return readdirSync(folder).map(name => join(folder, name));
  } catch {
    return [];
  }
};

export const messagesIn = folder => join(folder, 'messages.jsonl');

/** A session's folder, undefined where Kiro keeps none. */
export const folderOf = (id, env) =>
  foldersIn(sessionsDirOf(env))
    .map(workspace => join(workspace, id))
    .find(existsSync);

// It is one file a session, or, where the person set `chat.historyMode` to `global`, one for all with the
// last 1000 entries. A headless run has none.
export const historyFile = (id, env) =>
  [
    join(sessionsDirOf(env), 'cli', `${id}.history`),
    join(kiroHomeOf(env), '.cli_bash_history')
  ].find(existsSync);

/** A message as the history has it: a line break is written `\n`, and a backslash stays as it is. */
export const entryOf = text => text.replace(/\r?\n/g, '\\n').trim();

// ── the plugin's one question ───────────────────────────────────────────

const linesIn = file => {
  try {
    return readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
};

const ROW = /"type":"(?:user|assistant|tool_call)"/;

/** The messages and calls in a session's own record, none of its agents'. */
const talkIn = (id, env) => {
  const folder = folderOf(id, env);
  if (folder === undefined) return [];
  return linesIn(messagesIn(folder))
    .filter(line => ROW.test(line))
    .flatMap(line => {
      try {
        return [JSON.parse(line).payload];
      } catch {
        return [];
      }
    });
};

// What was typed at the prompt, the newest last.
const typedIn = (id, env) => {
  const file = historyFile(id, env);
  return file === undefined ? [] : linesIn(file).map(entryOf);
};

// Kiro gives an agent's call under its session's id. The call is in the record of the one that made it,
// though not always before the hook runs, and a session that started no agent makes each itself.
const isOwnCall = (id, call, talk, env) =>
  talk.some(({type, toolCallId}) => type === 'tool_call' && toolCallId === call) ||
  !foldersIn(dirname(folderOf(id, env))).some(folder =>
    linesIn(join(folder, 'session.json')).some(
      line => /"parentSessionId"/.test(line) && line.includes(id)
    )
  );

// The terminal's own process stands a few above the hook, with the flags that it was started with.
const ABOVE = 6;
const TRUST_FLAG = /\s--trust-all-tools(?:\s|$)/;

const startedTrusting = (pid, read) => {
  try {
    for (let i = 0; i < ABOVE && pid > 1; ++i) {
      const [parent, , args] = read(pid);
      if (TRUST_FLAG.test(args)) return true;
      pid = parent;
    }
  } catch {
    // no `ps`: the question comes once
  }
  return false;
};

const POLICY = /^[ \t]*(?:-|policies:[ \t]*\[).*\b(?:approve-for-me|allow-all)\b/m;

/**
 * Whether the person lets Kiro go on without asking: a policy for the workspace or for them all, or trust
 * in every tool for this session, typed or given as it started.
 */
const asksNothing = (id, env, {pid = process.ppid, processOf: read = processOf} = {}) => {
  const workspace = basename(dirname(folderOf(id, env)));
  return (
    [
      ['settings', 'permissions.yaml'],
      ['workspace-roots', workspace, 'permissions.yaml']
    ].some(path => POLICY.test(linesIn(join(kiroHomeOf(env), ...path)).join('\n'))) ||
    typedIn(id, env).some(entry => /^\/tools\s+trust-all\b/.test(entry)) ||
    startedTrusting(pid, read)
  );
};

/**
 * Whether Kiro would ask the person about this call, and they would see a question: it is the session's
 * own, what it works for, the newest message that started a turn, was typed at the prompt, and the person
 * didn't let Kiro go on without asking. A headless run has no one to answer, and an agent no one to ask.
 */
export const canAskInKiro = (id, call, env = process.env, above = {}) => {
  const talk = talkIn(id, env);
  const asked = talk.findLast(({type, source}) => type === 'user' && source !== 'steer');
  return (
    asked !== undefined &&
    typedIn(id, env).includes(entryOf(asked.content)) &&
    isOwnCall(id, call, talk, env) &&
    !asksNothing(id, env, above)
  );
};

// A model can set the question in bold or in quotes.
const bareOf = text =>
  text
    .replace(/[*_`"“”>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const ANSWER = /^\s*(yes|no)\s*[.!]?\s*$/i;

/**
 * The person's 'yes' or 'no' to `question`, or null: their prompt is one of the two words, typed, and the
 * last thing that the session said to them asks this and nothing else.
 */
export const answerInKiro = (id, prompt, question, env = process.env) => {
  const answer = ANSWER.exec(prompt)?.[1].toLowerCase();
  if (answer === undefined || typedIn(id, env).at(-1) !== entryOf(prompt)) return null;
  const said = talkIn(id, env).findLast(({type}) => type === 'assistant')?.content ?? '';
  const [before, after, ...more] = bareOf(said).split(bareOf(question));
  const isOurs = after !== undefined && more.length === 0 && !(before + after).includes('?');
  return isOurs ? answer : null;
};

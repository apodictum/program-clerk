// The rules above the project: the team's and the person's own, which every session on the machine
// follows. Each harness gets the fullest text it takes at a session's start (`fullRules`,
// `harness.mjs`): a file in Claude Code's rules folder, the hook's context in Codex, and elsewhere
// the server's short form, a heading and a first paragraph a rule.

import {rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {readText, writePrivate} from './common.mjs';
import {harnessOf} from './harness.mjs';
import {call, jsonOf} from './http.mjs';

const TITLES = {
  team: "The team's rules, for every project",
  me: "The person's rules, for every project"
};

export const RULES_ABOVE = Object.keys(TITLES);

/** The most characters of a rules note a session is given in full; past it, the short form. */
export const FULL_RULES_MAX = 100_000;

const rulesFolderOf = env =>
  join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'rules', 'program-clerk');

/** The file Claude Code reads the `whose` rules from. */
export const rulesFileOf = (whose, env = process.env) => join(rulesFolderOf(env), `${whose}.md`);

/** Removes the rules files, whose folder is the plugin's own. */
export const removeRulesFiles = (env = process.env) =>
  rmSync(rulesFolderOf(env), {recursive: true, force: true});

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

// The note's rules whole, the short form when they pass the bound, or null for a note unread.
const fullOf = async (conn, {path, text}, opts) => {
  const answer = await call(conn, `/notes/${path}`, opts);
  if (answer?.status !== 200) return null;
  const body = answer.text.replace(FRONTMATTER, '').trim();
  return body.length > FULL_RULES_MAX ? text : body;
};

// Claude Code drops a block comment before the model reads the file, so it costs a session nothing.
const fileText = (whose, path, body) =>
  `<!-- Program Clerk writes this file from the note ${path} when a session starts, over any change made here. -->\n\n# ${TITLES[whose]}\n\n${body}\n`;

/**
 * What a session's start says of the `whose` rules: `{answered, text}`, `text` '' for nothing to
 * say. `answered` is false when the server gave no answer, and a file written before stays then.
 */
export const accountRules = async (
  conn,
  whose,
  {harness = harnessOf(), deadline, env = process.env}
) => {
  const opts = {deadline, env};
  const answer = await call(conn, `/rules/${whose}`, opts);
  const file = harness?.fullRules === 'file' ? rulesFileOf(whose, env) : '';
  if (answer?.status === 404) {
    if (file) rmSync(file, {force: true});
    return {answered: true, text: ''};
  }
  const digest = answer?.status === 200 ? jsonOf(answer.text) : null;
  if (typeof digest?.text !== 'string') return {answered: false, text: ''};
  const short = {answered: true, text: digest.text};
  const body = harness?.fullRules ? await fullOf(conn, digest, opts) : null;
  if (body === null) return short;
  if (!file)
    return {
      answered: true,
      text: body === digest.text ? body : `[pc] ${TITLES[whose]}, from ${digest.path}:\n\n${body}`
    };
  const text = fileText(whose, digest.path, body);
  if (readText(file) === text) return {answered: true, text: ''};
  try {
    writePrivate(file, text);
  } catch {
    // the short form still says the rules
  }
  // Claude Code before 2.1.345 reads a file its start hook wrote only from the next session.
  return short;
};

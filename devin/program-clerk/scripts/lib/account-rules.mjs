// The rules above the project: the person's own, for every session on the machine, and the team's,
// for a checkout of a repository the account's settings list. Each harness gets the fullest text it
// takes at a session's start: the person's as a file in Claude Code's rules folder, the rest in the
// hook's answer, whole where it fits (`contextMax`, `harness.mjs`), else the server's short form, a
// heading and a first paragraph a rule.

import {rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {identityOf, remoteOf, topOf} from './checkout.mjs';
import {readText, writePrivate} from './common.mjs';
import {harnessOf} from './harness.mjs';
import {call, jsonOf} from './http.mjs';
import {SETTINGS_PATH, isTeams, readSettings, teamRepositoriesOf} from './settings.mjs';

const TITLES = {team: "The team's rules", me: "The person's rules, for every project"};

export const RULES_ABOVE = Object.keys(TITLES);

/** The most characters of a rules note a session is given in full; past it, the short form. */
export const FULL_RULES_MAX = 100_000;

const rulesFolderOf = env =>
  join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'rules', 'program-clerk');

/**
 * The file Claude Code reads the person's rules from. The team's are never a file there, since
 * every project on the machine loads it.
 */
export const rulesFileOf = (env = process.env) => join(rulesFolderOf(env), 'me.md');

/** Removes the rules file, whose folder is the plugin's own. */
export const removeRulesFiles = (env = process.env) =>
  rmSync(rulesFolderOf(env), {recursive: true, force: true});

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

// The note's rules whole, the short form when they pass the bound, or null for a note unread.
const fullOf = async (ask, {path, text}) => {
  const answer = await ask(`/notes/${path}`);
  if (answer?.status !== 200) return null;
  const body = answer.text.replace(FRONTMATTER, '').trim();
  return body.length > FULL_RULES_MAX ? text : body;
};

// Claude Code drops a block comment before the model reads the file, so it costs a session nothing.
const fileText = (path, body) =>
  `<!-- Program Clerk writes this file from the note ${path} when a session starts, over any change made here. -->\n\n# ${TITLES.me}\n\n${body}\n`;

const NO_TEAM_LIST = `[pc] The team's rules reach no session: no repository is listed. An admin lists the team's repositories, or their owners such as github.com/OWNER, under \`team_repositories\` in ${SETTINGS_PATH}.`;

const digestFrom = answer => {
  const digest = answer?.status === 200 ? jsonOf(answer.text) : null;
  return typeof digest?.text === 'string' ? digest : null;
};

/** The addresses the checkout at `top` goes by: its project's, and its remote's. */
export const addressesAt = (top, deadline) => [
  identityOf(top, deadline).identity,
  remoteOf(top, deadline)
];

/**
 * The team's rules for a repository of the addresses `identitiesOf` resolves to: `{given, digest,
 * text}`, `digest` the server's short form when the account's settings list one of them, and null
 * otherwise, `text` then what to say, such as that no repository is listed. `given` is false when
 * the rules are not this repository's, or could not be read.
 */
export const teamRulesFor = async (ask, identitiesOf) => {
  const none = (given, text = '') => ({given, digest: null, text});
  const answer = await ask('/rules/team');
  if (answer?.status === 404) return none(true);
  const digest = digestFrom(answer);
  const settings = digest && (await readSettings(ask));
  if (!settings) return none(false);
  const listed = teamRepositoriesOf(settings);
  if (listed.length === 0) return none(false, NO_TEAM_LIST);
  const identities = await identitiesOf();
  return identities.some(identity => isTeams(identity, listed))
    ? {given: true, digest, text: digest.text}
    : none(false);
};

// In the hook's answer: whole where it fits, its closing line break counted, else short.
const inContext = async (ask, whose, digest, harness) => {
  if (!harness?.contextMax) return digest.text;
  const body = await fullOf(ask, digest);
  if (body === null || body === digest.text) return digest.text;
  const whole = `[pc] ${TITLES[whose]}, from ${digest.path}:\n\n${body}`;
  return whole.length < harness.contextMax ? whole : digest.text;
};

const inFile = async (ask, digest, env) => {
  const file = rulesFileOf(env);
  const body = await fullOf(ask, digest);
  if (body === null) return digest.text;
  const text = fileText(digest.path, body);
  if (readText(file) === text) return '';
  try {
    writePrivate(file, text);
  } catch {
    // the short form still says the rules
  }
  // Claude Code before 2.1.345 reads a file its start hook wrote only from the next session.
  return digest.text;
};

/**
 * What a session's start in `cwd` says of the `whose` rules: `{given, text}`, `text` '' for nothing
 * to say, and `given` when the session then has those rules, or there are none. A server out of
 * reach gives nothing, and a file written before stays.
 */
export const accountRules = async (
  conn,
  whose,
  {cwd, harness = harnessOf(), deadline, env = process.env}
) => {
  const ask = (path, opts) => call(conn, path, {...opts, deadline, env});
  if (whose === 'team') {
    const top = topOf(cwd, deadline);
    const {given, digest, text} = await teamRulesFor(ask, () =>
      top ? addressesAt(top, deadline) : []
    );
    return {given, text: digest ? await inContext(ask, whose, digest, harness) : text};
  }
  const answer = await ask('/rules/me');
  if (answer?.status === 404) {
    if (harness?.rulesFolder) rmSync(rulesFileOf(env), {force: true});
    return {given: true, text: ''};
  }
  const digest = digestFrom(answer);
  if (digest === null) return {given: false, text: ''};
  const text = harness?.rulesFolder
    ? await inFile(ask, digest, env)
    : await inContext(ask, whose, digest, harness);
  return {given: true, text};
};

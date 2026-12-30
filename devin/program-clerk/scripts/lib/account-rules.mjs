// Each harness gets the fullest text it takes at a start: the person's rules as a file in Claude
// Code's rules folder, the rest whole within `contextMax`, else the server's short form.

import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {identityOf, remoteOf, topOf} from './checkout.mjs';
import {readText, writePrivate} from './common.mjs';
import {harnessOf} from './harness.mjs';
import {homeFolderOf} from './home-folder.mjs';
import {call, jsonOf} from './call.mjs';
import {keepRules, keptRules, watched} from './kept-rules.mjs';
import {SETTINGS_PATH, isTeams, readSettings, teamRepositoriesOf} from './settings.mjs';

const TITLES = {team: "The team's rules", me: "The person's rules, for every project"};

export const RULES_ABOVE = Object.keys(TITLES);

export const FULL_RULES_MAX = 100_000;

export const claudeFolderOf = (env = process.env) =>
  env.CLAUDE_CONFIG_DIR || join(homeFolderOf(env), '.claude');

const rulesFolderOf = env => join(claudeFolderOf(env), 'rules', 'program-clerk');

// Never the team's: every project on the machine loads this file.
export const rulesFileOf = (env = process.env) => join(rulesFolderOf(env), 'me.md');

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

export const addressesAt = (top, deadline) => {
  const {identity, from} = identityOf(top, deadline);
  return from === 'origin' ? [identity] : [identity, remoteOf(top, deadline)];
};

// `{given, digest, text}`: `digest` is null when no identity is listed, and `given` false when the
// rules are not this repository's or could not be read.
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

const wholeOf = (harness, whose, path, body) => {
  const whole = `[pc] ${TITLES[whose]}, from ${path}:\n\n${body}`;
  return whole.length < harness.contextMax ? whole : null;
};

/** Whether a harness's start gives its model the whole of the person's note, whose text this is. */
export const givesWhole = (harness, path, note) => {
  const body = note.replace(FRONTMATTER, '').trim();
  return body.length <= FULL_RULES_MAX && wholeOf(harness, 'me', path, body) !== null;
};

// In the hook's answer: whole where it fits, its closing line break counted, else short.
const inContext = async (ask, whose, digest, harness) => {
  if (!harness?.contextMax) return digest.text;
  const body = await fullOf(ask, digest);
  if (body === null || body === digest.text) return digest.text;
  return wholeOf(harness, whose, digest.path, body) ?? digest.text;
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

const currentRules = async (ask, whose, {top, harness, deadline, env}) => {
  if (whose === 'team') {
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

// `given`: the session has the rules as they are now, or there are none. A server out of reach leaves Claude
// Code's file as it was, and elsewhere gives the rules that the last start here got, not as given, so
// `/pickup` gives the current ones.
export const accountRules = async (
  conn,
  whose,
  {cwd, harness = harnessOf(), deadline, env = process.env}
) => {
  const {ask, seen} = watched((path, opts) => call(conn, path, {...opts, deadline, env}));
  const top = whose === 'team' ? topOf(cwd, deadline) : '';
  const found = await currentRules(ask, whose, {top, harness, deadline, env});
  if (whose === 'me' && harness?.rulesFolder) return found;
  const at = {whose, place: top, harness};
  if (seen.isSure) keepRules(conn, at, found.given ? found.text : '', env);
  if (found.given || !seen.isOut) return found;
  return {given: false, text: keptRules(conn, at, env)};
};

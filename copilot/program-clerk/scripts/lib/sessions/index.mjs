// What the plugin reads of each harness's own files, behind one interface.
//
// `name`: what a person calls the harness. `sessionsFor` a checkout's folders: `{id, changed}` for every session that may be one of its own, `changed`
// the milliseconds of its last change, with what the reader needs to find it again. `read` one of them:
// its lines as `{at, said}` and `{replied}`, or null for another folder's session or a program's.
// `isPersons`: whether a person typed in one there, by the little that says so. `command`: how a
// person types the plugin's `/pc`. `marksPastes`: the lines leave out what the person pasted, so a quote of them is theirs to share.
// `lacks`, where a reader needs more than any Node: what is missing here, in a sentence, '' for nothing.
// `compressed`, where a harness compresses old sessions: the ones no reader here opens, as `sessionsFor` has them.
// `keeps`, where a harness has apps whose sessions are elsewhere: whether this session is one it reads.
// `usageSince` a time in the session a script runs in, null where the harness keeps no tokens, and
// `lastModelOf` it.
//
// `agentsModelOf` a job: the model the person chose for the agents the harness starts, '' for none, and
// `agentsModel` the setting's name. `agentModelOf`: the name a call that starts an agent takes for a
// model, '' for none. `noModelInCall`, where the harness's version decides: why such a call can't name
// one here, '' where it can; a harness where no version can has none of the three, nor `lastModelOf`.
// `sweepLead`: the model the sweep's lead runs on, '' for the session's.
// `ruleFiles`: the files of rules it loads in a checkout, each with the name anyone on the team can
// read, since an Inbox item can carry it.

import {readText} from '../common.mjs';
import {sessions as antigravity} from './antigravity.mjs';
import {sessions as claudeCode} from './claude-code.mjs';
import {sessions as codex} from './codex.mjs';
import {sessions as copilot} from './copilot.mjs';
import {sessions as devin} from './devin.mjs';
import {sessions as goose} from './goose.mjs';
import {sessions as grok} from './grok.mjs';
import {sessions as kiro} from './kiro.mjs';
import {sessions as opencode} from './opencode.mjs';

const BY_HARNESS = new Map([
  ['claude-code', claudeCode],
  ['codex', codex],
  ['copilot', copilot],
  ['antigravity', antigravity],
  ['opencode', opencode],
  ['devin', devin],
  ['goose', goose],
  ['grok', grok],
  ['agent-plugins', kiro]
]);

/** The harnesses whose sessions the plugin reads, as a person calls them. */
export const READ_NAMES = [...BY_HARNESS.values()].map(({name}) => name);

/**
 * The files of rules that are the person's alone, which an agent loads in every project: `{file, path, text}`
 * for each that holds any, once where two of the names lead to one.
 */
export const ownFilesOf = (harness, env = process.env) =>
  (BY_HARNESS.get(harness.name)?.ruleFiles('', env) ?? [])
    .filter(([file]) => file.startsWith('~/'))
    .map(([file, path]) => ({file, path, text: readText(path)}))
    .filter(({text}, i, all) => text.trim() && all.findIndex(other => other.text === text) === i);

/** Null for a harness whose files the plugin doesn't read, and in an app of one that keeps its own. */
export const readerOf = (harness, env = process.env) => {
  const reader = BY_HARNESS.get(harness.name) ?? null;
  return reader?.keeps?.(env) === false ? null : reader;
};

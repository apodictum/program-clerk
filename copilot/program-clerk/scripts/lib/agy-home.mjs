// Antigravity's CLI: its folder, whether a person is there to answer, and their rules on commands. Its files
// say what was typed, and not whether it asks, so its own process does, above the hook's.

import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, join} from 'node:path';
import {processAbove} from './process-above.mjs';

// A run with no one to ask, one that asks nothing, and settings of its own, which can say either.
const FLAG =
  /\s(?:-p|--(?:print|prompt|input-format|dangerously-skip-permissions|settings))(?:[=\s]|$)/;

/** The CLI's own folder, in the person's home folder. */
export const cliFolderOf = home => join(home, '.gemini', 'antigravity-cli');

const settingsIn = home => {
  let text;
  try {
    text = readFileSync(join(cliFolderOf(home), 'settings.json'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  return JSON.parse(text);
};

const cliAbove = above => processAbove(args => basename(args.split(/\s/)[0]) === 'agy', above);

/**
 * Whether Antigravity's CLI would put a question to the person in this session now. A headless run takes
 * a hook's question for a refusal, and one that asks nothing runs the command as if it had a Yes. When
 * that can't be told, the answer is no, which leaves the questions to Antigravity.
 */
export const canAskInAgy = ({home = homedir(), ...above} = {}) => {
  const cli = cliAbove(above);
  // `+`: in the foreground of a terminal
  if (!cli?.stat.includes('+') || FLAG.test(cli.args)) return false;
  try {
    return settingsIn(home).toolPermission !== 'always-proceed';
  } catch {
    return false;
  }
};

// A rule that opens with the plain name of another program than `node`.
const OTHER = /^command\((?!regex:|\S*node)[\w./-]+(?:\s|\)$)/;

/**
 * Whether a rule of the person's to deny `node`, or to ask about it, could be there. Some accounts have
 * one list of rules for commands in the sandbox and one for those outside, and the hook's answer takes a
 * script out, past the first list. Where nothing can tell, the answer is yes.
 */
export const yieldsInAgy = ({home = homedir(), ...above} = {}) => {
  const cli = cliAbove(above);
  if (cli === null || /\s--settings[=\s]/.test(cli.args)) return true;
  try {
    const {deny = [], ask = []} = settingsIn(home).permissions ?? {};
    return [...deny, ...ask].some(rule => rule.startsWith('command(') && !OTHER.test(rule));
  } catch {
    return true;
  }
};

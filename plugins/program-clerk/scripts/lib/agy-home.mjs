// Antigravity's CLI: its folder, and whether a person is there to answer. Its files say what was typed,
// and not whether it asks, so its own process does, above the hook's.

import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, join} from 'node:path';

// A shell stands between the CLI and the hook.
const ABOVE = 4;
// A run with no one to ask, one that asks nothing, and settings of its own, which can say either.
const FLAG =
  /\s(?:-p|--(?:print|prompt|input-format|dangerously-skip-permissions|settings))(?:[=\s]|$)/;

const processOf = pid => {
  const said = execFileSync('ps', ['-o', 'ppid=,stat=,args=', '-p', String(pid)], {
    encoding: 'utf8',
    timeout: 1000
  });
  const [, parent, stat, args] = /^\s*(\d+)\s+(\S+)\s+(.*)/.exec(said);
  return [Number(parent), stat, args];
};

/** The CLI's own folder, in the person's home folder. */
export const cliFolderOf = home => join(home, '.gemini', 'antigravity-cli');

const asksNothing = home => {
  let text;
  try {
    text = readFileSync(join(cliFolderOf(home), 'settings.json'), 'utf8');
  } catch (error) {
    return error.code !== 'ENOENT';
  }
  return JSON.parse(text).toolPermission === 'always-proceed';
};

/**
 * Whether Antigravity's CLI would put a question to the person in this session now. A headless run takes
 * a hook's question for a refusal, and one that asks nothing runs the command as if it had a Yes. When
 * that can't be told, the answer is no, which leaves the questions to Antigravity.
 */
export const canAskInAgy = ({
  home = homedir(),
  pid = process.ppid,
  processOf: read = processOf
} = {}) => {
  try {
    for (let i = 0; i < ABOVE && pid > 1; ++i) {
      const [parent, stat, args] = read(pid);
      if (basename(args.split(/\s/)[0]) === 'agy')
        // `+`: in the foreground of a terminal
        return stat.includes('+') && !FLAG.test(args) && !asksNothing(home);
      pid = parent;
    }
  } catch {
    // no `ps`, or settings that don't parse
  }
  return false;
};

// A process above the plugin's hook: a harness's own, with what it was started with.

import {execFileSync} from 'node:child_process';

/** A process's parent, its state, and its whole command line; throws where no `ps` says them. */
export const processOf = pid => {
  // `-ww`: with no terminal, macOS cuts a line at 79 characters.
  const said = execFileSync('ps', ['-ww', '-o', 'ppid=,stat=,args=', '-p', String(pid)], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 1000
  });
  const [, parent, stat, args] = /^\s*(\d+)\s+(\S+)\s+([^]*)/.exec(said);
  return [Number(parent), stat, args.trimEnd()];
};

// Shells, and more processes of the harness's, stand between it and the hook.
const ABOVE = 6;

/** The nearest process above the hook whose command line `isIt` takes, or null, as where nothing can tell. */
export const processAbove = (isIt, {pid = process.ppid, processOf: read = processOf} = {}) => {
  try {
    for (let i = 0; i < ABOVE && pid > 1; ++i) {
      const [parent, stat, args] = read(pid);
      if (isIt(args)) return {stat, args};
      pid = parent;
    }
  } catch {
    // no `ps`
  }
  return null;
};

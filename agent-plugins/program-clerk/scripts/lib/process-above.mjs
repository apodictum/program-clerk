// A process above the plugin's hook: a harness's own, with what it was started with.

import {execFileSync} from 'node:child_process';

/** A process's parent, its state, and its command line; throws where there is no `ps`. */
export const processOf = pid => {
  const said = execFileSync('ps', ['-o', 'ppid=,stat=,args=', '-p', String(pid)], {
    encoding: 'utf8',
    timeout: 1000
  });
  const [, parent, stat, args] = /^\s*(\d+)\s+(\S+)\s+(.*)/.exec(said);
  return [Number(parent), stat, args];
};

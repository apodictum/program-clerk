// A harness's own terminal interface, driven through tmux: what a person types, and what they see.

import {execFileSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';

/** `name`: one for each that is open beside another. */
export const terminal = (name = 'stage') => {
  // A server a start: the last one may still be closing its socket.
  let starts = 0;
  const tmux = (...args) =>
    execFileSync('tmux', ['-L', `${name}-${starts}`, ...args], {encoding: 'utf8'});
  return {
    start: (command, {cwd, env}) => {
      ++starts;
      tmux(
        ...['new-session', '-d', '-s', 't', '-x', '160', '-y', '50', '-c', cwd, 'env'],
        ...Object.entries(env).map(([name, value]) => `${name}=${value}`),
        ...command
      );
    },
    press: key => tmux('send-keys', '-t', 't', key),
    pid: () => Number(tmux('list-panes', '-t', 't', '-F', '#{pane_pid}')),
    enter: async text => {
      tmux('send-keys', '-t', 't', '-l', text);
      await sleep(500);
      tmux('send-keys', '-t', 't', 'Enter');
    },
    screen: () =>
      tmux('capture-pane', '-p', '-t', 't')
        .split(/\r?\n/)
        .map(line => line.trimEnd())
        .filter(Boolean)
        .join('\n'),
    stop: () => {
      try {
        tmux('kill-server');
      } catch {
        // none runs: what it ran has ended, or it was stopped before
      }
    }
  };
};

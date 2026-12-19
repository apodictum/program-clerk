// A harness's own terminal interface, driven through tmux: what a person types, and what they see.

import {execFileSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';

const SHOWN_MS = 10_000;
const TRIES = 3;
const oneLine = text => text.replace(/\s+/g, ' ').trim();

/** `name`: one for each that is open beside another. */
export const terminal = (name = 'stage') => {
  // A server a start: the last one may still be closing its socket.
  let starts = 0;
  const tmux = (...args) =>
    execFileSync('tmux', ['-L', `${name}-${starts}`, ...args], {encoding: 'utf8'});
  const screen = () =>
    tmux('capture-pane', '-p', '-t', 't')
      .split(/\r?\n/)
      .map(line => line.trimEnd())
      .filter(Boolean)
      .join('\n');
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
    // A harness that is still starting drops what is typed, so Enter waits until the text shows. Some show a
    // command without its `!`, and a long text in a form of their own, which is typed once.
    enter: async text => {
      const head = oneLine(text.replace(/^!/, '')).slice(0, 40);
      const times = () => oneLine(screen()).split(head).length;
      const before = times();
      for (let tries = head.length < 40 ? TRIES : 1; tries > 0; --tries) {
        tmux('send-keys', '-t', 't', '-l', text);
        const typed = Date.now();
        do await sleep(500);
        while (times() <= before && Date.now() - typed < SHOWN_MS);
        if (times() > before) break;
        if (tries > 1) tmux('send-keys', '-t', 't', 'C-u');
      }
      tmux('send-keys', '-t', 't', 'Enter');
    },
    screen,
    stop: () => {
      try {
        tmux('kill-server');
      } catch {
        // none runs: what it ran has ended, or it was stopped before
      }
    }
  };
};

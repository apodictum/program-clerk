// A log's lines as rows, one JSON object a line.

import {closeSync, openSync, readSync, statSync} from 'node:fs';
import {readText} from '../common.mjs';
import {jsonOf} from '../http.mjs';

/** A session kept in a file, as `sessionsFor` gives it. */
export const filed = ({id, file}) => ({id, file, changed: statSync(file).mtimeMs});

// The first lines say whose a session is, and the person's first message stands within them.
const HEAD_BYTES = 262_144;

export const rowsIn = (text, wanted) =>
  text
    .split(/\r?\n/)
    .filter(line => wanted.test(line))
    .map(jsonOf)
    .filter(Boolean);

export const rowsOf = (file, wanted) => rowsIn(readText(file), wanted);

/**
 * Whether a log's last turn has ended, by the types of its rows that start or end one. An end with no
 * `start` before it gives undefined: an update may have renamed the start, and a turn may run unseen.
 */
export const lastEnded = (types, start) => {
  if (types.at(-1) === start) return false;
  return types.at(-2) === start ? true : undefined;
};

/** What several turns come to: false while one runs, undefined where one doesn't say. */
export const allEnded = ended => {
  if (ended.includes(false)) return false;
  return ended.includes(undefined) ? undefined : true;
};

/** The text a log starts with, its last line cut short. */
export const headOf = file => {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(HEAD_BYTES);
    return head.toString('utf8', 0, readSync(fd, head, 0, HEAD_BYTES, 0));
  } finally {
    closeSync(fd);
  }
};

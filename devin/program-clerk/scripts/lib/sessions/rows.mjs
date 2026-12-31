// A log's lines as rows, one JSON object a line.

import {closeSync, fstatSync, openSync, readSync, statSync} from 'node:fs';
import {readText} from '../common.mjs';
import {jsonOf} from '../call.mjs';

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

const BLOCK_BYTES = 65_536;

/**
 * The last `count` rows of a log whose line matches `wanted`, and that `isRow` takes, in the log's order. It is
 * read from its end, `block` bytes at a time, since a log can run to hundreds of megabytes.
 */
export const lastRowsOf = (file, wanted, count, {isRow = () => true, block = BLOCK_BYTES} = {}) => {
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch {
    return [];
  }
  const rows = [];
  // What was read of a line whose start is still to come, its last piece first.
  let cut = [];
  try {
    for (let end = fstatSync(fd).size; end > 0 && rows.length < count;) {
      const start = Math.max(0, end - block);
      const piece = Buffer.alloc(end - start);
      const read = piece.subarray(0, readSync(fd, piece, 0, piece.length, start));
      end = start;
      const lineAt = start === 0 ? 0 : read.indexOf('\n') + 1;
      if (start > 0 && lineAt === 0) {
        cut.push(read);
        continue;
      }
      const text = Buffer.concat([read.subarray(lineAt), ...cut.toReversed()]).toString('utf8');
      cut = [read.subarray(0, lineAt)];
      for (const line of text.split(/\r?\n/).reverse()) {
        const row = wanted.test(line) ? jsonOf(line) : null;
        if (row && isRow(row)) rows.push(row);
        if (rows.length === count) break;
      }
    }
  } finally {
    closeSync(fd);
  }
  return rows.reverse();
};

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

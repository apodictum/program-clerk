import {closeSync, openSync, readSync} from 'node:fs';

// The MCP tools under either name: a user's own registration, or this plugin's server.
const TOOL = /^mcp__(?:plugin_program-clerk_)?program-clerk__(.+)$/;
const ONE_PATH = new Set([
  'write_file',
  'append',
  'replace',
  'replace_section',
  'insert_item',
  'remove_item',
  'update_piece',
  'delete_file',
  'split',
  'join',
  'restore'
]);
const NOTE = /^[a-z0-9][A-Za-z0-9._/-]*\.md$/;

const pathsOf = use => {
  const input = use.input ?? {};
  const tool = TOOL.exec(use.name ?? '')?.[1];
  if (tool && ONE_PATH.has(tool)) return [input.path];
  if (tool === 'supersede') return [input.oldPath, input.newPath ?? input.oldPath];
  if (tool === 'move_item') return [input.fromPath, input.toPath];
  if (tool === 'move') return [input.from, input.to];
  if (use.name !== 'Bash' || typeof input.command !== 'string') return [];
  // A put script's writes, and a curl wrapper's PUT or DELETE of a note.
  return [
    ...input.command.matchAll(/-put\.mjs +([^ ]+\.md) +--(?:fm|append|replace)/g),
    ...input.command.matchAll(/[a-z]+-curl +\/notes\/([^ ?]+\.md) +-X +(?:PUT|DELETE)/g)
  ].map(match => match[1]);
};

// What a row that `pathsOf` finds a path in holds: the rest of a long session is never parsed.
const MARKS = ['program-clerk__', '-put.mjs', '-curl'];

const PIECE = 256 * 1024;

// Whole lines, a piece of the file at a time, until `until`; none for a file that can't be read.
const piecesOf = function* (file, until) {
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch {
    return;
  }
  try {
    const piece = Buffer.allocUnsafe(PIECE);
    let cut = [];
    while (Date.now() < until) {
      const read = piece.subarray(0, readSync(fd, piece));
      if (read.length === 0) break;
      const end = read.lastIndexOf('\n') + 1;
      if (end > 0) {
        yield Buffer.concat([...cut, read.subarray(0, end)]);
        cut = [];
      }
      if (end < read.length) cut.push(Buffer.from(read.subarray(end)));
    }
    if (cut.length > 0) yield Buffer.concat(cut);
  } finally {
    closeSync(fd);
  }
};

const rowsOf = function* (piece, holds = () => true) {
  for (const line of piece.toString('utf8').split(/\r?\n/)) {
    if (!line || !holds(line)) continue;
    try {
      yield JSON.parse(line);
    } catch {
      // cut short, or no JSON
    }
  }
};

/** When the session began, by its transcript's first row with a time; '' for none. */
export const startedIn = (file, until) => {
  for (const piece of piecesOf(file, until))
    for (const row of rowsOf(piece))
      if (typeof row?.timestamp === 'string') return row.timestamp.slice(0, 19) + 'Z';
  return '';
};

/** The notes the session wrote, as far as `until` lets its transcript be read. */
export const wroteIn = (file, until) => {
  const wrote = new Set();
  for (const piece of piecesOf(file, until)) {
    if (!MARKS.some(mark => piece.includes(mark))) continue;
    for (const row of rowsOf(piece, line => MARKS.some(mark => line.includes(mark)))) {
      const content = row?.message?.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (part?.type !== 'tool_use') continue;
        for (const path of pathsOf(part))
          if (typeof path === 'string' && NOTE.test(path)) wrote.add(path);
      }
    }
  }
  return [...wrote].sort().slice(0, 20);
};

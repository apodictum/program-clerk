// Pure: a Markdown text's lines, each with whether it is of a code fence.

const FENCE = /^ {0,3}(`{3,}|~{3,})([^`]*)$/;

/** Each line as `{line, whole, index, fenced}`: `fenced` for a line of a code fence, its marks included. */
export const linesOf = text => {
  const lines = [];
  let fence = null;
  for (const {0: whole, index} of text.matchAll(/[^\n]+\n?|\n/g)) {
    const line = whole.trimEnd();
    const mark = FENCE.exec(line);
    lines.push({line, whole, index, fenced: fence !== null || mark !== null});
    if (fence === null) fence = mark?.[1] ?? null;
    else if (mark?.[1].startsWith(fence) && mark[2].trim() === '') fence = null;
  }
  return lines;
};

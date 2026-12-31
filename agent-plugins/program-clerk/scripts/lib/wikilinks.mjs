// Pure: the links of a note's text, as the server reads them.

const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)/;
// A run of backticks that opens no span matches alone, or each of its own would be tried.
const SPAN = /`+([^`\n]+`+)?/g;
const LINK = /\[\[([^\]\n|[]+)(\]\]|\|)/g;

// A fence ends on a line of its own mark, at least as long, with nothing after it. One that nothing ends
// hides nothing.
const withoutCode = text => {
  const kept = [];
  let open = null;
  for (const line of text.split(/\r?\n/)) {
    const [, marks = '', rest = ''] = FENCE.exec(line) ?? [];
    if (open === null) {
      if (marks.startsWith('~') || (marks && !rest.includes('`'))) open = {marks, at: kept.length};
    } else if (marks.startsWith(open.marks) && !rest.trim()) {
      kept.length = open.at;
      open = null;
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n').replace(SPAN, (run, span) => (span ? ' '.repeat(run.length) : run));
};

/** The targets of a text's `[[target]]` and `[[target|shown]]` links, but for a heading of its own. */
export const linksIn = text => {
  const plain = withoutCode(text);
  const targets = [];
  let past = 0;
  // The next `]`, looked for once however many links run up to it.
  let close = -1;
  for (const {0: link, 1: target, 2: end, index} of plain.matchAll(LINK)) {
    if (index < past) continue;
    if (end === '|') {
      const from = index + link.length;
      if (close < from) close = plain.indexOf(']', from);
      if (close < 0) break;
      if (plain[close + 1] !== ']') continue;
      past = close + 2;
    }
    const name = target.trim();
    if (name && !name.startsWith('#')) targets.push(name);
  }
  return targets;
};

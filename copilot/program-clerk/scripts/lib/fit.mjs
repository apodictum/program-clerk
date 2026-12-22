// Pure: a text of headings, lists, and paragraphs, cut until it fits.

import {BULLET} from './style.mjs';

// A line alone in its run is shortened down to this, and then dropped.
const LINE_MIN = 200;
const KEPT_OF_LINE = 0.8;

const LEADS = {bullet: '- ', indented: '  ', plain: ''};

const kindOf = line => {
  if (line.trim() === '' || line.startsWith('#')) return null;
  if (BULLET.test(line)) return 'bullet';
  return /^\s/.test(line) ? 'indented' : 'plain';
};

// Lines of one kind in a row; a heading or a blank line is a run by itself that is never cut.
const runsOf = text => {
  const runs = [];
  for (const line of text.split(/\r?\n/)) {
    const kind = kindOf(line);
    const last = runs.at(-1);
    if (kind !== null && last?.kind === kind) last.lines.push(line);
    else runs.push({kind, lines: [line], dropped: 0, isShortened: false});
  }
  return runs;
};

const sizeOf = ({lines}) => lines.reduce((size, line) => size + line.length, 0);

const textOf = runs =>
  runs
    .flatMap(({kind, lines, dropped, isShortened}) => [
      ...lines.map(line => (isShortened ? `${line}… (cut here)` : line)),
      ...(dropped > 0 ? [`${LEADS[kind]}and ${dropped} more, cut here`] : [])
    ])
    .join('\n');

const cutOf = runs =>
  runs.reduce((cut, {dropped, isShortened}) => cut + dropped + (isShortened ? 1 : 0), 0);

const cutLast = run => {
  const [line] = run.lines;
  if (run.lines.length === 1 && line.length > LINE_MIN) {
    run.lines[0] = line.slice(0, Math.floor(line.length * KEPT_OF_LINE));
    run.isShortened = true;
    return;
  }
  run.lines.pop();
  run.isShortened = false;
  ++run.dropped;
};

/**
 * `{text, cut}`: the text, and how many of its lines were dropped or shortened until `fits(text, cut)`. The
 * longest list or paragraph loses its last line first, since a list's most urgent lines open it.
 */
export const fitted = (text, {fits}) => {
  if (fits(text, 0)) return {text, cut: 0};
  const runs = runsOf(text);
  for (;;) {
    const [longest] = runs
      .filter(({kind, lines}) => kind !== null && lines.length > 0)
      .toSorted((a, b) => sizeOf(b) - sizeOf(a));
    if (longest === undefined) break;
    cutLast(longest);
    if (fits(textOf(runs), cutOf(runs))) break;
  }
  return {text: textOf(runs), cut: cutOf(runs)};
};

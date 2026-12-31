// Pure: a text of headings, lists, and paragraphs, cut until it fits.

import {BULLET} from './style.mjs';

// A line alone in its run is shortened down to this, and then dropped.
const LINE_MIN = 200;
const KEPT_OF_LINE = 0.8;

const SHORTENED = '… (cut here)';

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
    if (kind !== null && last?.kind === kind) {
      last.lines.push(line);
      last.size += line.length;
    } else runs.push({kind, lines: [line], size: line.length, dropped: 0, isShortened: false});
  }
  return runs;
};

const noteOf = ({kind, dropped}) => `${LEADS[kind]}and ${dropped} more, cut here`;

const textOf = runs =>
  runs
    .flatMap(run => [
      ...run.lines.map(line => (run.isShortened ? line + SHORTENED : line)),
      ...(run.dropped > 0 ? [noteOf(run)] : [])
    ])
    .join('\n');

// What a run gives the text, each line with its end.
const lengthOf = run =>
  run.size +
  run.lines.length +
  (run.isShortened ? SHORTENED.length : 0) +
  (run.dropped > 0 ? noteOf(run).length + 1 : 0);

const cutOf = runs =>
  runs.reduce((cut, {dropped, isShortened}) => cut + dropped + (isShortened ? 1 : 0), 0);

const cutLast = run => {
  const line = run.lines.pop();
  run.size -= line.length;
  run.isShortened = run.lines.length === 0 && line.length > LINE_MIN;
  if (!run.isShortened) {
    ++run.dropped;
    return;
  }
  const kept = line.slice(0, Math.floor(line.length * KEPT_OF_LINE));
  run.lines.push(kept);
  run.size += kept.length;
};

const copyOf = run => ({...run, lines: [...run.lines]});

// Every cut there is, in order, each with the run it shortens and what it saves: the longest run is cut
// first, and the first of two as long. A run only gets shorter, so its size before a cut gives the order.
const cutsOf = runs => {
  const cuts = [];
  for (const [index, run] of runs.entries()) {
    if (run.kind === null) continue;
    const left = copyOf(run);
    while (left.lines.length > 0) {
      const {size} = left;
      const length = lengthOf(left);
      cutLast(left);
      cuts.push({index, size, saved: length - lengthOf(left)});
    }
  }
  return cuts.sort((a, b) => b.size - a.size);
};

// How many cuts to stop after. The line that counts what was dropped can be longer than what it stands for,
// so only a text shorter than all before it can be the first that fits.
const stopsOf = cuts => {
  const stops = [];
  let saved = 0;
  let most = 0;
  for (const [i, cut] of cuts.entries()) {
    saved += cut.saved;
    if (saved <= most) continue;
    most = saved;
    stops.push(i + 1);
  }
  return stops;
};

/**
 * `{text, cut}`: the text, and how many of its lines were dropped or shortened until `fits(text, cut)`. The
 * longest list or paragraph loses its last line first, since a list's most urgent lines open it. When
 * nothing fits, the shortest text there is. `fits` is asked about a few texts alone, so a text shorter than
 * one that fits must fit too.
 */
export const fitted = (text, {fits}) => {
  if (fits(text, 0)) return {text, cut: 0};
  const runs = runsOf(text);
  const cuts = cutsOf(runs);
  const stops = stopsOf(cuts);
  if (stops.length === 0) return {text, cut: 0};
  const after = count => {
    const left = runs.map(copyOf);
    for (const {index} of cuts.slice(0, count)) cutLast(left[index]);
    return {text: textOf(left), cut: cutOf(left)};
  };
  let from = 0;
  let to = stops.length - 1;
  while (from < to) {
    const middle = (from + to) >> 1;
    const tried = after(stops[middle]);
    if (fits(tried.text, tried.cut)) to = middle;
    else from = middle + 1;
  }
  return after(stops[to]);
};

// Whether a text an agent wrote repeats the words of another. An agent told to use its own words mostly
// does, and a promise about what a team reads can't rest on that.

import {linesOf} from './markdown.mjs';

// Measured on two real runs of `/pc rules`: no fair finding shares so many words in a row with the
// person's rules, and some share seven.
const RUN = 8;
const SENTENCE_MIN = 5;

// A path is one word, however many it is made of. A word is its letters and digits alone, since an agent
// writes another apostrophe or hyphen than the person did.
const wordsOf = text =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .split(/\s+/)
    .map(word => word.replace(/[^\p{L}\p{N}]+/gu, ''))
    .filter(Boolean);

const runsOf = words =>
  words.length < RUN
    ? []
    : Array.from({length: words.length - RUN + 1}, (_, i) => words.slice(i, i + RUN).join(' '));

const ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const HEADING = /^\s*#{1,6}\s/;

// What stands alone with no stop to end it: a heading, a list's item, a table's cell, and a line of code.
const blocksOf = text => {
  const blocks = [''];
  for (const {line, fenced} of linesOf(text)) {
    if (!fenced && line.trimStart().startsWith('|')) {
      for (const cell of line.split('|')) blocks.push(cell);
      blocks.push('');
      continue;
    }
    const alone = fenced || HEADING.test(line);
    if (alone || line.trim() === '' || ITEM.test(line)) blocks.push('');
    blocks[blocks.length - 1] += ` ${line}`;
    if (alone) blocks.push('');
  }
  return blocks;
};

const sentencesOf = text =>
  blocksOf(text)
    .flatMap(block => block.split(/[.!?:;](?=\s|$)/))
    .map(wordsOf)
    .filter(words => words.length >= SENTENCE_MIN && words.length < RUN)
    .map(words => words.join(' '));

const SENTENCES = new Intl.Segmenter('und', {granularity: 'sentence'});
// Past this, words typed with no stop are no sentence.
const SENTENCE_MAX = 300;

/** Whether a quote is one sentence at most, which is all that a team is told it reads of a person's words. */
export const isSentence = quote =>
  quote.length <= SENTENCE_MAX && [...SENTENCES.segment(quote)].length <= 1;

/**
 * Tells of a text whether it repeats `own`: as many words in a row as no two texts share by chance, or a
 * whole short sentence. What `shared` says too is no secret.
 */
export const repeats = (own, shared) => {
  const known = new Set(runsOf(wordsOf(shared)));
  const runs = new Set(runsOf(wordsOf(own)).filter(run => !known.has(run)));
  const spaced = words => ` ${words.join(' ')} `;
  const said = spaced(wordsOf(shared));
  const sentences = [...new Set(sentencesOf(own))]
    .map(one => ` ${one} `)
    .filter(one => !said.includes(one));
  return text => {
    const words = wordsOf(text);
    const line = spaced(words);
    return runsOf(words).some(run => runs.has(run)) || sentences.some(one => line.includes(one));
  };
};

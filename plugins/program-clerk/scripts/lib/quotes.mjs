// Whether a text an agent wrote repeats the words of another. An agent told to use its own words mostly
// does, and a promise about what a team reads can't rest on that.

// Measured on two real runs of `/pc rules`: no fair finding shares so many words in a row with the
// person's rules, and some share seven.
const RUN = 8;
const SENTENCE_MIN = 5;

// A path is one word, however many it is made of.
const wordsOf = text =>
  text
    .toLowerCase()
    .split(/\s+/)
    .map(word => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean);

const runsOf = words =>
  words.length < RUN
    ? []
    : Array.from({length: words.length - RUN + 1}, (_, i) => words.slice(i, i + RUN).join(' '));

const sentencesOf = text =>
  text
    .split(/[.!?:;](?=\s|$)|\r?\n\s*\r?\n/)
    .map(wordsOf)
    .filter(words => words.length >= SENTENCE_MIN && words.length < RUN)
    .map(words => words.join(' '));

/**
 * Tells of a text whether it repeats `own`: as many words in a row as no two texts share by chance, or a
 * whole short sentence. What `shared` says too is no secret.
 */
export const repeats = (own, shared) => {
  const known = new Set(runsOf(wordsOf(shared)));
  const runs = new Set(runsOf(wordsOf(own)).filter(run => !known.has(run)));
  const spaced = text => ` ${wordsOf(text).join(' ')} `;
  const said = spaced(shared);
  const sentences = [...new Set(sentencesOf(own))].filter(one => !said.includes(` ${one} `));
  return text =>
    runsOf(wordsOf(text)).some(run => runs.has(run)) ||
    sentences.some(one => spaced(text).includes(` ${one} `));
};

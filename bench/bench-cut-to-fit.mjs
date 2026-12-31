import {fitted} from '../plugins/program-clerk/scripts/lib/fit.mjs';
import {styledOf} from '../plugins/program-clerk/scripts/lib/style.mjs';

const MAX = 10_000;
// What the hook's own words around a digest add to it.
const AROUND = 700;
const SECTIONS = ['Upcoming', 'Open', 'Outside', 'Notes changed'];

const digestOf = lines =>
  [
    '# program-clerk',
    ...SECTIONS.flatMap((name, s) => [
      '',
      `## ${name}`,
      ...Array.from(
        {length: Math.round(lines / SECTIONS.length)},
        (_, i) =>
          `- **Item ${s}.${i}** of \`projects/p/queue/item-${i}.md\`: #${i} ${'and more of it '.repeat(i % 5)}`
      )
    ])
  ].join('\n');

export const params = [250, 500, 1000, 2000, 4000];

export default lines => {
  const digest = digestOf(lines);
  const fits = text => Math.max(text.length + AROUND, styledOf(text).length) <= MAX;
  return {
    'cut to fit': n => {
      let cut = 0;
      for (let i = 0; i < n; ++i) cut += fitted(digest, {fits}).cut;
      return cut;
    }
  };
};

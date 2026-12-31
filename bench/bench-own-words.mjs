import {repeats} from '../plugins/program-clerk/scripts/lib/quotes.mjs';

// One short sentence a rule, none of which the finding says.
const rulesOf = count =>
  Array.from({length: count}, (_, i) => `- Keep part ${i} out of report ${i * 7}.`).join('\n');
const FINDING = Array.from({length: 120}, (_, i) => `word${i}`).join(' ');

export const params = [100, 200, 400, 800, 1600];

export default count => {
  const isOwn = repeats(rulesOf(count), '');
  return {
    'own words': n => {
      let own = 0;
      for (let i = 0; i < n; ++i) own += isOwn(FINDING) ? 1 : 0;
      return own;
    }
  };
};

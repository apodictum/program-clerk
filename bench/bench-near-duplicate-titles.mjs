import {duplicateFindings} from '../plugins/program-clerk/scripts/lib/hygiene.mjs';

const WORDS =
  'account agent audit backlog budget cache check claim client commit config cut digest drift edge file fleet forge handoff hook index key lease limit link lint list log merge note page patch plan pool project queue read record release report retry rule scan server session sweep tag title token trial write'.split(
    ' '
  );

// The same titles at each run, 25 to 70 characters each, one in fifty a near copy of the one before it.
const titlesOf = count => {
  let seed = 1;
  const next = below => (seed = (seed * 48_271) % 2_147_483_647) % below;
  const titles = [];
  while (titles.length < count) {
    if (titles.length % 50 === 49) {
      titles.push(`${titles.at(-1)}s`);
      continue;
    }
    const length = 25 + next(46);
    let title = '';
    while (title.length < length) title += ` ${WORDS[next(WORDS.length)]}`;
    titles.push(title.trim());
  }
  return titles;
};

export const params = [250, 500, 1000, 2000, 4000];

export default count => {
  const notes = titlesOf(count).map((title, i) => ({filePath: `topics/${i}.md`, title}));
  return {
    'near-duplicate titles': n => {
      let found = 0;
      for (let i = 0; i < n; ++i) found += duplicateFindings(notes, notes).length;
      return found;
    }
  };
};

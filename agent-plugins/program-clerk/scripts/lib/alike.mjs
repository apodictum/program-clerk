// The rules of the account's other projects that may say what a new wish does already: the nearest by
// meaning, for the session to read, since a score tells no match from a miss.

import {jsonOf, refusalOf} from './http.mjs';
import {pool} from './pool.mjs';
import {firstParagraph, oneLine, sectionsOf} from './rules-cli.mjs';

// The rules stand among every other note that is near, so the search reads past those.
const HITS = 100;
const LETTERS = ['a', 'b', 'c'];
const LEAD_MAX = 800;
const RULES = /^projects\/([^/]+)\/feedback(?:\.md$|\/)/;

const answered = async (api, path, options) => {
  const answer = await api(path, options);
  if (answer === null) throw new Error('no answer from the server');
  if (answer.status !== 200) throw refusalOf(answer, 'the search');
  return answer;
};

const nearest = async (api, {title, rule}, own) => {
  const query = new URLSearchParams({
    ...{mode: 'semantic', limit: HITS},
    query: `${oneLine(title)}. ${oneLine(rule)}`
  });
  const answer = await answered(api, `/search/simple?${query}`, {method: 'POST'});
  if (answer.headers.get('search-fallback'))
    throw new Error('the server could not search by meaning');
  return (jsonOf(answer.text) ?? [])
    .flatMap(({filename, matches}) => {
      const project = RULES.exec(filename)?.[1];
      const heading = matches?.[0]?.at?.headings?.findLast(line => line.startsWith('## '));
      return project && project !== own && heading ? [{project, heading}] : [];
    })
    .slice(0, LETTERS.length);
};

/**
 * Each of the `wishes` that has rules near it in another project than `own`: `{at, title, rule, rules}`,
 * a rule as `{project, heading, body}`.
 */
export const alikeTo = async (api, wishes, own) => {
  const near = await pool(wishes.map(wish => () => nearest(api, wish, own)));
  const projects = [...new Set(near.flat().map(({project}) => project))];
  const notes = await pool(
    projects.map(name => async () => {
      const {text} = await answered(api, `/notes/projects/${name}/feedback.md`);
      return [name, sectionsOf(text)];
    })
  );
  const sections = new Map(notes);
  return wishes
    .map(({at, title, rule}, i) => ({
      ...{at, title: oneLine(title), rule: oneLine(rule)},
      rules: near[i].flatMap(({project, heading}) => {
        const held = sections.get(project).filter(section => section.heading === heading);
        return held.length === 1 && held[0].body ? [{project, heading, body: held[0].body}] : [];
      })
    }))
    .filter(({rules}) => rules.length);
};

const leadOf = body => {
  const lead = oneLine(firstParagraph(body));
  return lead.length > LEAD_MAX ? `${lead.slice(0, LEAD_MAX)}…` : lead;
};

/** What the session reads to say which rule is the same. */
export const listOfAlike = wishes => [
  'Nothing is filed yet: other projects have rules that may say what these wishes do. Compare each wish with the rules under it. A rule is the same when an agent that follows it does what the wish asks; the same subject is not enough. Then run this command again with --same=1a, the number and the letter of each that is the same, with commas between, or with --same=none. Judge it yourself: ask the person nothing.',
  ...wishes.flatMap(({title, rule, rules}, i) => [
    '',
    `${i + 1}. The wish "${title}": ${rule}`,
    ...rules.map(
      ({project, heading, body}, j) =>
        `   ${LETTERS[j]}. ${project}, "${heading.replace(/^#+\s*/, '')}": ${leadOf(body)}`
    )
  ])
];

/** The rule each wish is the same as, by the wish's place among the findings. */
export const sameIn = (said, wishes, usage) => {
  const refuse = why => {
    throw new TypeError(`${why}\n${usage}`);
  };
  const same = new Map();
  if (said.trim().toLowerCase() === 'none') return same;
  for (const pick of said.split(',').map(word => word.trim())) {
    const [, number, letter] =
      /^(\d+)([a-c])$/i.exec(pick) ?? refuse(`no rule of the list: ${pick}`);
    const wish = wishes[number - 1];
    const rule = wish?.rules[LETTERS.indexOf(letter.toLowerCase())];
    if (!rule) refuse(`no rule of the list: ${pick}`);
    if (same.has(wish.at)) refuse(`${number} has two: name the one that says it best`);
    same.set(wish.at, rule);
  }
  return same;
};

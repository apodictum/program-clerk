// A project's models: the first session on each, kept in the account, and a review of the project's
// rules filed when a newer version of a family it ran first runs there, since instructions written
// for one model can work against the next.

import {fileItem} from './queue.mjs';
import {jsonOf} from './http.mjs';

export const modelsPath = project => `projects/${project}/data/models.jsonl`;

/** A model's name without its context suffix (`[1m]`) and date stamp: a variant is one model. */
export const modelName = id =>
  id
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, '')
    .replace(/-\d{8}$/, '');

/** `{family, version}` of a name `claude-<family>-<major>-<minor>`, else null. */
export const familyOf = name => {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(name);
  return match ? {family: match[1], version: [Number(match[2]), Number(match[3] ?? 0)]} : null;
};

const newer = (a, b) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

/** The models a project's record names, in order; a line that does not parse is skipped. */
export const modelsOf = text =>
  text.split(/\r?\n/).flatMap(line => {
    const model = jsonOf(line)?.model;
    return typeof model === 'string' ? [model] : [];
  });

/** Whether `name`, not in `seen`, is newer than every version of its family there (one or more). */
export const reviewDue = (name, seen) => {
  const own = familyOf(name);
  if (own === null || seen.includes(name)) return false;
  const kin = seen.map(familyOf).filter(other => other?.family === own.family);
  return kin.length > 0 && kin.every(other => newer(own.version, other.version));
};

const reviewItem = (project, name, seen, day) => ({
  title: `Review ${project}'s rules for ${name}`,
  section: 'inbox',
  body: `Filed by Program Clerk's plugin at the first session in ${project} on ${name}, ${day}, a newer model than the project ran before (${seen.filter(other => familyOf(other)?.family === familyOf(name).family).join(', ')}). Rules written for one model can work against the next.

Review the rules in \`projects/${project}/feedback.md\`: keep a rule, or propose its rewording or its retirement with \`propose_rule\`, which the person accepts on the proposals page. Archive this item once the review is done.
`
});

// The project's rules: how many `feedback.md` holds, 0 with no such note, null when unread.
const rulesOf = async (api, project) => {
  const answer = await api(`/projects/${project}/rules`);
  if (answer?.status === 404) return 0;
  return answer?.status === 200 ? (jsonOf(answer.text)?.rules ?? 0) : null;
};

/**
 * Records `model` as the project's, and files the review when it is due and the project has rules.
 * `api` sends a request, as a hook's `call` does. Answers the name recorded, or null for none.
 */
export const recordModel = async (api, project, model, now = new Date()) => {
  const name = modelName(model);
  if (!name) return null;
  const path = `/data/${modelsPath(project)}`;
  const answer = await api(path);
  if (answer?.status !== 200 && answer?.status !== 404) return null;
  const seen = answer.status === 200 ? modelsOf(answer.text) : [];
  if (seen.includes(name)) return null;
  // Filed before the line: a run cut between them files again, and its title replaces the item.
  if (reviewDue(name, seen)) {
    // A project with no rules has none to review; rules unread leave the model for the next start.
    const rules = await rulesOf(api, project);
    if (rules === null) return null;
    if (rules > 0) {
      await fileItem(api, project, reviewItem(project, name, seen, now.toISOString().slice(0, 10)));
    }
  }
  const line = JSON.stringify({model: name, at: now.toISOString().slice(0, 19) + 'Z'}) + '\n';
  const appended = await api(path, {method: 'POST', body: line});
  return appended !== null && appended.status < 300 ? name : null;
};

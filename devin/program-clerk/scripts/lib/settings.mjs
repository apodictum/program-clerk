// The account's settings, the frontmatter of a note in a folder only an admin writes: a note any
// key could write would let one member's agent change how every member's sessions work.

import {addressOf} from './checkout.mjs';
import {jsonOf} from './http.mjs';

const SETTINGS_FOLDER = '_admin';
export const SETTINGS_PATH = `${SETTINGS_FOLDER}/settings.md`;

/**
 * The account's settings, `{}` with no such note, or null when they could not be read. `ask` sends a
 * request, as a hook's `call` or a script's `request` does.
 */
export const readSettings = async ask => {
  const answer = await ask('/notes/query', {
    method: 'POST',
    read: true,
    body: {folder: SETTINGS_FOLDER, limit: 100}
  });
  const items = answer?.status === 200 ? jsonOf(answer.text)?.items : undefined;
  if (!Array.isArray(items)) return null;
  return items.find(item => item?.path === SETTINGS_PATH)?.frontmatter ?? {};
};

/**
 * The addresses under `team_repositories`, a repository's or an owner's, each in `addressOf`'s form.
 * A host alone has no address, so no entry takes in every repository of a public forge.
 */
export const teamRepositoriesOf = settings => {
  const listed = settings.team_repositories;
  if (!Array.isArray(listed)) return [];
  return listed
    .filter(entry => typeof entry === 'string')
    .map(entry => addressOf(entry))
    .filter(Boolean);
};

/** Whether `identity`, a repository's address, is one of `listed`, or an owner's there. */
export const isTeams = (identity, listed) =>
  listed.some(entry => identity === entry || identity.startsWith(`${entry}/`));

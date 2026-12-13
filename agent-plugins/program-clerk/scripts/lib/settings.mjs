// The account's settings, the frontmatter of a note in a folder only an admin writes: a note any
// key could write would let one member's agent change how every member's sessions work.

import {addressOf} from './checkout.mjs';
import {jsonOf} from './http.mjs';

const SETTINGS_FOLDER = '_admin';
export const SETTINGS_PATH = `${SETTINGS_FOLDER}/settings.md`;

// `{}` with no such note, or null when they could not be read.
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

// A host alone has no address, so no entry takes in every repository of a public forge.
export const teamRepositoriesOf = settings => {
  const listed = settings.team_repositories;
  if (!Array.isArray(listed)) return [];
  return listed
    .filter(entry => typeof entry === 'string')
    .map(entry => addressOf(entry))
    .filter(Boolean);
};

export const isTeams = (identity, listed) =>
  listed.some(entry => identity === entry || identity.startsWith(`${entry}/`));

const MODEL = /^[A-Za-z0-9][\w.:/@-]*$/;
// The person's own: their harness's choice for the agents it starts.
const OWN = 'session';

/**
 * The account's default model for a job on this harness, under `models`; '' for none. A model's name
 * means something in one harness only.
 */
export const modelOf = (settings, harness, job) => {
  const name = settings?.models?.[harness]?.[job];
  return typeof name === 'string' && MODEL.test(name) && name !== OWN ? name : '';
};

/**
 * The model to start a job's agents with, and whose choice it is: the one named for the run, then the
 * person's own, then the account's default. The harness applies the person's own by itself, so that
 * one is ''.
 */
export const modelFor = async (ask, {harness, job, named, env}) => {
  if (named !== undefined) {
    if (!MODEL.test(named)) throw new TypeError(`no model's name: "${named}"`);
    return named === OWN ? {model: '', from: 'person'} : {model: named, from: 'command'};
  }
  if (env[harness.agentsModel]) return {model: '', from: 'person'};
  const model = modelOf((await readSettings(ask)) ?? {}, harness.name, job);
  return {model, from: model ? 'account' : 'person'};
};

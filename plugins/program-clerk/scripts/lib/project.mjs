// An address is recorded once, before the first write to its project. The last answer is kept on
// the machine: a session's start begins with it while the server is asked again, and a session's
// end, which has no time to ask, goes by it.

import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {PROJECT, identityOf, projectNameOf} from './checkout.mjs';
import {cacheDir, connectionTag, hashOf, pruneOlder, readText} from './common.mjs';
import {jsonOf} from './http.mjs';
import {editDistance, tokenDistance} from './tag-distance.mjs';

const KEPT_MS = 90 * 864e5;

const keptFile = (conn, identity, env) =>
  join(cacheDir(env), 'projects', `${connectionTag(conn)}-${hashOf(identity)}.json`);

const projectFrom = (found, from) =>
  PROJECT.test(found?.name ?? '')
    ? {
        identity: String(found.identity),
        name: found.name,
        known: found.known === true,
        taken: found.taken ?? null,
        from
      }
    : null;

// A plain text is its project's name, which the server is not asked for.
const plainOf = ({identity, from}) => {
  const name = projectNameOf(identity);
  return name ? {identity, name, known: true, taken: null, from} : null;
};

const isPlain = ({identity}) => !identity.includes('/');

/** The project the server last answered for the checkout, or null. */
export const keptProject = (conn, who, env = process.env) =>
  isPlain(who)
    ? plainOf(who)
    : projectFrom(jsonOf(readText(keptFile(conn, who.identity, env))), who.from);

const keep = (conn, who, project, env) => {
  const file = keptFile(conn, who.identity, env);
  try {
    mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    pruneOlder(dirname(file), KEPT_MS);
    const {identity, name, known, taken} = project;
    writeFileSync(file, JSON.stringify({identity, name, known, taken}), {mode: 0o600});
  } catch {
    // asked again the next time
  }
};

// The server's answer, else the one kept while the server is out of reach, else null. The folder's
// name never stands in, since it could write to another project.
export const findProject = async (conn, who, ask, env = process.env) => {
  if (isPlain(who)) return plainOf(who);
  const answer = await ask(`/projects/find?identity=${encodeURIComponent(who.identity)}`);
  if (answer?.status !== 200) return keptProject(conn, who, env);
  const project = projectFrom(jsonOf(answer.text), who.from);
  if (project) keep(conn, who, project, env);
  return project;
};

// Another repository holds the shorter name, and only the person says whether this is the same
// project.
export const isUndecided = ({known, taken}) => !known && taken !== null;

// A first write waits for this. Null when the address was not recorded, and while the project is
// undecided.
export const recordProject = async (conn, project, ask, env = process.env) => {
  if (project.known) return project;
  if (isUndecided(project)) return null;
  const answer = await ask('/projects/record', {
    method: 'POST',
    body: {identity: project.identity},
    read: true
  });
  if (answer === null || answer.status >= 300) return null;
  const recorded = projectFrom(jsonOf(answer.text), project.from);
  if (recorded) keep(conn, recorded, recorded, env);
  return recorded;
};

/** A checkout's project for a script, which stops and says why when there is none. */
export const projectAt = async (conn, top, ask, env = process.env) => {
  const who = identityOf(top);
  const project = await findProject(conn, who, ask, env);
  if (project) return project;
  throw new Error(
    isPlain(who)
      ? "no project: the folder's name has no letter or digit that can name one; write the repository's address, or a name, in .program-clerk/project"
      : `no project: Program Clerk did not say which one ${who.identity} is`
  );
};

/** `recordProject` for a script about to write, which stops when the address was not recorded. */
export const recordedOf = async (conn, project, ask, env = process.env) => {
  const recorded = await recordProject(conn, project, ask, env);
  if (recorded) return recorded;
  throw new Error(
    isUndecided(project)
      ? `nothing written: ${questionOf(project)}`
      : `no project: ${project.identity} could not be recorded`
  );
};

// Begun with the kept name while the server is asked, and run again when its answer is another.
export const loadFor = async (kept, finding, load) => {
  const begun = kept ? load(kept.name) : null;
  const project = await finding;
  const loaded = project && project.name === kept?.name ? begun : load(project?.name ?? '');
  return {project, loaded: await loaded};
};

export const labelOf = ({name, identity, from}) => {
  const address = identity.includes('/') ? identity : '';
  const by = from === 'file' ? 'named by .program-clerk/project' : '';
  const both = [address, by].filter(Boolean).join(', ');
  return both ? `${name} (${both})` : name;
};

export const questionOf = ({name, identity, taken}) =>
  `${taken.identity} is the project ${taken.name}, and this checkout is ${identity}. Ask the user whether it is the same project, as after a move to another organization, or one of its own, as a fork is. The same: call record_project with identity ${identity} and name ${taken.name}. Its own: call record_project with the identity alone, which makes it ${name}. Then run /pickup again. Until then nothing is saved to it.`;

// Beside the kept projects, which are pruned by age.
const personFile = (conn, env) => join(cacheDir(env), 'projects', `${connectionTag(conn)}-person`);

/** Keeps whose key it is, as the session-start brief says, for the logs this machine writes. */
export const keepPerson = (conn, person, env = process.env) => {
  if (typeof person?.name !== 'string') return;
  try {
    mkdirSync(dirname(personFile(conn, env)), {recursive: true, mode: 0o700});
    writeFileSync(personFile(conn, env), person.name, {mode: 0o600});
  } catch {
    // the logs go without it
  }
};

// `{}` while none is known. A session's end names no one, since it would keep each person's hours
// for the whole account.
export const personOf = (conn, env = process.env) => {
  const person = readText(personFile(conn, env)).trim();
  return person ? {person} : {};
};

const CLOSE_NAMED = 5;
// A shorter text is inside too many names to say anything.
const PART = 3;

const holds = (whole, part) => part.length >= PART && whole.includes(part);

// The names one could have meant, the nearest first: half the letters or half the words shared, or
// one inside the other, as `web` is in `apodictum-web`.
const closeTo = (name, names) => {
  const typed = name.toLowerCase();
  return names
    .map(other => ({
      other,
      far: Math.min(
        editDistance(typed, other) / Math.max(typed.length, other.length),
        tokenDistance(typed, other)
      )
    }))
    .filter(({other, far}) => far <= 0.5 || holds(other, typed) || holds(typed, other))
    .sort((a, b) => a.far - b.far || (a.other < b.other ? -1 : 1))
    .slice(0, CLOSE_NAMED)
    .map(({other}) => other);
};

// The projects with notes, null when the list is unread.
const foldersOf = async ask => {
  const answer = await ask('/notes/projects/');
  if (answer?.status !== 200) return null;
  return (jsonOf(answer.text)?.files ?? [])
    .filter(name => name.endsWith('/'))
    .map(name => name.slice(0, -1));
};

/** The names of the account's projects, with notes or an address alone; null when a list is unread. */
export const projectNames = async ask => {
  const [folders, addresses] = await Promise.all([foldersOf(ask), ask('/projects/addresses')]);
  if (folders === null || addresses?.status !== 200) return null;
  const recorded = (jsonOf(addresses.text)?.items ?? []).map(item => item.name);
  return [...new Set([...folders, ...recorded])];
};

const missingLine = (name, names, again, lead = 'T') => {
  if (names === null)
    return `Nothing was found for "${name}", and the account's projects could not be listed to check it. ${again}`;
  const close = closeTo(name, names);
  return [
    `${lead}his account has no project named "${name}".`,
    again,
    ...(close.length ? [`Close names: ${close.join(', ')}.`] : [])
  ].join(' ');
};

// Null when one of the account's projects has it. `named` when the person typed it; else it is the
// name of a folder with no git.
export const missingProject = (name, names, named) => {
  if (names?.includes(name)) return null;
  return named
    ? missingLine(name, names, 'Check the name, and type `/pickup` again with the right one.')
    : missingLine(
        name,
        names,
        'To pick up a project here, type `/pickup` with its name.',
        'This folder is not a checkout, and t'
      );
};

// The project a command was given by name: one the account has, the one of the checkout at `top`, its
// address recorded before a write (`writes`), or a new one where the command says so (`fresh`), which
// a command that takes no `--new` never does (`starts`).
export const namedProject = async (
  conn,
  name,
  {top, ask, writes = false, starts = writes, fresh = false, env}
) => {
  if (fresh) {
    if (PROJECT.test(name)) return name;
    throw new Error(`no name for a project: "${name}"; use lowercase letters, digits, and hyphens`);
  }
  if ((await foldersOf(ask))?.includes(name)) return name;
  const own = top ? await projectAt(conn, top, ask, env).catch(() => null) : null;
  if (own?.name === name) return writes ? (await recordedOf(conn, own, ask, env)).name : name;
  const names = await projectNames(ask);
  if (names?.includes(name)) return name;
  const checkout = writes && own ? ` This checkout's project is ${own.name}.` : '';
  const again = starts
    ? 'Check the name, or add `--new` to start it.'
    : `Check the name.${checkout}`;
  throw new Error(missingLine(name, names, again));
};

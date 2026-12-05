// A session's end line waits on the machine until the server has it: Claude Code cuts a SessionEnd
// hook at its own bound, which a plugin's timeout does not raise, and the next start sends the rest.

import {mkdirSync, readdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {connectionTag, fileSafe, readText, stateDir} from './common.mjs';
import {call, jsonOf} from './http.mjs';
import {PROJECT} from './checkout.mjs';
import {findProject, isUndecided, recordProject} from './project.mjs';

export const pendingEndDir = (env = process.env) => join(stateDir(env), 'pending-end');

const monthPath = (project, line) =>
  `/data/projects/${project}/data/sessions/${line.ended.slice(0, 7)}.jsonl`;

const landed = answer => answer !== null && answer.status < 300;

const askOf = (conn, deadline, env) => (path, opts) => call(conn, path, {...opts, deadline, env});

const post = (conn, name, line, deadline, env) =>
  call(conn, monthPath(name, line), {
    method: 'POST',
    body: JSON.stringify(line) + '\n',
    deadline,
    env
  });

/** Keeps the line for this connection's next start; resolves to its file, or '' when not kept. */
export const keepEnd = (conn, project, line, env = process.env) => {
  const dir = pendingEndDir(env);
  const file = join(
    dir,
    `${connectionTag(conn)}-${fileSafe(`${line.holder}\t${line.ended}`)}.json`
  );
  try {
    mkdirSync(dir, {recursive: true, mode: 0o700});
    const {name, identity, known} = project;
    writeFileSync(file, JSON.stringify({project: name, identity, known, line}), {mode: 0o600});
    return file;
  } catch {
    return '';
  }
};

/** Appends the line to its month file, and drops the kept `file` once the server has it. */
export const sendEnd = async (conn, project, line, file, deadline, env = process.env) => {
  const recorded = await recordProject(conn, project, askOf(conn, deadline, env), env);
  if (recorded === null || !landed(await post(conn, recorded.name, line, deadline, env))) return;
  if (file) rmSync(file, {force: true});
};

// A resumed session ends again under its holder, so `ended` tells its ends apart.
const holds = (text, line) =>
  text.split(/\r?\n/).some(row => {
    const kept = jsonOf(row);
    return kept?.kind === 'end' && kept.holder === line.holder && kept.ended === line.ended;
  });

/** The project a kept line goes to now, or null with `waits` true while the person has not said. */
const goesTo = async (conn, {project, identity, known}, ask, env) => {
  // A line an older plugin kept has a name alone.
  if (known !== false) return {name: project};
  const found = await findProject(conn, {identity, from: 'origin'}, ask, env);
  if (found === null) return {name: null};
  if (isUndecided(found)) return {name: null, waits: true};
  return {name: (await recordProject(conn, found, ask, env))?.name ?? null};
};

// A line the month file holds already landed before its hook was cut, and is not sent again.
const deliver = async (conn, name, line, deadline, env) => {
  const answer = await call(conn, monthPath(name, line), {deadline, env});
  if (answer?.status === 200 && holds(answer.text, line)) return true;
  if (answer?.status !== 200 && answer?.status !== 404) return false;
  return landed(await post(conn, name, line, deadline, env));
};

/**
 * Sends the lines this connection's ended sessions left. Each is taken by a rename, so two starts
 * never send one twice. The first that cannot be told landed goes back for the next start, with those
 * after it; one whose project the person has not decided goes back alone.
 */
export const sendPendingEnds = async (conn, deadline, env = process.env) => {
  const dir = pendingEndDir(env);
  const prefix = `${connectionTag(conn)}-`;
  let names;
  try {
    names = readdirSync(dir).filter(name => name.startsWith(prefix) && name.endsWith('.json'));
  } catch {
    return;
  }
  for (const name of names) {
    const file = join(dir, name);
    const taken = `${file}.${process.pid}`;
    try {
      renameSync(file, taken);
    } catch {
      continue;
    }
    const kept = jsonOf(readText(taken));
    let done = true;
    let waits = false;
    if (PROJECT.test(kept?.project ?? '') && typeof kept.line?.ended === 'string') {
      const to = await goesTo(conn, kept, askOf(conn, deadline, env), env);
      waits = to.waits === true;
      done = to.name !== null && (await deliver(conn, to.name, kept.line, deadline, env));
    }
    if (done) {
      rmSync(taken, {force: true});
      continue;
    }
    try {
      renameSync(taken, file);
    } catch {
      // left for the prune
    }
    if (!waits) return;
  }
};

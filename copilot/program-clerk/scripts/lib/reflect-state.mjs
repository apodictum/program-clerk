// What `/pc reflect` keeps on the machine: how far each session was read, and what a run cost.

import {join} from 'node:path';
import {fileSafe, readText, stateDir, writePrivate} from './common.mjs';
import {jsonOf} from './http.mjs';

export const statesDir = env => join(stateDir(env), 'reflect');

const stateFile = (name, env) => join(statesDir(env), `${fileSafe(name)}.json`);

export const readState = (name, env) => jsonOf(readText(stateFile(name, env))) ?? {};

export const saveState = (name, state, env) =>
  writePrivate(stateFile(name, env), `${JSON.stringify(state)}\n`);

// What one person's sessions share, whatever the project; no project's name holds a capital.
export const PERSON = 'PERSON';

// What was read is one harness's sessions.
export const stateNameOf = (harness, project) => `${harness.name}-${project}`;

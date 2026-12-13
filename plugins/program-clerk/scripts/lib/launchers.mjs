// A script at a path that stays put across the plugin's updates, for what names it once: a harness
// that starts the MCP bridge by a path the person gave it, and a rule that lets `run.mjs` out of a
// sandbox. A launcher in the state folder, of the script's own name, imports the installed one.

import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {stateDir, writePrivate} from './common.mjs';

export const launcherOf = (name, env = process.env) => join(stateDir(env), name);

export const keepLauncher = (name, env = process.env) => {
  const file = launcherOf(name, env);
  const {href} = new URL(`../${name}`, import.meta.url);
  const text =
    "// Program Clerk's plugin rewrites this file as a session starts, to run its installed copy.\n" +
    `await import(${JSON.stringify(href)});\n`;
  try {
    if (readFileSync(file, 'utf8') === text) return false;
  } catch {
    // none yet
  }
  writePrivate(file, text);
  return true;
};

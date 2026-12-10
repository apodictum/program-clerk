// The MCP bridge at a path that stays put across the plugin's updates, for a harness that starts it
// by a path the person gave it once: a launcher in the state folder, importing the installed one.

import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {stateDir, writePrivate} from './common.mjs';

const BRIDGE = new URL('../mcp-bridge.mjs', import.meta.url);

export const launcherOf = (env = process.env) => join(stateDir(env), 'mcp-bridge.mjs');

/** Writes the launcher when it names another copy, or none; answers whether it wrote. */
export const keepLauncher = (env = process.env) => {
  const file = launcherOf(env);
  const text =
    "// Program Clerk's plugin rewrites this file as a session starts, to run its bridge.\n" +
    `await import(${JSON.stringify(BRIDGE.href)});\n`;
  try {
    if (readFileSync(file, 'utf8') === text) return false;
  } catch {
    // none yet
  }
  writePrivate(file, text);
  return true;
};

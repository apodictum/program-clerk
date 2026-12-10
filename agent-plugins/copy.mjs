// Copies the plugin's scripts and skills into the Agent Plugins package, whose spec fixes `skills/` at
// its root and refuses a path outside it. `tests/test-agent-plugins.mjs` fails until this runs.

import {cpSync, readdirSync, rmSync} from 'node:fs';

const plugin = new URL('../plugins/program-clerk/', import.meta.url);
const target = new URL('program-clerk/', import.meta.url);

for (const folder of ['scripts', 'skills']) {
  const into = new URL(folder, target);
  rmSync(into, {recursive: true, force: true});
  cpSync(new URL(folder, plugin), into, {recursive: true});
  console.log(`${folder}: ${readdirSync(into, {recursive: true}).length} entries`);
}

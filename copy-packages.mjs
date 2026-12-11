// Copies the plugin's scripts and skills into each package that carries its own: the Agent Plugins
// package, whose spec fixes `skills/` at its root and refuses a path outside it, and Devin's, which
// keeps a plugin's paths inside it and would read the repository's own `AGENTS.md` as a rule at the
// root. `tests/test-agent-plugins.mjs` and `tests/test-devin.mjs` fail until this runs.

import {cpSync, readdirSync, rmSync} from 'node:fs';

const plugin = new URL('plugins/program-clerk/', import.meta.url);
const PACKAGES = ['agent-plugins/program-clerk/', 'devin/program-clerk/'];

for (const name of PACKAGES) {
  const target = new URL(name, import.meta.url);
  for (const folder of ['scripts', 'skills']) {
    const into = new URL(folder, target);
    rmSync(into, {recursive: true, force: true});
    cpSync(new URL(folder, plugin), into, {recursive: true});
    console.log(`${name}${folder}: ${readdirSync(into, {recursive: true}).length} entries`);
  }
}

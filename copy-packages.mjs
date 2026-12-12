// Copies the plugin's scripts and skills into the packages whose format refuses a path outside
// them: the Agent Plugins package and Devin's. Their tests fail until this runs.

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

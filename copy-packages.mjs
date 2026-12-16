// Copies the plugin's scripts and skills into the packages whose format refuses a path outside
// them: the Agent Plugins package and Devin's, and writes the plugin's agents in Copilot's form into
// the first, and the reader of `/pc reflect` in Devin's into the second. Their tests fail until this
// runs.

import {cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {copilotAgent, copilotFile} from './copilot-agents.mjs';
import {devinAgent} from './devin-agents.mjs';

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

const agents = new URL('agents/', plugin);
const into = new URL('agent-plugins/program-clerk/com.github.copilot/agents/', import.meta.url);
rmSync(into, {recursive: true, force: true});
mkdirSync(into);
for (const name of readdirSync(agents))
  writeFileSync(
    new URL(copilotFile(name), into),
    copilotAgent(readFileSync(new URL(name, agents), 'utf8'))
  );
console.log(`Copilot's agents: ${readdirSync(into).length} files`);

const forDevin = new URL('devin/program-clerk/agents/', import.meta.url);
rmSync(forDevin, {recursive: true, force: true});
mkdirSync(forDevin);
writeFileSync(
  new URL('reflect.md', forDevin),
  devinAgent(readFileSync(new URL('reflect.md', agents), 'utf8'))
);

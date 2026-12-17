// Copies the plugin's scripts and skills into the packages whose format refuses a path outside
// them: the Agent Plugins package, Copilot's, and Devin's, and writes the plugin's agents into the last
// two, each in its harness's form. Kiro takes no agent from the first, so its agents read their rules in
// the plugin's files. The tests fail until this runs.

import {cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {copilotAgent, copilotFile} from './copilot-agents.mjs';
import {devinAgent, devinSkill} from './devin-agents.mjs';

const plugin = new URL('plugins/program-clerk/', import.meta.url);
const PACKAGES = {
  'agent-plugins/program-clerk/': ['scripts', 'skills', 'agents'],
  'copilot/program-clerk/': ['scripts', 'skills'],
  'devin/program-clerk/': ['scripts', 'skills']
};

for (const [name, folders] of Object.entries(PACKAGES)) {
  const target = new URL(name, import.meta.url);
  for (const folder of folders) {
    const into = new URL(folder, target);
    rmSync(into, {recursive: true, force: true});
    cpSync(new URL(folder, plugin), into, {recursive: true});
    console.log(`${name}${folder}: ${readdirSync(into, {recursive: true}).length} entries`);
  }
}

const agents = new URL('agents/', plugin);
const into = new URL('copilot/program-clerk/com.github.copilot/agents/', import.meta.url);
rmSync(into, {recursive: true, force: true});
mkdirSync(into);
for (const name of readdirSync(agents))
  writeFileSync(
    new URL(copilotFile(name), into),
    copilotAgent(readFileSync(new URL(name, agents), 'utf8'))
  );
console.log(`Copilot's agents: ${readdirSync(into).length} files`);

// The person's session leads a sweep in Devin.
const forDevin = new URL('devin/program-clerk/agents/', import.meta.url);
rmSync(forDevin, {recursive: true, force: true});
mkdirSync(forDevin);
for (const name of readdirSync(agents).filter(name => name !== 'sweep-lead.md'))
  writeFileSync(new URL(name, forDevin), devinAgent(readFileSync(new URL(name, agents), 'utf8')));
console.log(`Devin's agents: ${readdirSync(forDevin).length} files`);

const sweepSkill = new URL('devin/program-clerk/skills/sweep/SKILL.md', import.meta.url);
writeFileSync(sweepSkill, devinSkill(readFileSync(sweepSkill, 'utf8')));

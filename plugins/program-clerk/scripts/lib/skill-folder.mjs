// What an agent is told as one of the plugin's skills comes in, typed or loaded, where its harness gives
// neither the plugin's folder, which the skill's text has as a variable's name, nor all that the person
// typed. The harness's side is its adapter's `skills`.

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

// A model misses a part that a long skill names near its end, so the word typed after `/pc` names its page.
const pageLine = (name, prompt, folder) => {
  if (name !== 'pc') return '';
  const part = /^\S+[ \t]+([a-z-]+)/.exec(prompt)?.[1];
  if (part === undefined) return '';
  const page = `skills/pc/references/${part}.md`;
  return existsSync(join(ROOT, page))
    ? `[pc] Its part for ${part} is ${folder}/${page}: read that, and follow it.\n`
    : '';
};

const typedLines = (name, prompt, folder, {asTyped, inPlace = {}}) =>
  name in inPlace
    ? `[pc] For that command here, read ${folder}/skills/${name}/references/${inPlace[name]}.md, and do what it says for what the person typed. Load no skill for it.\n`
    : `${asTyped(name, prompt)}\n${pageLine(name, prompt, folder)}`;

/** The lines for a prompt that calls a skill of the plugin's, or a call that loaded one, or ''. */
export const skillLines = ({prompt = '', tool_input: input}, {skills}) => {
  const typed = skills.typed.exec(prompt)?.[1];
  const name = typed ?? skills.loaded(input ?? {});
  if (!name || !existsSync(join(ROOT, 'skills', name, 'SKILL.md'))) return '';
  const folder = ROOT.replace(/\\/g, '/').replace(/\/$/, '');
  const told = typed ? typedLines(name, prompt, folder, skills) : '';
  return `${told}[pc] Program Clerk's plugin is in ${folder}: write that folder wherever its skills say \${CLAUDE_PLUGIN_ROOT}.${skills.more ?? ''}\n`;
};

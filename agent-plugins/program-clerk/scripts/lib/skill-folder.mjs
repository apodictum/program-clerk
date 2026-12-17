// What an agent is told as one of the plugin's skills comes in, typed or loaded, where its harness gives
// neither the plugin's folder, which the skill's text has as a variable's name, nor all that the person
// typed. The harness's side is its adapter's `skills`.

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** The lines for a prompt that calls a skill of the plugin's, or a call that loaded one, or ''. */
export const skillLines = ({prompt = '', tool_input: input}, {skills}) => {
  const typed = skills.typed.exec(prompt)?.[1];
  const name = typed ?? skills.loaded(input ?? {});
  if (!name || !existsSync(join(ROOT, 'skills', name, 'SKILL.md'))) return '';
  const folder = ROOT.replace(/\\/g, '/').replace(/\/$/, '');
  const told = typed ? `${skills.asTyped(name, prompt)}\n` : '';
  return `${told}[pc] Program Clerk's plugin is in ${folder}: write that folder wherever its skills say \${CLAUDE_PLUGIN_ROOT}.${skills.more ?? ''}\n`;
};

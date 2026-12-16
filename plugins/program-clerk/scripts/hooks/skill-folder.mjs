// As one of the plugin's skills comes in, typed or loaded, tells the agent what Devin leaves out: the
// plugin's folder, which the text has as a variable's name and an agent can work out a level off, and
// the command as typed, whose arguments Devin puts after the skill's whole text. And how to run a script
// that the person's one answer covers (`lib/consent.mjs`).

import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readPayload, tell} from '../lib/common.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TYPED_MAX = 300;

try {
  const {hook_event_name: event, prompt = '', tool_input = {}} = readPayload();
  const typed = /^\/program-clerk:([a-z-]+)/.exec(prompt)?.[1];
  const name = typed ?? tool_input.skill?.replace(/^program-clerk:/, '');
  if (name && existsSync(join(ROOT, 'skills', name, 'SKILL.md'))) {
    const folder = ROOT.replace(/\\/g, '/').replace(/\/$/, '');
    const command = prompt.replace(/\s+/g, ' ').slice(0, TYPED_MAX);
    tell(
      event,
      `[pc] ${typed ? `The person typed: ${command}\n[pc] ` : ''}Program Clerk's plugin is in ${folder}: write that folder wherever its skills say \${CLAUDE_PLUGIN_ROOT}. Run each of its scripts in a command of its own, with nothing before or after it: Devin asks the person about any other.\n`
    );
  }
} catch {
  // the skill's text says how to find the folder
}

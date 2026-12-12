// UserPromptSubmit on `/pc pair`, which the person's typing runs, never the agent. Every other
// prompt leaves before the pairing's modules load. A key given for the code blocks the prompt, so
// it reaches no model. Fails open: the skill names the script for a terminal.

import {blockPrompt, keyIdOf, readPayload, tell} from '../lib/common.mjs';

const PAIR = /^\s*\/(?:program-clerk:)?pc\s+pair(?:\s+(\S(?:.*\S)?))?\s*$/;

const payload = readPayload();
const match = PAIR.exec(typeof payload.prompt === 'string' ? payload.prompt : '');
if (match) {
  try {
    const {KEY_NOT_CODE, pairByPrompt} = await import('../lib/pair.mjs');
    const code = match[1] ?? '';
    if (keyIdOf(code) !== null) blockPrompt(KEY_NOT_CODE);
    else {
      const text = (await pairByPrompt(code)).join('\n');
      tell(
        'UserPromptSubmit',
        `[pc] /pc pair ran in a hook, and the person saw what it said:\n${text}\nReply in one line, and make no call: never run key.mjs.`,
        {plain: text, styled: text}
      );
    }
  } catch {
    // the skill names the script for a terminal
  }
}

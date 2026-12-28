// UserPromptSubmit on `/pc pair`, which the person's typing runs, never the agent. Every other
// prompt leaves before the pairing's modules load. A key typed after it, in any form and on any line,
// blocks the prompt, so it reaches no model. Fails open: the skill names the script for a terminal.

import {blockPrompt, holdsKey, readPayload, tell} from '../lib/common.mjs';

const TYPED = /^\s*\/(?:program-clerk:)?pc\s+pair\b/;
const PAIR = /^\s*\/(?:program-clerk:)?pc\s+pair(?:\s+(\S(?:.*\S)?))?\s*$/;

const payload = readPayload();
const prompt = typeof payload.prompt === 'string' ? payload.prompt : '';
if (TYPED.test(prompt)) {
  try {
    const {KEY_NOT_CODE, pairByPrompt} = await import('../lib/pair.mjs');
    const match = PAIR.exec(prompt);
    if (holdsKey(prompt)) blockPrompt(KEY_NOT_CODE);
    else if (match) {
      const text = (await pairByPrompt(match[1] ?? '')).join('\n');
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

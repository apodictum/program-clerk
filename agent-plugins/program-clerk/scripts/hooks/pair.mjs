// UserPromptSubmit: on `/pc pair`, pairs this machine with a key from the account's Keys page: starts
// a pairing, or finishes one with the code the page showed. The person's typing runs it, never the
// agent. Every other prompt leaves at the first test, before the pairing's modules load. A key given
// for the code blocks the prompt, so it reaches no model. It fails open: with no answer, the skill
// names the script for a terminal.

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

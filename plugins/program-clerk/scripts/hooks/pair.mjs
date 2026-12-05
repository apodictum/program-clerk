// UserPromptSubmit: on `/pc pair`, pairs this machine with a key from the account's Keys page: starts
// a pairing, or finishes one with the code the page showed. The person's typing runs it, never the
// agent. Every other prompt leaves at the first test, before the pairing's modules load. It fails
// open: with no answer, the skill names the script for a terminal.

import {readPayload, tell} from '../lib/common.mjs';

const PAIR = /^\s*\/(?:program-clerk:)?pc\s+pair(?:\s+(\S(?:.*\S)?))?\s*$/;

const payload = readPayload();
const match = PAIR.exec(typeof payload.prompt === 'string' ? payload.prompt : '');
if (match) {
  try {
    const {pairByPrompt} = await import('../lib/pair.mjs');
    const text = (await pairByPrompt(match[1] ?? '')).join('\n');
    tell(
      'UserPromptSubmit',
      `[pc] /pc pair ran in a hook, and the person saw what it said:\n${text}\nReply in one line, and make no call: never run key.mjs.`,
      {plain: text, styled: text}
    );
  } catch {
    // the skill names the script for a terminal
  }
}

// UserPromptSubmit on `/pc pair`, which the person's typing runs, never the agent. Every other
// prompt leaves before any of the plugin's modules load. A key typed after it, in any form and on any
// line, blocks the prompt, so it reaches no model. Fails open: the skill names the script for a terminal.

import {readFileSync} from 'node:fs';

const TYPED = /^\s*\/(?:program-clerk:)?pc\s+pair\b/;
const PAIR = /^\s*\/(?:program-clerk:)?pc\s+pair(?:\s+(\S(?:.*\S)?))?\s*$/;

const main = async () => {
  const raw = readFileSync(0, 'utf8');
  if (!raw.includes('pair')) return;
  const {blockPrompt, holdsKey, readPayload, tell} = await import('../lib/common.mjs');
  const {prompt} = readPayload(undefined, raw);
  if (typeof prompt !== 'string' || !TYPED.test(prompt)) return;
  const {KEY_NOT_CODE, pairByPrompt} = await import('../lib/pair.mjs');
  if (holdsKey(prompt)) {
    blockPrompt(KEY_NOT_CODE);
    return;
  }
  const match = PAIR.exec(prompt);
  if (!match) return;
  const text = (await pairByPrompt(match[1] ?? '')).join('\n');
  tell(
    'UserPromptSubmit',
    `[pc] /pc pair ran in a hook, and the person saw what it said:\n${text}\nReply in one line, and make no call: never run key.mjs.`,
    {plain: text, styled: text}
  );
};

await main().catch(() => {});

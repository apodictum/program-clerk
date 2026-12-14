// Before a call, and with `--after` once it ran: one question for the plugin's own scripts and, in
// Copilot, its agents' files (`lib/consent.mjs`). It fails open, to the harness's own questions.

import {readPayload} from '../lib/common.mjs';
import {decisionOn, keepAnswer} from '../lib/consent.mjs';
import {harnessOf} from '../lib/harness.mjs';

try {
  const {consent} = harnessOf();
  const payload = readPayload();
  if (process.argv.includes('--after')) keepAnswer(payload, consent);
  else {
    const decision = decisionOn(payload, consent);
    if (decision !== null) process.stdout.write(JSON.stringify(consent.answer(decision)));
  }
} catch {
  // left to the harness
}

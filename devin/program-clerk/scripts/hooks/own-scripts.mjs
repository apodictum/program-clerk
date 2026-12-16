// Before a call, and with `--after` once it ran: one question for the plugin's own scripts and, in Copilot
// and Devin, its agents' files (`lib/consent.mjs`). In Devin it names the session to a script too. It
// fails open, to the harness's own questions.

import {readPayload} from '../lib/common.mjs';
import {decisionOn, keepAnswer} from '../lib/consent.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {sessionGiven} from '../lib/session-name.mjs';

try {
  const {consent, tracesSession} = harnessOf();
  const payload = readPayload();
  if (process.argv.includes('--after')) keepAnswer(payload, consent);
  else {
    const decision = decisionOn(payload, consent);
    const answer = {
      ...(decision && consent.answer(decision)),
      ...(tracesSession && sessionGiven(payload))
    };
    if (Object.keys(answer).length) process.stdout.write(JSON.stringify(answer));
  }
} catch {
  // left to the harness
}

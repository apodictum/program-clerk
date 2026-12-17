// Before a call, and with `--after` once it ran, or in Kiro on the prompt that answers: one question for the
// plugin's own scripts and, in Copilot, Devin, and Kiro, its agents' files (`lib/consent.mjs`). In Devin it
// names the session to a script too, and gives each the longest wait. It fails open, to the harness's own
// questions.

import {readPayload, tell} from '../lib/common.mjs';
import {decisionOn, isOurs, keepAnswer} from '../lib/consent.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {sessionGiven} from '../lib/session-name.mjs';

try {
  const {consent, tracesSession} = harnessOf();
  const payload = readPayload();
  if (process.argv.includes('--after')) {
    keepAnswer(payload, consent);
    const next = consent.goesOn?.(payload);
    if (next) tell(payload.hook_event_name, next);
  } else {
    const decision = decisionOn(payload, consent);
    const {hook_event_name: hookEventName} = payload;
    const updatedInput = {
      ...(hookEventName === 'PreToolUse' && isOurs(payload) && consent.adds),
      ...(tracesSession && sessionGiven(payload))
    };
    const answer = {
      ...(decision && consent.answer(decision)),
      ...(Object.keys(updatedInput).length && {hookSpecificOutput: {hookEventName, updatedInput}})
    };
    if (Object.keys(answer).length) process.stdout.write(JSON.stringify(answer));
  }
} catch {
  // left to the harness
}

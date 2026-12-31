// Before a call, and with `--after` once it ran, or in Kiro on the prompt that answers: one question for the
// plugin's own scripts and, in Copilot, Devin, and Kiro, its agents' files (`lib/consent.mjs`). In Devin it
// names the session to a script too, writes out the plugin's folder in its command, and gives each the
// longest wait. It fails open, to the harness's own questions.

import {readPayload, tell} from '../lib/common.mjs';
import {decisionOn, isOurs, keepAnswer, withFolder} from '../lib/consent.mjs';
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
    const {hook_event_name: hookEventName} = payload;
    const isBefore = hookEventName === 'PreToolUse';
    // The answer is for the command that this one's `updatedInput` has the harness run.
    const call = isBefore && consent.fillsFolder ? withFolder(payload) : payload;
    const decision = decisionOn(call, consent);
    const updatedInput = {
      ...(call !== payload && {command: call.command}),
      ...(isBefore && isOurs(call) && consent.adds),
      ...(tracesSession && sessionGiven(call))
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

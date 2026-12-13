// Copilot's preToolUse on its shell, and with `--after` its postToolUse: one question for the plugin's
// own scripts (`lib/consent.mjs`). It fails open, to Copilot's own questions.

import {readPayload} from '../lib/common.mjs';
import {REASON, decisionOn, keepAnswer} from '../lib/consent.mjs';

try {
  const payload = readPayload();
  if (process.argv.includes('--after')) keepAnswer(payload);
  else {
    const permissionDecision = decisionOn(payload);
    if (permissionDecision !== null)
      process.stdout.write(
        JSON.stringify({
          permissionDecision,
          ...(permissionDecision === 'ask' ? {permissionDecisionReason: REASON} : {})
        })
      );
  }
} catch {
  // left to Copilot
}

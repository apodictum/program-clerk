// Copilot's preToolUse on its shell and its edit tools, and with `--after` its postToolUse on the shell:
// one question for the plugin's own scripts and its agents' files (`lib/consent.mjs`). It fails open, to
// Copilot's own questions.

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

// As one of the plugin's skills comes in, tells the agent what its harness leaves out
// (`lib/skill-folder.mjs`).

import {readPayload, tell} from '../lib/common.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {skillLines} from '../lib/skill-folder.mjs';

try {
  const payload = readPayload();
  const lines = skillLines(payload, harnessOf());
  if (lines) tell(payload.hook_event_name, lines);
} catch {
  // the skill's text says how to find the folder
}

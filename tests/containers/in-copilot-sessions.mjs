// Inside copilot.sh's container, STAGE=sessions: `sessions-script.mjs` in Copilot CLI's terminal interface.

import {agent, copilotStage, patch, shell} from './copilot-stage.mjs';
import {sessionsScript} from './sessions-script.mjs';
import {BRIEF} from './stand-in.mjs';

const stage = await copilotStage('pc-test-sandbox', {
  'GET /system/resume-brief': BRIEF,
  'POST /notes/query': {body: {items: [], total: 0}}
});
await sessionsScript({
  ...stage,
  writes: (path, text) => patch(`*** Add File: ${path}`, `+${text}`),
  sleeps: seconds => shell(`sleep ${seconds}`),
  leaves: seconds => shell(`sleep ${seconds}`, {mode: 'async'}),
  helper: prompt => agent(prompt, 'general-purpose', 'background'),
  open: tui => stage.open(tui, ['--allow-all']),
  stopTurn: async tui => tui.press('C-c')
});

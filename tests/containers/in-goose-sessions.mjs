// Inside goose.sh's container, STAGE=sessions: `sessions-script.mjs` in Goose's terminal.

import {ends, gooseStage, helper, shell, writes} from './goose-stage.mjs';
import {sessionsScript} from './sessions-script.mjs';
import {BRIEF} from './stand-in.mjs';

const stage = await gooseStage('pc-test-sandbox', {
  'GET /system/resume-brief': BRIEF,
  'POST /notes/query': {body: {items: [], total: 0}}
});
await sessionsScript({
  ...stage,
  writes,
  sleeps: seconds => shell(`sleep ${seconds}`),
  leaves: seconds => shell(`sleep ${seconds} > /dev/null 2>&1 &`),
  helper,
  ending: [ends('done')],
  stopTurn: async tui => tui.press('C-c')
});

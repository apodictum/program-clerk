// Inside agy.sh's container, STAGE=sessions: `sessions-script.mjs` in Antigravity's terminal interface.

import {agyStage, helper, shell} from './agy-stage.mjs';
import {sessionsScript} from './sessions-script.mjs';
import {BRIEF} from './stand-in.mjs';

const stage = await agyStage('pc-test-sandbox', {
  'GET /system/resume-brief': BRIEF,
  'POST /notes/query': {body: {items: [], total: 0}}
});
await sessionsScript({
  ...stage,
  writes: (path, text) => ({name: 'write_file', args: {Path: path, Content: text}}),
  sleeps: seconds => shell(`sleep ${seconds}`, {WaitMsBeforeAsync: 60_000}),
  leaves: seconds => shell(`sleep ${seconds}`, {WaitMsBeforeAsync: 500}),
  helper,
  open: tui => stage.open({toolPermission: 'always-proceed'}, [], tui),
  stopTurn: async tui => tui.press('Escape')
});

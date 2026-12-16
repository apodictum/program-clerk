// Inside codex.sh's container, STAGE=sessions: `sessions-script.mjs` in Codex's terminal interface.

import {setTimeout as sleep} from 'node:timers/promises';
import {added, agent, codexStage, shell} from './codex-stage.mjs';
import {sessionsScript} from './sessions-script.mjs';
import {BRIEF} from './stand-in.mjs';

const stage = await codexStage(
  'pc-test-sandbox',
  {'GET /system/resume-brief': BRIEF, 'POST /notes/query': {body: {items: [], total: 0}}},
  {config: 'sandbox_mode = "workspace-write"\napproval_policy = "never"'}
);
await sessionsScript({
  ...stage,
  writes: added,
  sleeps: seconds => shell(`sleep ${seconds}`),
  leaves: seconds => shell(`sleep ${seconds}`, {yield_time_ms: 500}),
  helper: agent,
  // It asks whether the new session goes on here or in a worktree of its own: here comes first.
  startsNew: async tui => {
    await tui.enter('/new');
    await sleep(2000);
    tui.press('Enter');
  },
  stopTurn: async tui => tui.press('Escape')
});

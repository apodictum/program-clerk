// Inside grok.sh's container, STAGE=sessions: `sessions-script.mjs` in grok's terminal interface.

import {grokStage, helper, shell, writes} from './grok-stage.mjs';
import {sessionsScript} from './sessions-script.mjs';
import {BRIEF} from './stand-in.mjs';

const stage = await grokStage('pc-test-sandbox', {
  'GET /system/resume-brief': BRIEF,
  'POST /notes/query': {body: {items: [], total: 0}}
});
const {model} = stage;

// When an agent in the background ends, grok wakes its session with a message that holds the agent's prompt,
// which the stand-in would take for the same work again.
const stepOf = model.steps.get.bind(model.steps);
model.steps.get = step =>
  step === 'agentwork' && model.outputs.has(step) ? shell('true') : stepOf(step);

await sessionsScript({
  ...stage,
  writes,
  sleeps: seconds => shell(`sleep ${seconds}`),
  leaves: seconds => shell(`sleep ${seconds}`, {block_until_ms: 0}),
  helper: prompt => helper(prompt, {run_in_background: true}),
  open: tui => stage.open(tui, ['--always-approve']),
  stopTurn: async tui => tui.press('C-c')
});

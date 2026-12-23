// Inside grok.sh's container, STAGE=sweep: a whole `/sweep` in grok's terminal, led by an agent that starts
// the passes' own. A stand-in model makes the calls the skill names, as the session, the lead, and each
// pass's agent, so this shows what the agents are given and what the person is asked, and no model's judgment.

import {setTimeout as sleep} from 'node:timers/promises';
import {SWEEP_TOOLS} from '../../plugins/program-clerk/scripts/lib/skill-tools.mjs';
import {accountTool, grokStage, helper, shell, writes} from './grok-stage.mjs';
import {PROJECT, expected, routes, showFiled, summaries, unsettled} from './skills-stand-in.mjs';
import {plainOf, scripted} from './stand-in-model.mjs';
import {sweepScript} from './sweep-script.mjs';
import {terminal} from './terminal.mjs';

const CUT = /^exit: \d+ \[truncated/;
const PASS = {type: 'program-clerk:sweep'};

const {model, mcp, scriptAt, check, open, go, finish} = await grokStage(PROJECT, routes);
const tui = terminal();

const cuts = new Set();
function* told(command) {
  const given = yield shell(command, {block_until_ms: 1_800_000});
  if (CUT.test(given)) cuts.add(command);
  return given;
}
function* startAll(prompts) {
  yield prompts.map(prompt => helper(prompt, PASS));
}
const setStep = (step, script) => model.steps.set(step, scripted(script));
const {lead, ran} = sweepScript({told, startAll, setStep, scriptAt, writes});

await open(tui);
console.log('\n== /sweep');
await tui.enter('/program-clerk:sweep --dry-run');
await sleep(6000);
const typed = model.requests.find(({input}) => JSON.stringify(input).includes('## In Grok Build'));
check(
  JSON.stringify(typed?.input ?? '').includes('--dry-run'),
  "the command gives the skill's text and what was typed after it",
  tui.screen()
);
setStep('lead', lead);
setStep('sweep', function* () {
  return yield helper('go lead');
});
const r = await go(tui, 'sweep', {cap: 400_000});
const done = /REPORT (\{.*\})/.exec(r.out)?.[1];
check(done !== undefined, "the session's last words are the lead's report", r.out + r.seen);
console.log(`  ${done}; ${ran.agents} agents of the passes, ${ran.most} at once at most`);
console.log(`  grok asked the person ${r.asked} times`);
check(cuts.size === 0, 'every output came whole', [...cuts].join('\n'));
const wrong = [...expected].filter(([path, fact]) => summaries.get(path) !== `Decides: ${fact}.`);
check(wrong.length === 0, 'every note was read to its last line', JSON.stringify(wrong));
check(unsettled().length === 0, 'every suggestion is settled', unsettled().join());

console.log('\n== what each agent is given');
const namesOf = ({tools = []} = {}) => tools.map(({name}) => name);
// The lead's request holds the prompt too, in the call that starts the agent.
const passed = model.requests.find(
  asked =>
    namesOf(asked).includes('Shell') &&
    !namesOf(asked).includes('Task') &&
    JSON.stringify(asked.input).includes('go pass_1')
);
console.log(`  ${JSON.stringify(passed ?? '').length} bytes: ${namesOf(passed).join(', ')}`);
check(
  ['Shell', 'Read', 'Write'].every(name => namesOf(passed).includes(name)),
  "a pass's agent has its tools"
);
check(
  JSON.stringify(passed?.input ?? '').includes('You run one pass of a'),
  "and the rules in the plugin's file"
);

const who = shell(`${scriptAt('handoff')} who`);
model.steps.set('own', who);
model.steps.set('deep', who);
setStep('middle', function* () {
  yield helper('go deep', PASS);
  return 'done';
});
setStep('below', function* () {
  return yield helper('go middle');
});
await go(tui, 'own');
await go(tui, 'below');
const [own, deep] = ['own', 'deep'].map(step => plainOf(model.outputs.get(step)).trim());
check(own !== '' && own === deep, "an agent's agent holds what the session does", own + deep);

setStep('tools', function* () {
  return yield helper('go split', {type: 'program-clerk:sweep-tools'});
});
model.steps.set('split', accountTool('split', {}));
const split = await go(tui, 'tools');
check(
  plainOf(model.outputs.get('split')).includes('the call came with the key'),
  "an agent calls a tool of the account's",
  plainOf(model.outputs.get('split')) + split.seen
);
console.log(`  grok asked the person ${split.asked} times about it`);
check(
  SWEEP_TOOLS.every(tool => mcp.seen.some(line => line.includes(tool))),
  "and the bridge asks for each that only the sweep's agents call"
);
showFiled();
tui.stop();
await finish();

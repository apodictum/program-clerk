// Inside goose.sh's container, STAGE=sweep: a whole `/sweep` in Goose's terminal, led by the person's own
// session, at Goose's default settings. A stand-in model makes the calls the skill names, as the lead and as
// each pass's agent, so this shows what the agents are given and what the person is asked, and no model's
// judgment.

import {readFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {SWEEP_TOOLS} from '../../plugins/program-clerk/scripts/lib/skill-tools.mjs';
import {ends, gooseStage, helper, reads, shell, writes} from './goose-stage.mjs';
import {PROJECT, expected, routes, showFiled, summaries, unsettled} from './skills-stand-in.mjs';
import {scripted} from './stand-in-model.mjs';
import {sweepScript} from './sweep-script.mjs';

const CUT = /Full output saved to (\S+)\. /;

const {model, tui, scriptAt, check, open, go, finish} = await gooseStage(PROJECT, routes);

// What an agent has of a command: its output whole, after a read of the file where it was cut.
const cuts = new Set();
function* told(command) {
  const given = yield shell(command);
  const file = CUT.exec(given)?.[1];
  if (file === undefined) return given;
  cuts.add(command);
  yield reads(file);
  return readFileSync(file, 'utf8');
}
// The results come once every agent of the message is done.
function* startAll(prompts) {
  yield prompts.map(prompt => helper(prompt));
}
const setStep = (step, script) =>
  model.steps.set(
    step,
    scripted(function* () {
      const said = yield* script();
      yield ends(said);
      return said;
    })
  );
const {lead, ran} = sweepScript({told, startAll, setStep, scriptAt, writes});
model.steps.set('sweep', scripted(lead));

await open();
console.log('\n== /sweep');
await tui.enter('/program-clerk:sweep --dry-run');
await sleep(6000);
const typed = model.requests.find(({input}) => JSON.stringify(input).includes('## In Goose'));
check(
  JSON.stringify(typed?.input ?? '').includes('ARGUMENTS: --dry-run'),
  "the command gives the skill's text and what was typed after it",
  tui.screen()
);
const r = await go('sweep', {cap: 300_000});
const done = /REPORT (\{.*\})/.exec(r.out)?.[1];
check(!r.asked, 'no question in the whole sweep', r.seen);
check(done !== undefined, "the session's last words are the report", r.out + r.seen);
console.log(`  ${done}; ${ran.agents} agents of the passes, ${ran.most} at once at most`);
check(/"who":"agents"/.test(done ?? ''), 'with what its agents used');
const shown = [...cuts].filter(command => command.includes(' show '));
check(shown.length === 0, 'every page came whole', shown.join('\n'));
console.log(
  `  cut, and read from the file: ${[...cuts].map(c => c.split('scripts/')[1]).join('; ') || 'none'}`
);
const wrong = [...expected].filter(([path, fact]) => summaries.get(path) !== `Decides: ${fact}.`);
check(wrong.length === 0, 'every note was read to its last line', JSON.stringify(wrong));
check(unsettled().length === 0, 'every suggestion is settled', unsettled().join());

console.log('\n== what each is sent with every request');
const sizeOf = value => JSON.stringify(value ?? '').length;
const namesOf = ({tools = []}) => tools.map(({name}) => name);
// An agent has a tool of its own to end by, and what it was told stands in its session's call too.
const requestOf = (text, isAgent = true) =>
  model.requests.find(
    asked =>
      asked.tools?.length > 0 &&
      namesOf(asked).includes('final_output') === isAgent &&
      JSON.stringify(asked.input).includes(text)
  ) ?? {};
const toolsOf = (who, request) => {
  const {tools = []} = request;
  console.log(
    `  ${who}: ${sizeOf(request)} bytes at its first, ${sizeOf(tools)} of them ${tools.length} tools`
  );
  console.log(`    ${namesOf(request).join(', ')}`);
  return namesOf(request);
};
// Goose names a tool by its plugin, the plugin's server, and the tool.
const ACCOUNT = 'program-clerk_program-clerk__';
const isAccounts = name => name.startsWith(ACCOUNT);
const own = toolsOf('the session', requestOf('ARGUMENTS: --dry-run', false));
check(own.some(isAccounts), "the session has the account's tools");
const passed = requestOf('its rules bind you');
const agent = toolsOf("a pass's agent", passed);
check(agent.includes('shell') && agent.includes('write'), "a pass's agent has Goose's own tools");
check(!agent.some(isAccounts), "and none of the account's", agent.join());
check(
  JSON.stringify(passed.input ?? '').includes('agents/sweep.md'),
  "and is told to read the plugin's rules"
);

model.steps.set('split', [
  {type: 'function_call', name: `${ACCOUNT}split`, arguments: '{}'},
  ends('split')
]);
model.steps.set(
  'tools',
  scripted(function* () {
    yield helper('go split', {all: true});
    return 'its agent is done';
  })
);
const split = await go('tools');
check(
  !split.asked,
  'an agent started with no list of extensions is asked about nothing',
  split.seen
);
const held = toolsOf('sweep-tools', requestOf('go split'));
check(
  SWEEP_TOOLS.every(tool => held.includes(`${ACCOUNT}${tool}`)),
  "it has every tool that only the sweep's agents call",
  held.join()
);
check(
  JSON.stringify(model.requests).includes('the call came with the key'),
  'and calls one of them'
);
showFiled();
await finish();

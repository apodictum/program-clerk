// Inside opencode.sh's container, STAGE=sweep: a whole `/sweep` in this version of OpenCode, led by the
// person's own session, at its default permissions. A stand-in model makes the calls the skill names, as the
// lead and as each pass's agent, so this shows what the agents are given and what the person is asked, and no
// model's judgment.

import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {agentsIn} from '../../plugins/program-clerk/scripts/lib/opencode.mjs';
import {SWEEP_TOOLS} from '../../plugins/program-clerk/scripts/lib/skill-tools.mjs';
import {FIRST, helper, opencodeStage, reads, shell, writes} from './opencode-stage.mjs';
import {PROJECT, expected, routes, showFiled, summaries, unsettled} from './skills-stand-in.mjs';
import {scripted} from './stand-in-model.mjs';
import {sweepScript} from './sweep-script.mjs';

const CUT = /full output saved to:? ([^\s\]]+)/i;

const {plugin, mcp, model, tui, scriptAt, check, open, go, finish} = await opencodeStage(
  PROJECT,
  routes
);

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
// Version 1's call waits for its agent, so a plan's agents start in one message.
function* startAll(prompts, started) {
  yield prompts.map(prompt => helper('sweep', prompt));
  if (!FIRST) yield {idle: started};
}
const setStep = (step, script) => model.steps.set(step, scripted(script));
const {lead, ran} = sweepScript({told, startAll, setStep, scriptAt, writes});
setStep('sweep', lead);

await open();
console.log('\n== /sweep');
await tui.enter('/sweep --dry-run');
await sleep(6000);
const asked = model.requests.find(({input}) =>
  JSON.stringify(input).includes("Load Program Clerk's `sweep` skill")
);
check(
  JSON.stringify(asked?.input ?? '').includes('--dry-run'),
  'the command names the skill and what was typed after it',
  tui.screen()
);
const r = await go('sweep', {cap: 240_000});
const done = /REPORT (\{.*\})/.exec(r.out)?.[1];
check(r.questions === 0, 'no question in the whole sweep', String(r.questions));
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
const asks = text => request => request.tools?.length > 0 && JSON.stringify(request).includes(text);
const SKILL_LIST = 'Brings the agent up to speed';
const toolsOf = (who, text) => {
  const request = model.requests.find(asks(text));
  const tools = request?.tools ?? [];
  console.log(
    `  ${who}: ${sizeOf(request)} bytes at its first, ${sizeOf(tools)} of them ${tools.length} tools`
  );
  console.log(`    ${tools.map(tool => `${tool.name} ${sizeOf(tool)}`).join(', ')}`);
  return {
    names: tools.map(({name}) => name),
    hasSkills: JSON.stringify(request).includes(SKILL_LIST)
  };
};
const UNNAMED = ['glob', 'grep', 'question', 'skill', 'subagent', 'task', 'webfetch', 'websearch'];
const own = toolsOf('the session', '--dry-run');
const agent = toolsOf("a pass's agent", 'You run one pass of a `/sweep`');
check(agent.names.length > 0, "a pass's agent has the plugin's own text as its prompt");
check(own.hasSkills && !agent.hasSkills, 'and no list of skills, which the session has');
check(
  !agent.names.some(name => UNNAMED.includes(name)),
  'and no tool of OpenCode that its file leaves out',
  agent.names.join()
);
setStep('wraps', function* () {
  const folder = /(\/\S+program-clerk-agent-\w+)/.exec(yield shell(scriptAt('folder')))?.[1];
  yield writes(join(folder, 'log.txt'), 'title: a log');
  return folder;
});
const wraps = await go('wraps');
check(
  wraps.questions === 0 && existsSync(join(wraps.out, 'log.txt')),
  'a file for a script is written unasked, in the folder the plugin prints',
  wraps.out + wraps.seen
);

// Version 1 downloads ripgrep before its first skill loads, where the machine has none.
const FOLDER = '${CLAUDE_PLUGIN_ROOT}';
model.steps.set('load', {
  type: 'function_call',
  name: 'skill',
  arguments: JSON.stringify(FIRST ? {name: 'wrap'} : {id: 'wrap'})
});
model.steps.set('refer', reads(join(plugin, 'skills', 'wrap', 'references', 'data-model.md')));
for (const [step, what] of [
  ['load', "a skill's text"],
  ['refer', 'and its reference']
]) {
  const {out, seen} = await go(step, {cap: 150_000});
  check(
    out.includes(join(plugin, 'scripts')) && !out.includes(FOLDER),
    `${what} names the plugin's folder by its path`,
    out + seen
  );
}

// Version 2 keeps a server's tools behind `execute`.
const account = tool =>
  FIRST
    ? {type: 'function_call', name: `program-clerk_${tool}`, arguments: '{}'}
    : {
        type: 'function_call',
        name: 'execute',
        arguments: JSON.stringify({code: `return await tools["program-clerk"].${tool}({})`})
      };
model.steps.set('split', account('split'));
model.steps.set('tools', helper('sweep-tools', 'go split'));
const split = await go('tools', {until: ['split', 'tools']});
check(
  String(model.outputs.get('split')).includes('the call came with the key') &&
    split.questions === 0,
  'sweep-tools calls a tool of the account unasked',
  model.outputs.get('split') + split.seen
);
if (!FIRST)
  for (const name of ['sweep', 'sweep-tools', 'reflect']) {
    model.steps.set('note', account('write_file'));
    model.steps.set('other', helper(name, 'go note'));
    const before = mcp.calls.length;
    const other = await go('other', {until: ['note', 'other']});
    check(
      model.outputs.has('note') && mcp.calls.length === before && other.questions === 0,
      `${name} calls no tool of the account that its file leaves out`,
      String(model.outputs.get('note')) + other.seen
    );
  }
if (FIRST) {
  const accountsOf = names => names.filter(name => name.startsWith('program-clerk_'));
  check(accountsOf(own.names).length > 0, "the session has the account's tools");
  check(
    !SWEEP_TOOLS.some(tool => own.names.includes(`program-clerk_${tool}`)),
    "and none that only the sweep's agents call",
    own.names.join()
  );
  check(accountsOf(agent.names).length === 0, "a pass's agent has none", agent.names.join());

  const held = toolsOf('sweep-tools', 'You do one job of a `/sweep`').names;
  const named = agentsIn(plugin).find(({id}) => id === 'program-clerk:sweep-tools').tools;
  check(
    accountsOf(held).sort().join() ===
      named
        .map(tool => `program-clerk_${tool}`)
        .sort()
        .join(),
    'sweep-tools has the ones its file names alone',
    held.join()
  );

  // Cut short without the plugin's limit: OpenCode ends a command at the timeout its call names.
  model.steps.set(
    'long',
    shell(`${scriptAt('handoff')} who; sleep 3; echo to-the-end`, {timeout: 1000})
  );
  const long = await go('long');
  check(long.out.includes('to-the-end'), "a script's call outlasts a short timeout", long.out);
}
showFiled();
await finish();

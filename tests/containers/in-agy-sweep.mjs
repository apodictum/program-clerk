// Inside agy.sh's container, STAGE=sweep: a whole `/sweep` in Antigravity's terminal, its sandbox on. A
// stand-in model makes the calls the skill names, as the lead and as each pass's agent, so this shows what
// the agents are given and what the person is asked, and no model's judgment. It needs no sign-in and no
// network, at no cost.

import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {agyStage, helper, scriptAt, shell} from './agy-stage.mjs';
import {PROJECT, expected, routes, showFiled, summaries, unsettled} from './skills-stand-in.mjs';
import {scripted} from './stand-in-gemini.mjs';
import {sweepScript} from './sweep-script.mjs';

const BRAIN = join(homedir(), '.gemini', 'antigravity-cli', 'brain');
const CUT = /truncated due to being too long[\s\S]*?file:\/\/(\S+output\.txt)/;

const {model, tui, check, open, go, finish} = await agyStage(PROJECT, routes);

// What an agent has of a command: its output whole, after a read of the file where it was cut.
const cuts = new Set();
function* told(command) {
  const given = yield shell(command);
  const file = CUT.exec(given)?.[1];
  if (file === undefined) return given;
  cuts.add(command);
  yield {name: 'read_file', args: {Path: file}};
  return readFileSync(file, 'utf8');
}
const writes = (path, content) => ({name: 'write_file', args: {Path: path, Content: content}});
function* startAll(prompts, started) {
  for (const prompt of prompts) yield helper(prompt);
  yield {idle: started};
}
const setStep = (step, script) => model.steps.set(step, scripted(script));
const {lead, ran} = sweepScript({told, startAll, setStep, scriptAt, writes});
model.steps.set('leading', scripted(lead));
let report = '';
model.steps.set(
  'sweep',
  scripted(function* () {
    yield shell(`${scriptAt('handoff')} who`);
    yield helper('go leading');
    yield {idle: 1};
    report = 'given';
    return 'finished sweep';
  })
);

await open();
console.log('\n== /sweep');
const r = await go('sweep', {until: 'never', cap: 240_000, isDone: () => report !== ''});
await sleep(3000);
const logs = readdirSync(BRAIN)
  .map(id => join(BRAIN, id, '.system_generated', 'logs', 'transcript_full.jsonl'))
  .filter(file => existsSync(file))
  .map(file =>
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => JSON.parse(line))
  );
const person = logs.find(rows => rows.some(row => row.source === 'USER_EXPLICIT')) ?? [];
const messages = person.filter(row => /has gone idle/.test(row.content ?? ''));
const done = /REPORT (\{.*\})/.exec(messages.at(-1)?.content ?? '')?.[1];
check(
  r.questions.join() === 'ours',
  'one question in the whole sweep, ours',
  r.questions.join() + r.seen
);
check(messages.length === 1, "one message to the person's session", String(messages.length));
check(done !== undefined, "which is the lead's report", r.seen);
console.log(`  ${done}; ${logs.length - 2} agents of the passes, ${ran.most} at once at most`);
check(/"who":"agents"/.test(done ?? ''), 'with what its agents used');
const shown = [...cuts].filter(command => command.includes(' show '));
check(shown.length === 0, 'every page came whole', shown.join('\n'));
console.log(
  `  cut, and read from the file: ${[...cuts].map(c => c.split('scripts/')[1]).join('; ') || 'none'}`
);
const wrong = [...expected].filter(([path, fact]) => summaries.get(path) !== `Decides: ${fact}.`);
check(wrong.length === 0, 'every note was read to its last line', JSON.stringify(wrong));
check(unsettled().length === 0, 'every suggestion is settled', unsettled().join());
showFiled();
tui.stop();
await finish();

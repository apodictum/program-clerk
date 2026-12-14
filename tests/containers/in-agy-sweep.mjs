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
const jsonIn = text => JSON.parse(/^\{[\s\S]*^\}/m.exec(text.replace(/\r/g, ''))?.[0] ?? 'null');

/** Every page of a worksheet, as its harness shows them. */
function* pagesOf(harness, worksheet) {
  let text = '';
  for (let page = 1; page !== null;) {
    const given = yield* told(`${harness} show --worksheet=${worksheet} --page=${page}`);
    text += given;
    page = given.includes(`--page=${page + 1} ---`) ? page + 1 : null;
  }
  return text.replace(/\r/g, '');
}
const worksheetIn = text => /(\/\S+?\.json)/.exec(text)?.[1];
const writes = (path, value) => ({
  name: 'write_file',
  args: {Path: path, Content: JSON.stringify(value)}
});

const enrichAgent = ({holder, scratch, recordsFile, limit, mode, outline}) =>
  function* () {
    const harness = scriptAt('sweep/enrich');
    const how = {backfill: '', stale: '--stale', refresh: '--refresh'}[mode];
    const prepared = yield* told(
      `${harness} prepare ${how} ${outline ? '--outline' : ''} --holder=${holder} ${recordsFile ? `--records=${recordsFile}` : `--limit=${limit}`}`
    );
    const worksheet = worksheetIn(prepared);
    const text = yield* pagesOf(harness, worksheet);
    const items = text.split(/^item \d+ of \d+: /m).slice(1);
    const enrichments = Object.fromEntries(
      items.map(item => [
        /^\S+/.exec(item)[0],
        {
          summary: `Decides: ${/\*\*Decided:\*\* (.*)\./.exec(item)?.[1] ?? 'unread'}.`,
          key_concepts: ['stage'],
          tags_suggested: [],
          related_proposed: [],
          edge_classifications: {},
          complexity: 'prose'
        }
      ])
    );
    const file = join(scratch, 'enrichments.json');
    yield writes(file, enrichments);
    yield* told(`${harness} apply --worksheet=${worksheet} --enrichments=${file}`);
    return `enriched ${items.length}`;
  };

const JUDGED = {
  edgeType: 'related-to',
  tagSuggestion: 'reject',
  newTag: 'reject',
  duplicate: 'reject'
};
const triageAgent = ({holder, scratch, limit, triageKind}) =>
  function* () {
    const harness = scriptAt('sweep/triage');
    const prepared = yield* told(
      `${harness} prepare ${triageKind} --claim --holder=${holder} --limit=${limit}`
    );
    const worksheet = worksheetIn(prepared);
    const text = yield* pagesOf(harness, worksheet);
    const ids = [...text.matchAll(/^item \d+ of \d+: (\S+)/gm)].map(([, id]) => id);
    const file = join(scratch, 'decisions.json');
    yield writes(file, Object.fromEntries(ids.map(id => [id, JUDGED[triageKind]])));
    yield* told(`${harness} resolve ${triageKind} --worksheet=${worksheet} --decisions=${file}`);
    return `settled ${ids.length}`;
  };

let most = 0;
function* lead() {
  const sweep = scriptAt('sweep/sweep');
  let plan = jsonIn(yield* told(`${sweep} begin`));
  let started = 0;
  while (plan.status === 'dispatch') {
    const agents = plan.dispatch.flatMap(({pass, agents = []}) =>
      agents.map(agent => ({...agent, pass}))
    );
    most = Math.max(most, agents.length);
    for (const agent of agents) {
      const step = `pass_${++started}`;
      model.steps.set(step, scripted((agent.pass === 'enrich' ? enrichAgent : triageAgent)(agent)));
      yield helper(`go ${step}`);
    }
    yield {idle: started};
    plan = jsonIn(yield* told(`${sweep} next`));
  }
  yield* told(`${scriptAt('sweep/retire')} all`);
  return `REPORT ${JSON.stringify({status: plan.status, reason: plan.reason, usage: plan.usage})}`;
}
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
console.log(`  ${done}; ${logs.length - 2} agents of the passes, ${most} at once at most`);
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

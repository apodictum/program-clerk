// What a `/sweep`'s lead and the agents of its passes do by the skill, for a stand-in model in any harness:
// each a generator that yields a call and gets its output. No model judges here: an agent's summary is the
// note's last line, so a page that came cut shows.

import {join} from 'node:path';

const jsonIn = text => JSON.parse(/^\{[\s\S]*^\}/m.exec(text.replace(/\r/g, ''))?.[0] ?? 'null');
const worksheetIn = text => /(\/\S+?\.json)/.exec(text)?.[1];

const JUDGED = {
  edgeType: 'related-to',
  tagSuggestion: 'reject',
  newTag: 'reject',
  duplicate: 'reject'
};

/**
 * `told` yields a command's call and returns its output whole. `startAll` yields what starts an agent on
 * each of its prompts, and returns once all of them are done: the second argument is how many the sweep
 * started by then. `setStep` names what a prompt's `go <step>` runs.
 */
export const sweepScript = ({told, startAll, setStep, scriptAt, writes}) => {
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
      yield writes(file, JSON.stringify(enrichments));
      yield* told(`${harness} apply --worksheet=${worksheet} --enrichments=${file}`);
      return `enriched ${items.length}`;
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
      yield writes(
        file,
        JSON.stringify(Object.fromEntries(ids.map(id => [id, JUDGED[triageKind]])))
      );
      yield* told(`${harness} resolve ${triageKind} --worksheet=${worksheet} --decisions=${file}`);
      return `settled ${ids.length}`;
    };

  const ran = {most: 0, agents: 0};
  return {
    ran,
    lead: function* () {
      const sweep = scriptAt('sweep/sweep');
      let plan = jsonIn(yield* told(`${sweep} begin`));
      let started = 0;
      while (plan.status === 'dispatch') {
        const agents = plan.dispatch.flatMap(({pass, agents = []}) =>
          agents.map(agent => ({...agent, pass}))
        );
        const prompts = agents.map(agent => {
          const step = `pass_${++started}`;
          setStep(step, (agent.pass === 'enrich' ? enrichAgent : triageAgent)(agent));
          return `go ${step}`;
        });
        ran.most = Math.max(ran.most, agents.length);
        ran.agents = Math.max(ran.agents, started);
        yield* startAll(prompts, started);
        plan = jsonIn(yield* told(`${sweep} next`));
      }
      yield* told(`${scriptAt('sweep/retire')} all`);
      return `REPORT ${JSON.stringify({status: plan.status, reason: plan.reason, usage: plan.usage})}`;
    }
  };
};

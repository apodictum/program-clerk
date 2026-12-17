// The whole task of each agent a sweep's plan names, so its lead passes it on and opens no pass's reference,
// which would stay in its context for every later call.

import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replace(/\\/g, '/');
const scriptAt = name => `node "${ROOT}scripts/sweep/${name}.mjs"`;

const HARNESSED =
  'Keep the worksheet where the script puts it, and read every page with show, each in a call of its own, with no loop, pipe, or redirect.';
const REPORT = "Return the harness's JSON report and at most five lines on skips and failures.";

const enrich = ({mode, outline, holder, scratch, recordsFile, records, limit}) => {
  const how = {backfill: '', stale: ' --stale', refresh: ' --refresh'}[mode];
  const which = recordsFile ? `"--records=${recordsFile}"` : `--limit=${limit}`;
  return {
    description: `Enrich ${records ?? limit} notes, mode ${mode}${outline ? ' with outline' : ''}`,
    task: [
      `Run its steps in mode ${mode}${outline ? ' with outline' : ''}. Prepare with \`${scriptAt('enrich')} prepare${how}${outline ? ' --outline' : ''} --holder=${holder} ${which}\`.`,
      HARNESSED,
      "Write the enrichment for every item by the field guide, whose rules bind you, and judge each kind of item as its section says. Answer null only for a note you can't judge.",
      `Write the enrichments to ${scratch}/enrichments.json, remove no file or folder, and apply.`,
      REPORT
    ]
  };
};

const JUDGE = {
  newTag:
    'Judge every item by the Judgment sections, whose leanings bind you. Answer "defer" or null for one you can\'t decide, never a forced answer: resolve reopens it.',
  edgeType:
    'Judge every item by the type table. When in doubt, answer "reject" (cites is correct) and don\'t force a type; read a prior as the Judgment section says, accepting its type only when the sentence around the link states it. Answer "skip" for an item you can\'t judge.',
  duplicate:
    'Judge every pair by the Judgment table. Never merge: mark a true duplicate "merge-candidate" for the person\'s session. When in doubt between "related" and "reject", answer "reject": a cross-reference must reflect real kinship, not a coincidence of embeddings.'
};
JUDGE.tagSuggestion = JUDGE.newTag;

const triage = ({triageKind: kind, holder, scratch, limit}) => ({
  description: `Triage up to ${limit} ${kind} suggestions`,
  task: [
    `Run its steps for kind ${kind}. Prepare with \`${scriptAt('triage')} prepare ${kind} --claim --holder=${holder} --limit=${limit}\`.`,
    HARNESSED,
    JUDGE[kind],
    `Write the decisions to ${scratch}/decisions.json, remove no file or folder, and resolve.`,
    REPORT
  ]
});

const reports = ({holder, scratch, limit, project}) => ({
  description: "Triage the server's reports",
  task: [
    `Claim up to ${limit} pending suggestions of each kind, inefficiencyDetected and infrastructureUpgrade, with claim_suggestions and holder ${holder}, keeping each claim's claimToken.`,
    `Check each signal against live data, then resolve with resolve_suggestions_batch, resolvedBy "${holder}", and that claim's claimToken: reject a by-design condition with a reason.`,
    project
      ? `Accept a real one only after filing its remediation as a Backlog item on the queue of project ${project}, its text written to a file such as ${scratch}/item-1.txt. Remove no file or folder.`
      : 'Reopen a real one with reopen_suggestion, and give its remediation in your report: this session works in no project whose queue could hold it.',
    'Never resolve infrastructureUpgrade: reopen it with reopen_suggestion and list it in your report.',
    'Return one line for each item: signal, current and threshold, decision, and reason.'
  ]
});

const TASKS = {enrich, tags: triage, edges: triage, duplicates: triage, reports};

/**
 * What starts one agent of `pass`: its `agent`, a `description`, and its `prompt`. `readsRules`: the harness
 * takes none of the plugin's agents, so this one reads its rules itself. `fileTool`: the name of the tool
 * that writes a file, where a model takes another.
 */
export const startOf = (pass, fields, {readsRules = false, fileTool = '', project = ''} = {}) => {
  const agent = pass === 'reports' ? 'sweep-tools' : 'sweep';
  const {description, task} = TASKS[pass]({...fields, project});
  const rules = readsRules ? [`Read ${ROOT}agents/${agent}.md first: its rules bind you.`] : [];
  const writes = fileTool
    ? [`Write a file of yours with ${fileTool} alone: its folder is there already.`]
    : [];
  const prompt = [
    ...rules,
    `Follow ${ROOT}skills/sweep/references/${pass}.md.`,
    ...writes,
    ...task
  ].join(' ');
  return {agent: `program-clerk:${agent}`, description, prompt};
};

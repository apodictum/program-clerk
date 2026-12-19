// SessionStart. A hook of its own, since Claude Code caps each hook's output at 10,000 characters;
// the server fits the rules under that.

import {HOOK_BUDGET_MS, SESSION_ID, connectionOf, readPayload} from '../lib/common.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {call, jsonOf} from '../lib/http.mjs';
import {identityOf, topOf} from '../lib/checkout.mjs';
import {keepRules, keptRules, watched} from '../lib/kept-rules.mjs';
import {markRulesGiven, tellStart} from '../lib/lease.mjs';
import {findProject, keptProject, loadFor} from '../lib/project.mjs';

const deadline = Date.now() + HOOK_BUDGET_MS;

const main = async () => {
  const conn = connectionOf();
  if (!conn) return;
  const payload = readPayload();
  if (payload.agent_id) return;
  const top = topOf(payload.cwd, deadline);
  if (!top) return;
  const who = identityOf(top, deadline);
  const {ask, seen} = watched((path, opts) => call(conn, path, {...opts, deadline}));
  const {loaded: answer} = await loadFor(
    keptProject(conn, who),
    findProject(conn, who, ask),
    name => (name ? ask(`/projects/${name}/rules`) : null)
  );
  const harness = harnessOf();
  const at = {whose: 'project', place: who.identity, harness};
  const text = answer?.status === 200 ? jsonOf(answer.text)?.text : '';
  const given = typeof text === 'string' ? text.trimEnd() : '';
  if (seen.isSure) keepRules(conn, at, given);
  const told = given || (seen.isOut ? keptRules(conn, at) : '');
  if (told) tellStart(payload.session_id, `${told}\n`);
  if (answer?.status !== 200) return;
  // Where the start's lines reach no model, `/pickup` gives the rules instead.
  const session = typeof payload.session_id === 'string' ? payload.session_id : '';
  if (harness?.startReachesModel && SESSION_ID.test(session)) markRulesGiven(session);
};

await main().catch(() => {});

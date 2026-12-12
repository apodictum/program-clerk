// SessionStart: the rules above the project, the team's (`--whose=team`) or the person's own
// (`--whose=me`), in a checkout or not. A hook each, since Claude Code caps each hook's output.

import {RULES_ABOVE, accountRules} from '../lib/account-rules.mjs';
import {HOOK_BUDGET_MS, SESSION_ID, connectionOf, readPayload} from '../lib/common.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {markRulesGiven, tellStart} from '../lib/lease.mjs';

const deadline = Date.now() + HOOK_BUDGET_MS;

const main = async () => {
  const whose = RULES_ABOVE.find(name => process.argv.includes(`--whose=${name}`));
  const conn = connectionOf();
  if (!whose || !conn) return;
  const payload = readPayload();
  const {answered, text} = await accountRules(conn, whose, {deadline});
  if (text) tellStart(payload.session_id, `${text.trimEnd()}\n`);
  const session = typeof payload.session_id === 'string' ? payload.session_id : '';
  if (answered && harnessOf()?.startReachesModel && SESSION_ID.test(session))
    markRulesGiven(session, undefined, whose);
};

await main().catch(() => {});

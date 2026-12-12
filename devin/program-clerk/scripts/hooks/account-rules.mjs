// SessionStart: the rules above the project, the team's (`--whose=team`), in a checkout of one of its
// repositories, or the person's own (`--whose=me`), in any folder. A hook each, since Claude Code
// caps each hook's output.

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
  const {given, text} = await accountRules(conn, whose, {cwd: payload.cwd, deadline});
  if (text) tellStart(payload.session_id, `${text.trimEnd()}\n`);
  const session = typeof payload.session_id === 'string' ? payload.session_id : '';
  if (given && harnessOf()?.startReachesModel && SESSION_ID.test(session))
    markRulesGiven(session, undefined, whose);
};

await main().catch(() => {});

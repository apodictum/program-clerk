// SessionStart, in the background: renews the key in the person's key file when it is due, so a
// machine's key never reaches its date. Claude Code alone, whose tools read the key file at each
// call and which runs this hook without holding up the start. A refusal waits for the next session's
// brief to say it. Fails open: nothing is printed here.

import {connectionOf} from '../lib/common.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {renewKey} from '../lib/renew.mjs';

// Under the hook's 30 s timeout, since a renewal cut after the account system took it leaves the
// key file on the replaced secret until the next start sends the pair again.
const RENEW_BUDGET_MS = 25_000;

const main = async () => {
  if (harnessOf()?.toolsReadKeyFile !== true) return;
  await renewKey(connectionOf(), {deadline: Date.now() + RENEW_BUDGET_MS});
};

await main().catch(() => {});

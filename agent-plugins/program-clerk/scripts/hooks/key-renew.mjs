// SessionStart. On a harness with no background hook, a quick hook starts the renewal in a process
// of its own. Fails open and silent: the next start's brief says a refusal.

import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {connectionOf} from '../lib/common.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {renewKey} from '../lib/renew.mjs';

// Under the hook's 30 s timeout, since a renewal cut after the account system took it leaves the
// key file on the replaced secret until the next start sends the pair again.
const RENEW_BUDGET_MS = 25_000;

const DETACHED = '--detached';

// This hook again, in a process of its own that outlives it.
const detach = () => {
  const args = [fileURLToPath(import.meta.url), ...process.argv.slice(2), DETACHED];
  spawn(process.execPath, args, {detached: true, stdio: 'ignore', windowsHide: true}).unref();
};

const main = async () => {
  const harness = harnessOf();
  if (harness?.renewsKey !== true) return;
  if (!harness.backgroundHooks && !process.argv.includes(DETACHED)) {
    detach();
    return;
  }
  await renewKey(connectionOf(), {deadline: Date.now() + RENEW_BUDGET_MS});
};

await main().catch(() => {});

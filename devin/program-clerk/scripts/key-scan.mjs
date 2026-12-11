// The issue keys in the checkout's recent history, for `/pc trackers` to propose a Linear or Jira
// tracker; it reads git alone:
//
//   node key-scan.mjs [--commits <n>] [--json]

import {argsOf} from './lib/common.mjs';
import {topOf} from './lib/checkout.mjs';
import {COMMITS, scanKeys, scanLine} from './lib/key-scan.mjs';

try {
  const {commits = String(COMMITS), json = false} = argsOf(process.argv.slice(2), ['json']);
  const count = Number(commits);
  if (!Number.isInteger(count) || count < 1)
    throw new RangeError('--commits takes a whole number of commits, 1 or more');
  const top = topOf(process.cwd());
  if (!top) throw new Error("not in a git checkout: run it from the project's checkout");
  const found = await scanKeys(top, {commits: count});
  if (json) process.stdout.write(`${JSON.stringify(found, null, 2)}\n`);
  else if (found.length === 0) process.stdout.write(`no issue keys in the last ${count} commits\n`);
  else process.stdout.write(`${found.map(scanLine).join('\n')}\n`);
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}

import {argsOf, asksHelp} from './lib/args.mjs';
import {topOf} from './lib/checkout.mjs';
import {COMMITS, scanKeys, scanLine} from './lib/key-scan.mjs';

const USAGE = 'usage: key-scan.mjs [--commits N] [--json]';

const scan = async argv => {
  const takes = {values: ['commits'], flags: ['json'], usage: USAGE};
  const {commits = String(COMMITS), json = false} = argsOf(argv, takes);
  const count = Number(commits);
  if (!Number.isInteger(count) || count < 1)
    throw new RangeError('--commits takes a whole number of commits, 1 or more');
  const top = topOf(process.cwd());
  if (!top) throw new Error("not in a git checkout: run it from the project's checkout");
  const found = await scanKeys(top, {commits: count});
  if (json) return JSON.stringify(found, null, 2);
  if (found.length === 0) return `no issue keys in the last ${count} commits`;
  return found.map(scanLine).join('\n');
};

try {
  const argv = process.argv.slice(2);
  process.stdout.write(`${asksHelp(argv) ? USAGE : await scan(argv)}\n`);
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}

//   node lint.mjs [--quiet] [--category=a,b] [--max=N] [--no-fetch]
//
//   --quiet     one `category<TAB>path<TAB>detail` line a finding, none left out
//   --max=N     the findings the full report shows per category
//   --no-fetch  no read of a sparse note's whole text, so its `related:` links go uncounted
//
// Exit 0 clean, 1 with findings, 2 on a usage error or a failed call.

import {run} from './lib/hygiene.mjs';

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = err.exitCode ?? 2;
}

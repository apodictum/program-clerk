// The rules of every project of the account beside the person's own: `start` writes them in pages for one
// reader, `list` shows what it found, and `file` proposes what the person picked. Exit 2 on a usage error.

import {run} from './lib/rules-review.mjs';

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = err instanceof TypeError ? 2 : 1;
}

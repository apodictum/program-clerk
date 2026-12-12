//   node check.mjs [--update]
//
// Exit 1 when the checkout moved, 2 on a usage error.

import {run} from './lib/check.mjs';

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = err instanceof TypeError ? 2 : 1;
}

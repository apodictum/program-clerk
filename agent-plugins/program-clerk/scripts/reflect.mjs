// What the person keeps telling their agents in this checkout: `start` writes their messages in pages
// for the readers, and `file` files what the readers found. Exit 2 on a usage error.

import {run} from './lib/reflect.mjs';

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = err instanceof TypeError ? 2 : 1;
}

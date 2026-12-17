// Run in a terminal of the person's own: `set` reads the token without showing it.

import {run} from './lib/forge-cli.mjs';

try {
  await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}

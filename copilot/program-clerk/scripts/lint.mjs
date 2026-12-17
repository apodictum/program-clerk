// Exit 0 clean, 1 with findings, 2 on a usage error or a failed call.

import {run} from './lib/hygiene.mjs';

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = err.exitCode ?? 2;
}

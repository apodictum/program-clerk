// Exit 0 ok, 1 a failed call or a resolve with failures, 2 a usage error, 3 decisions refused
// before any write.

import {run} from '../lib/triage.mjs';

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = err.exitCode ?? (err instanceof TypeError ? 2 : 1);
}

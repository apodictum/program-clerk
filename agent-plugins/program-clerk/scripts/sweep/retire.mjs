// Exit 0 ok, 1 a failed call, a project not read, or a move that failed, 2 a usage error.

import {run} from '../lib/retire.mjs';

try {
  await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = err instanceof TypeError ? 2 : 1;
}

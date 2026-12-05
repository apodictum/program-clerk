// The data model's retirement for one project: `plan` reads its lessons, decisions, marks, and
// session records and writes what is due; `apply` writes the plan's marks and moves its decisions.
//
//   node retire.mjs plan <project> [--out FILE] [--agents FILE]
//   node retire.mjs apply <FILE>
//
// Exit 0 ok, 1 a failed call or a move that failed, 2 a usage error.

import {run} from '../lib/retire.mjs';

try {
  await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = err instanceof TypeError ? 2 : 1;
}

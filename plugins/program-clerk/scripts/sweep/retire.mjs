// The data model's retirement: `all` runs every project's mechanical pass under the account's sweep
// lease; `plan` reads one project's lessons, decisions, marks, and session records and writes what
// is due; `apply` writes a plan's marks, and with --decisions moves its decisions; `archive-stack`
// moves a stack kept as a log to the archive and writes the current view a file holds.
//
//   node retire.mjs all [--out FILE]
//   node retire.mjs plan <project> [--out FILE] [--agents FILE]
//   node retire.mjs apply <FILE> [--decisions]
//   node retire.mjs archive-stack <project> --file FILE
//
// Exit 0 ok, 1 a failed call, a project not read, or a move that failed, 2 a usage error.

import {run} from '../lib/retire.mjs';

try {
  await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = err instanceof TypeError ? 2 : 1;
}

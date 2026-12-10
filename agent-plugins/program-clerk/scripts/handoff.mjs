// A handoff's moves from the shell, for the `handoff` skill:
//
//   node handoff.mjs who [<path>] [--json]
//   node handoff.mjs attach <id> [--from <worktree>] [--base <branch>] [--file <patch>] [--json]
//   node handoff.mjs fetch <id> [<file>] [--json]

import {run} from './lib/handoff-cli.mjs';

try {
  await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}

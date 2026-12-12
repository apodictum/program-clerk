//   node wrap.mjs <file> [--slug S] [--project P]
//   node wrap.mjs baseline                          the checkout's state alone
//
// <file> holds a `title:` line, a `summary:` line, a `---` line, then the log's body.

import {run} from './lib/wrap.mjs';

try {
  await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}

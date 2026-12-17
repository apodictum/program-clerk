// `run.mjs <script> <arguments>`, started through the launcher in the state folder alone.

import {enter} from './lib/run.mjs';

let script;
try {
  script = enter(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}
if (script) await import(script);

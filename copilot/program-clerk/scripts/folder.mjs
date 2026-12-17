// Prints a new folder in the temp folder, where the agent can write a file for a script without asking the
// person. The script that takes the file removes it and the folder. Exit 2 on a usage error.

import {argsOf, asksHelp} from './lib/args.mjs';
import {workFolder} from './lib/sandbox.mjs';

const USAGE = 'usage: folder.mjs   print a new folder to write one file for a script in';
const argv = process.argv.slice(2);

try {
  if (asksHelp(argv)) console.log(USAGE);
  else {
    argsOf(argv, {usage: USAGE});
    console.log(workFolder());
  }
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = err instanceof TypeError ? 2 : 1;
}

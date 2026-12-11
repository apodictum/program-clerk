// The person's own Program Clerk key, for a harness whose hooks get no plugin option. Run it in a
// terminal of your own; `set` reads the key without showing it:
//
//   node key.mjs pair          make this machine's key on the account's Keys page, with no copying:
//                              the page hands it here, or shows a code to type
//   node key.mjs pair <code>   finish a pairing with the code the page showed
//   node key.mjs set           save the key from the account's Keys page, and check it with the server
//   node key.mjs show          say whether a key is saved, and whether the server takes it
//   node key.mjs remove        delete the saved key

import {run} from './lib/key-cli.mjs';

try {
  await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}

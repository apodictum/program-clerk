// The tokens Program Clerk reads a forge with when no CLI of the forge reads its API (Forgejo). Run
// it in a terminal of your own; `set` reads the token without showing it:
//
//   node forge.mjs token set <host>     save a token made on the instance's Settings > Applications
//                                       page, and check it; <host> may be an address with a port or
//                                       a path, such as http://git.example.com:3000
//   node forge.mjs token show [<host>]  list the hosts with a saved token, or check <host>'s
//   node forge.mjs token remove <host>  delete <host>'s token

import {run} from './lib/forge-cli.mjs';

try {
  await run(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}

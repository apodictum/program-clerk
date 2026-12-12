// SessionStart. Fails open: an unreachable server or an unreadable answer prints nothing. A missing
// or refused key and a suspended account print a line, since every hook goes quiet with them.

import {run} from '../lib/brief-run.mjs';

await run();

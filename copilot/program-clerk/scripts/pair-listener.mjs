// Outlives the hook that starts it. Prints its port once, for the hook; the hook's end closes that
// pipe.

import {servePairing} from './lib/pair.mjs';

process.stdout.on('error', () => {});
await servePairing().catch(() => {});

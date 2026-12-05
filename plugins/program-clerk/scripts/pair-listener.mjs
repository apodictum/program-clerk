// Started by `/pc pair`'s hook in a process of its own, which outlives the hook: waits at
// `127.0.0.1` for the Keys page to hand over this machine's code, finishes the pairing, and ends.
// Prints its port once, for the hook; the hook's end closes that pipe.

import {servePairing} from './lib/pair.mjs';

process.stdout.on('error', () => {});
await servePairing().catch(() => {});

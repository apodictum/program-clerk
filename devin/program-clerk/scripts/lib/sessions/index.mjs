// Each harness's sessions behind one interface: `filesFor` a checkout's folders, `{id, file}` for every
// session that may be one of its own; `read` a file, its lines as `{at, said}` and `{replied}`, or null
// for another folder's session or a program's; `lastModelOf` the session a script runs in, and
// `usageSince` a time in it.

import {sessions as claudeCode} from './claude-code.mjs';

const BY_HARNESS = new Map([['claude-code', claudeCode]]);

/** Null for a harness whose sessions the plugin doesn't read. */
export const readerOf = harness => BY_HARNESS.get(harness.name) ?? null;

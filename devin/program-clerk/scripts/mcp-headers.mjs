// Claude Code runs it at each connection and again after a refused call, so a key saved mid-session
// reaches the tools. With no key it prints `{}`, which leaves them to Claude Code's own sign-in.

import {savedKeyOf} from './lib/common.mjs';

const key = savedKeyOf();
process.stdout.write(JSON.stringify(key ? {Authorization: `Bearer ${key}`} : {}));

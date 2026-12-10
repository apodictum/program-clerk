// Claude Code's headersHelper for the plugin's MCP server: the person's key file as a bearer header.
// Claude Code runs it at each connection and again after a refused call, so a key saved mid-session
// reaches the tools. With no key it prints `{}`, which leaves the tools to Claude Code's own sign-in.

import {personKeyFileOf, readText} from './lib/common.mjs';

const key = readText(personKeyFileOf()).trim();
process.stdout.write(JSON.stringify(key ? {Authorization: `Bearer ${key}`} : {}));

// The account's MCP server on stdio, from the key file, for a harness whose tools read no key file
// of their own, such as OpenCode 1's, which the plugin's `config` hook names
// (`node mcp-bridge.mjs --harness=opencode-1 <address>`), and grok's, through the launcher in the
// state folder. `--harness=` names the harness in the User-Agent, which the server counts calls by;
// `--toolset` asks for `core` and the skills' tools.

import {bridge} from './lib/mcp-bridge.mjs';
import {toolsetAddress} from './lib/skill-tools.mjs';

const url = process.argv.slice(2).find(arg => !arg.startsWith('--'));
if (!url) {
  process.stderr.write('[pc] mcp-bridge.mjs takes the MCP address as its argument\n');
  process.exit(1);
}
const address = process.argv.includes('--toolset') ? toolsetAddress(url) : url;
await bridge({input: process.stdin, output: process.stdout, url: address}).catch(error => {
  process.stderr.write(`[pc] ${error.message}\n`);
  process.exitCode = 1;
});

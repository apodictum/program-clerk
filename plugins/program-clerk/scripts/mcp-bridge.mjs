// OpenCode 1's MCP server for the account, which the plugin's `config` hook names:
// `node mcp-bridge.mjs --harness=opencode <address>`, the address the plugin's `.mcp.json` names.

import {bridge} from './lib/mcp-bridge.mjs';

const url = process.argv.slice(2).find(arg => !arg.startsWith('--'));
if (!url) {
  process.stderr.write('[pc] mcp-bridge.mjs takes the MCP address as its argument\n');
  process.exit(1);
}
await bridge({input: process.stdin, output: process.stdout, url}).catch(error => {
  process.stderr.write(`[pc] ${error.message}\n`);
  process.exitCode = 1;
});

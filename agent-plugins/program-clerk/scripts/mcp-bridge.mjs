//   node mcp-bridge.mjs --harness=<name> [--toolset] <address>
//
// `--harness=` names the harness in the User-Agent, which the server counts calls by; `--toolset`
// asks for `core` and the skills' tools.

import {harnessOf} from './lib/harness.mjs';
import {bridge} from './lib/mcp-bridge.mjs';
import {toolsetAddress, wholeListAddress} from './lib/skill-tools.mjs';

const url = process.argv.slice(2).find(arg => !arg.startsWith('--'));
if (!url) {
  process.stderr.write('[pc] mcp-bridge.mjs takes the MCP address as its argument\n');
  process.exit(1);
}
const harness = harnessOf() ?? {};
const addressOf = harness.loadsEveryTool ? wholeListAddress : toolsetAddress;
const address = process.argv.includes('--toolset') ? addressOf(url, harness) : url;
await bridge({input: process.stdin, output: process.stdout, url: address}).catch(error => {
  process.stderr.write(`[pc] ${error.message}\n`);
  process.exitCode = 1;
});

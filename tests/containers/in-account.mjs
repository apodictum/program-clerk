// Runs inside the test image for account.sh: the plugin installed from the commit `REF`, its key
// option set from stdin, and one signed-in edit-gate session against the real server in a throwaway
// repository. The key reaches `claude plugin configure` alone, never the session's environment, and
// the session gets the Write tool and none of the plugin's MCP tools. Prints the session's holder
// prefix (the container's host) and its evidence, for the host to check against the server.

import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {hostname} from 'node:os';
import {gateArgs, installPlugin, makeSandbox, report, session} from './setup.mjs';

const MCP_SERVER = 'mcp__plugin_program-clerk_program-clerk';

const key = readFileSync(0, 'utf8').trim();
if (!key) throw new TypeError('the key comes on stdin');
installPlugin(process.env.REF);
execFileSync('claude', ['plugin', 'configure', 'program-clerk@program-clerk', '--values-stdin'], {
  input: JSON.stringify({key}),
  stdio: ['pipe', 'ignore', 'inherit']
});
const cwd = makeSandbox('pc-test-sandbox');
console.log(`host: ${hostname().split('.')[0]}`);
const result = await session(gateArgs(['--disallowedTools', MCP_SERVER]), {cwd, env: {}});
report('one session on the account', result, cwd);

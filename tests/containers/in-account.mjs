// Inside account.sh's container. The key reaches the key file alone, never the session's
// environment. Prints the session's holder prefix, the container's host, for the host to check
// against the server.

import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {homedir, hostname} from 'node:os';
import {join} from 'node:path';
import {gateArgs, installPlugin, makeSandbox, refuseRenewal, report, session} from './setup.mjs';

const MCP_SERVER = 'mcp__plugin_program-clerk_program-clerk';

const key = readFileSync(0, 'utf8').trim();
if (!key) throw new TypeError('the key comes on stdin');
refuseRenewal();
installPlugin(process.env.REF);
execFileSync(
  'node',
  [join(homedir(), 'program-clerk/plugins/program-clerk/scripts/key.mjs'), 'set'],
  {
    input: `${key}\n`,
    stdio: ['pipe', 'inherit', 'inherit']
  }
);
const cwd = makeSandbox('pc-test-sandbox');
console.log(`host: ${hostname().split('.')[0]}`);
const result = await session(gateArgs(['--disallowedTools', MCP_SERVER]), {cwd, env: {}});
report('one session on the account', result, cwd);

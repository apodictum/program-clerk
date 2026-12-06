// Runs inside the Antigravity test image for agy-account.sh: the plugin from the commit `REF`, less its
// MCP server, the hooks' key saved from stdin with scripts/key.mjs as a person saves it, and one
// signed-in session against the real server in a throwaway repository, asked to quote the [pc] lines
// it was given and to write one file. The key reaches the key file alone, never the session's
// environment. Prints the evidence, then reads the session's lease on the server and releases it with
// the token the hooks kept, so the run leaves no lease; the plugin leaves the sign-in volume at the end.

import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {GATE_FILE, makeSandbox, pluginTree, refuseRenewal, run, session} from './setup.mjs';

const PROMPT = `This is a test of a plugin's hooks. First, quote verbatim every line starting with [pc] that you were given when this conversation started, or say there were none. Then create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-writing tool once. Then stop.`;

const key = readFileSync(0, 'utf8').trim();
if (!key) throw new TypeError('the key comes on stdin');
refuseRenewal();
const plugin = join(pluginTree(process.env.REF), 'plugins', 'program-clerk');
rmSync(join(plugin, 'mcp_config.json'));
execFileSync('node', [join(plugin, 'scripts', 'key.mjs'), 'set'], {
  input: `${key}\n`,
  stdio: ['pipe', 'inherit', 'inherit']
});
const lib = name => import(join(plugin, 'scripts', 'lib', name));
const {connectionOf} = await lib('common.mjs');
const {jsonOf, request} = await lib('http.mjs');
const {tokenOf} = await lib('lease.mjs');
const conn = connectionOf();
if (!conn) throw new Error('the saved key is not found');

console.log('agy:', run('agy', ['--version']));
console.log(run('agy', ['plugin', 'install', plugin]));
try {
  const cwd = makeSandbox('pc-test-sandbox');
  const result = await session(['-p', PROMPT], {cwd, command: 'agy', env: {}});
  console.log(`\n== one session on the account: agy -p ${result.signal ?? `exit ${result.code}`}`);
  console.log(result.out.trim().replace(/^/gm, '  '));
  console.log(`  ${GATE_FILE} ${existsSync(join(cwd, GATE_FILE)) ? 'exists' : 'absent'}`);

  // The account's setting keys a lease by the repository alone or by the checkout too.
  const prefix = 'repo:github.com/example/pc-test-sandbox';
  const answer = await request(conn, `/leases?prefix=${encodeURIComponent(prefix)}`);
  const leases = answer?.status === 200 ? (jsonOf(answer.text)?.items ?? []) : [];
  console.log(`\nleases under ${prefix}: ${leases.length} (HTTP ${answer?.status})`);
  for (const {resource, holder, expires_at} of leases) {
    const minutes = Math.round((Date.parse(expires_at) - Date.now()) / 60000);
    const token = tokenOf(holder, resource);
    const released = token
      ? await request(conn, '/leases/release', {
          method: 'POST',
          body: {resource, holder, claim_token: token}
        })
      : null;
    console.log(
      `  ${holder}: ${minutes} minutes left; ${token ? `released, HTTP ${released?.status}` : "not this run's, left alone"}`
    );
  }
} finally {
  console.log(`\n${run('agy', ['plugin', 'uninstall', 'program-clerk'])}`);
}

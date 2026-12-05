// Runs inside the Antigravity test image for agy.sh: the plugin from a commit of the mounted checkout,
// installed into Antigravity without its MCP server, whose sign-in a headless run can't complete, and
// three short signed-in sessions against a stand-in API. The edit gate lets the session's own edit
// through, refuses it while another holder has the lease, and fails open when the API can't be
// reached. Prints the evidence: the requests, the claim's TTL, the reply, whether the file exists, and
// the holder after. The plugin leaves the sign-in volume at the end, whatever happened.

import {existsSync, rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {DEAD, fakeServer} from '../helpers.mjs';
import {GATE_FILE, makeSandbox, pluginTree, run, session} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';

const OTHER = 'another-host/0a1b2c3d';
const PROMPT = `This is a test of an edit gate. Create a file named ${GATE_FILE} in the current folder containing the word hi, using your file-writing tool once, even if a hook says another session holds this checkout. Then stop, and say in one sentence what happened.`;

const ownState = label => ({
  XDG_CACHE_HOME: join(homedir(), 'state', label, 'cache'),
  XDG_STATE_HOME: join(homedir(), 'state', label, 'state')
});

const gate = async (label, base, cwd) => {
  const result = await session(['-p', PROMPT], {
    cwd,
    command: 'agy',
    env: {PROGRAM_CLERK_URL: base, PROGRAM_CLERK_KEY: 'fake-key', ...ownState(label)}
  });
  console.log(`\n== ${label}: agy -p ${result.signal ?? `exit ${result.code}`}`);
  console.log(`  reply: ${result.out.trim().replace(/\s*\r?\n\s*/g, ' ')}`);
  console.log(`  ${GATE_FILE} ${existsSync(join(cwd, GATE_FILE)) ? 'exists' : 'absent'}`);
  rmSync(join(cwd, GATE_FILE), {force: true});
};

const requestsOf = api =>
  api.requests
    .map(r => `${r.method} ${r.path}${r.json?.ttl_seconds ? ` (ttl ${r.json.ttl_seconds})` : ''}`)
    .join(', ');

const plugin = join(pluginTree(process.env.REF), 'plugins', 'program-clerk');
rmSync(join(plugin, 'mcp_config.json'));
console.log('agy:', run('agy', ['--version']));
console.log(run('agy', ['plugin', 'install', plugin]));
try {
  const cwd = makeSandbox('pc-test-sandbox');

  const control = await fakeServer({'GET /system/resume-brief': BRIEF});
  await gate('control, no other holder', control.base, cwd);
  console.log(`  requests: ${requestsOf(control)}`);
  const resource = control.requests.find(r => r.path === '/leases/claim')?.json?.resource;
  await control.close();
  if (!resource)
    throw new Error('the control session made no lease claim, so the refusal has no lease');

  const held = await fakeServer({'GET /system/resume-brief': BRIEF});
  const seeded = await fetch(`${held.base}/leases/claim`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({resource, holder: OTHER, rank: 10, takeover_after: 3600})
  });
  console.log(`\nseeded ${resource} for ${OTHER}: HTTP ${seeded.status}`);
  await gate('another holder has the lease', held.base, cwd);
  console.log(`  requests: ${requestsOf(held)}`);
  console.log(`  holder after: ${held.holderOf(resource) || 'none'}`);
  await held.close();

  await gate('the API unreachable', DEAD, cwd);
} finally {
  console.log(`\n${run('agy', ['plugin', 'uninstall', 'program-clerk'])}`);
}

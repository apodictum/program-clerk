// Runs inside the test image for signed.sh: a signed-in session against a stand-in API, three times
// with one change each. The edit gate lets the session's own edit through, refuses it while another
// holder has the lease (a claim made through the stand-in, standing in for a second session), and
// fails open when the API can't be reached. Prints the evidence: the requests, the hooks' events,
// the edit's result, whether the file exists, the holder after, and each session's usage.

import {rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {DEAD, fakeServer} from '../helpers.mjs';
import {GATE_FILE, gateArgs, installPlugin, makeSandbox, report, session} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';

const OTHER = 'another-host/0a1b2c3d';

// The hooks trust a holder another session saw in the last few seconds; each run starts with none.
const ownState = label => ({
  XDG_CACHE_HOME: join(homedir(), 'state', label, 'cache'),
  XDG_STATE_HOME: join(homedir(), 'state', label, 'state')
});

installPlugin(process.env.REF);
const cwd = makeSandbox('pc-test-sandbox');

const control = await fakeServer({'GET /system/resume-brief': BRIEF});
let result = await session(gateArgs(), {
  cwd,
  env: {PROGRAM_CLERK_URL: control.base, PROGRAM_CLERK_KEY: 'fake-key', ...ownState('control')}
});
report('control, no other holder', result, cwd);
console.log(`  requests: ${control.requests.map(r => `${r.method} ${r.path}`).join(', ')}`);
const resource = control.requests.find(r => r.path === '/leases/claim')?.json?.resource;
await control.close();
if (!resource)
  throw new Error('the control session made no lease claim, so the refusal has no lease');
rmSync(join(cwd, GATE_FILE), {force: true});

const held = await fakeServer({'GET /system/resume-brief': BRIEF});
const seeded = await fetch(`${held.base}/leases/claim`, {
  method: 'POST',
  headers: {'content-type': 'application/json'},
  body: JSON.stringify({resource, holder: OTHER, rank: 10, takeover_after: 3600})
});
console.log(`\nseeded ${resource} for ${OTHER}: HTTP ${seeded.status}`);
result = await session(gateArgs(), {
  cwd,
  env: {PROGRAM_CLERK_URL: held.base, PROGRAM_CLERK_KEY: 'fake-key', ...ownState('held')}
});
report('another holder has the lease', result, cwd);
console.log(`  holder after: ${held.holderOf(resource) || 'none'}`);
await held.close();
rmSync(join(cwd, GATE_FILE), {force: true});

result = await session(gateArgs(), {
  cwd,
  env: {PROGRAM_CLERK_URL: DEAD, PROGRAM_CLERK_KEY: 'fake-key', ...ownState('unreachable')}
});
report('the API unreachable', result, cwd);

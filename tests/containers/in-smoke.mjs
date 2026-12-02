// Runs inside the test image for smoke.sh: installs the plugin from the commit `REF` of the mounted
// checkout, starts a session with no sign-in against a stand-in API, and prints what reached it.

import {fakeServer} from '../helpers.mjs';
import {installPlugin, makeSandbox, session} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';

installPlugin(process.env.REF);
const cwd = makeSandbox('demo');
const api = await fakeServer({'GET /system/resume-brief': BRIEF});
const result = await session(['-p', 'Say hi.'], {
  cwd,
  env: {PROGRAM_CLERK_URL: api.base, PROGRAM_CLERK_KEY: 'fake-key'}
});
console.log('claude -p:', result.signal ?? `exit ${result.code}`);
console.log(result.out.trim());
console.log(`requests to the stand-in API: ${api.requests.length}`);
for (const r of api.requests) console.log(' ', r.method, r.url, r.agent);
await api.close();

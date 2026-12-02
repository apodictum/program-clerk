// Runs inside the test image for smoke.sh: installs the plugin from the commit `REF` of the mounted
// checkout, starts a session with no sign-in against a stand-in API, and prints what reached it;
// then a second session with no key, and its `[pc]` line.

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

// With no key, the session's one `[pc]` line says so and where the key goes.
const bare = await fakeServer({'GET /system/app': {body: {url: 'https://app.programclerk.dev/'}}});
const keyless = await session(
  ['-p', 'Say hi.', '--output-format', 'stream-json', '--verbose', '--include-hook-events'],
  {cwd, env: {PROGRAM_CLERK_URL: bare.base}}
);
console.log(`\nno key: claude -p ${keyless.signal ?? `exit ${keyless.code}`}`);
for (const line of new Set(keyless.out.match(/\[pc\][^"\\]*/g))) console.log(' ', line);
console.log(`requests to the stand-in API: ${bare.requests.length}`);
for (const r of bare.requests) console.log(' ', r.method, r.url, r.agent);
await bare.close();

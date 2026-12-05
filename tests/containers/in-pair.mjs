// Runs inside the test image for pair.sh: `/pc pair` in signed-in sessions against a stand-in API.
// The first session has a display and a stand-in browser that records the address it was given; once
// the session has ended, the Keys page's hand-over goes to the listener the hook left running. The
// second, over SSH, shows the address, and the third finishes that pairing with the code typed back.
// Prints the evidence: each session's hook lines and reply, the hand-over's answer, the claims, and
// whether the key file holds the paired key.

import {chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {installPlugin, makeSandbox, report, session} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';

const PAIRED = 'pck_paired-key';
const SSH = {SSH_CONNECTION: '192.0.2.1 50000 192.0.2.2 22'};

installPlugin(process.env.REF);
const cwd = makeSandbox('pc-test-sandbox');
const server = await fakeServer({
  'GET /system/resume-brief': BRIEF,
  'GET /system/app': {body: {url: 'https://app.example.test'}},
  'POST /pairings/claim': {status: 201, body: {id: 'PairedId', key: PAIRED, name: 'container'}},
  'POST /keys/recall': {status: 204}
});
const env = {
  PROGRAM_CLERK_URL: server.base,
  XDG_STATE_HOME: join(homedir(), 'state', 'state'),
  XDG_CACHE_HOME: join(homedir(), 'state', 'cache')
};
const keyFile = join(env.XDG_STATE_HOME, 'program-clerk', 'key');
const holdsPaired = () => existsSync(keyFile) && readFileSync(keyFile, 'utf8').trim() === PAIRED;
const claims = () => server.requests.filter(r => r.path === '/pairings/claim').length;

// The browser: records the address it was given, in place of the system's opener.
const bin = join(homedir(), 'bin');
const opened = join(homedir(), 'opened.txt');
mkdirSync(bin, {recursive: true});
writeFileSync(join(bin, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$1" > "${opened}"\n`);
chmodSync(join(bin, 'xdg-open'), 0o755);

const pairArgs = prompt => [
  '-p',
  prompt,
  '--output-format',
  'stream-json',
  '--verbose',
  '--include-hook-events'
];

let result = await session(pairArgs('/pc pair'), {
  cwd,
  env: {...env, DISPLAY: ':0', PATH: `${bin}:${process.env.PATH}`}
});
report('/pc pair with a display', result);
const address = existsSync(opened) ? readFileSync(opened, 'utf8').trim() : '';
console.log(`  browser opened: ${address ? 'yes' : 'no'}`);
if (address) {
  const url = new URL(address);
  const handOver = `http://127.0.0.1:${url.searchParams.get('port')}/?code=BCDFG-HJKLM&state=${url.searchParams.get('state')}`;
  const answer = await fetch(handOver).then(
    async response => `HTTP ${response.status}: ${(await response.text()).replace(/<[^>]*>/g, '')}`,
    () => 'no listener'
  );
  console.log(`  the hand-over after the session ended: ${answer}`);
  console.log(`  claims: ${claims()}; the key file holds the paired key: ${holdsPaired()}`);
}

rmSync(keyFile, {force: true});
result = await session(pairArgs('/pc pair'), {cwd, env: {...env, ...SSH}});
report('/pc pair over SSH', result);
result = await session(pairArgs('/pc pair BCDFG-HJKLM'), {cwd, env: {...env, ...SSH}});
report('/pc pair with the code typed back', result);
console.log(`  claims: ${claims()}; the key file holds the paired key: ${holdsPaired()}`);
await server.close();

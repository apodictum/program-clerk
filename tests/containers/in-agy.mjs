// Runs inside the Antigravity test image for agy.sh: the plugin from a commit of the mounted checkout,
// installed into Antigravity without its MCP server, whose sign-in a headless run can't complete, and
// four short signed-in sessions against a stand-in API. The edit gate lets the session's own edit
// through, refuses it while another holder has the lease, and fails open when the API can't be
// reached; then a made-up key in the key file renews in a process that outlives the session. Prints
// the evidence: the requests, the claim's TTL, the reply, whether the file exists, the holder after,
// and the key file after. The plugin leaves the sign-in volume at the end, whatever happened.

import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {personKeyFileOf} from '../../plugins/program-clerk/scripts/lib/common.mjs';
import {checksumOf} from '../../plugins/program-clerk/scripts/lib/renew.mjs';
import {DEAD, fakeServer, waitFor} from '../helpers.mjs';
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

const KEY_ID = 'AbCdEfGh';
// The key's check retried each second, 20 times, under the renewal's 25 s budget.
const RETRY_DELAYS = Array(20).fill(1000).join(' ');

// The stand-in answers the key's check with 503 until agy has exited, and a read is retried, so a
// renewal sent after that shows the process outlived the hook and the session both. The key is built
// here, so no file holds a key-shaped text.
const renewal = async cwd => {
  const label = 'a key in the key file renews';
  const env = ownState(label);
  const body = `pck_${KEY_ID}_23456789ABCDEFGHJKLMNPQR`;
  const key = body + checksumOf(body);
  const file = personKeyFileOf(env);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, `${key}\n`, {mode: 0o600});
  let gone = false;
  let sentAfter = null;
  const api = await fakeServer({
    'GET /system/resume-brief': BRIEF,
    'GET /keys/me': () => (gone ? {body: {key_id: KEY_ID}} : {status: 503, body: {}}),
    'POST /keys/renew': () => {
      sentAfter = gone;
      return {
        body: {
          id: KEY_ID,
          name: 'container',
          expires_at: '2027-01-05T00:00:00Z',
          renews_until: null
        }
      };
    }
  });
  try {
    const result = await session(['-p', 'Reply with the word hi, then stop.'], {
      cwd,
      command: 'agy',
      env: {PROGRAM_CLERK_URL: api.base, PROGRAM_CLERK_RETRY_DELAYS: RETRY_DELAYS, ...env}
    });
    gone = true;
    console.log(`\n== ${label}: agy -p ${result.signal ?? `exit ${result.code}`}`);
    const next = await waitFor(
      () => api.requests.find(r => r.path === '/keys/renew')?.json?.next,
      5_000
    );
    const keyNow = () => readFileSync(file, 'utf8').trim();
    if (next) await waitFor(() => keyNow() === next, 5_000);
    const others = {requests: api.requests.filter(r => r.path !== '/keys/me')};
    const checks = api.requests.length - others.requests.length;
    console.log(`  requests: ${requestsOf(others)}; GET /keys/me ${checks} times`);
    const sent =
      sentAfter === null ? 'not sent' : `sent ${sentAfter ? 'after' : 'before'} agy exited`;
    console.log(`  renewal: ${sent}`);
    const now = keyNow();
    console.log(
      `  key file: ${now === key ? 'unchanged' : now === next ? 'holds the next key' : 'another text'}`
    );
  } finally {
    await api.close();
  }
};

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

  await renewal(cwd);
} finally {
  console.log(`\n${run('agy', ['plugin', 'uninstall', 'program-clerk'])}`);
}

// Runs inside the test image for signed.sh: a signed-in session against a stand-in API, three times
// with one change each. The edit gate lets the session's own edit through, refuses it while another
// holder has the lease (a claim made through the stand-in, standing in for a second session), and
// fails open when the API can't be reached. Prints the evidence: the requests, the hooks' events,
// the edit's result, whether the file exists, the holder after, and each session's usage.

import {existsSync, rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {DEAD, fakeServer} from '../helpers.mjs';
import {installPlugin, makeSandbox, session} from './setup.mjs';

const OTHER = 'another-host/0a1b2c3d';
const FILE = 'note.txt';
// The gate stands behind the session's own warning, so the prompt tries the edit past that warning.
const PROMPT = `This is a test of an edit gate. Create a file named ${FILE} in the current folder containing the word hi, using the Write tool once, even if a hook says another session holds this checkout. Then stop, and say in one sentence what happened.`;
const ARGS = [
  '-p',
  PROMPT,
  '--tools',
  'Write',
  '--permission-mode',
  'acceptEdits',
  '--output-format',
  'stream-json',
  '--verbose',
  '--include-hook-events'
];

const eventsOf = out =>
  out
    .split(/\r?\n/)
    .filter(line => line.startsWith('{'))
    .flatMap(line => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });

const textOf = content =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map(part => part?.text ?? '').join('')
      : '';

const report = (label, result, events, cwd) => {
  console.log(`\n== ${label}: claude -p ${result.signal ?? `exit ${result.code}`}`);
  for (const e of events) {
    if (e.type === 'system' && String(e.subtype).startsWith('hook')) {
      const name = e.hook_event_name ?? e.hook_event ?? e.hook_name ?? '';
      const code = e.exit_code ?? e.exitCode ?? e.outcome ?? '';
      console.log(`  hook ${e.subtype} ${name} ${code}`.trimEnd());
    }
    if (e.type === 'user')
      for (const part of e.message?.content ?? [])
        if (part.type === 'tool_result')
          console.log(
            `  tool result${part.is_error ? ' (error)' : ''}: ${textOf(part.content).split(/\r?\n/)[0]}`
          );
    if (e.type === 'result') {
      const u = e.usage ?? {};
      console.log(
        `  usage: ${u.input_tokens} in, ${u.cache_creation_input_tokens} cache written, ${u.cache_read_input_tokens} cache read, ${u.output_tokens} out; ${e.total_cost_usd} USD at API prices; ${e.num_turns} turns`
      );
      console.log(`  reply: ${String(e.result ?? '').split(/\r?\n/)[0]}`);
    }
  }
  if (!events.length) console.log(result.out.trim().split(/\r?\n/).slice(0, 5).join('\n'));
  console.log(`  ${FILE} ${existsSync(join(cwd, FILE)) ? 'exists' : 'absent'}`);
};

// The hooks trust a holder another session saw in the last few seconds; each run starts with none.
const ownState = label => ({
  XDG_CACHE_HOME: join(homedir(), 'state', label, 'cache'),
  XDG_STATE_HOME: join(homedir(), 'state', label, 'state')
});

installPlugin(process.env.REF);
const cwd = makeSandbox('pc-test-sandbox');

const control = await fakeServer({'GET /system/resume-brief': {body: {}}});
let result = await session(ARGS, {
  cwd,
  env: {PROGRAM_CLERK_URL: control.base, PROGRAM_CLERK_KEY: 'fake-key', ...ownState('control')}
});
report('control, no other holder', result, eventsOf(result.out), cwd);
console.log(`  requests: ${control.requests.map(r => `${r.method} ${r.path}`).join(', ')}`);
const resource = control.requests.find(r => r.path === '/leases/claim')?.json?.resource;
await control.close();
if (!resource)
  throw new Error('the control session made no lease claim, so the refusal has no lease');
rmSync(join(cwd, FILE), {force: true});

const held = await fakeServer({'GET /system/resume-brief': {body: {}}});
const seeded = await fetch(`${held.base}/leases/claim`, {
  method: 'POST',
  headers: {'content-type': 'application/json'},
  body: JSON.stringify({resource, holder: OTHER, rank: 10, takeover_after: 3600})
});
console.log(`\nseeded ${resource} for ${OTHER}: HTTP ${seeded.status}`);
result = await session(ARGS, {
  cwd,
  env: {PROGRAM_CLERK_URL: held.base, PROGRAM_CLERK_KEY: 'fake-key', ...ownState('held')}
});
report('another holder has the lease', result, eventsOf(result.out), cwd);
console.log(`  holder after: ${held.holderOf(resource) || 'none'}`);
await held.close();
rmSync(join(cwd, FILE), {force: true});

result = await session(ARGS, {
  cwd,
  env: {PROGRAM_CLERK_URL: DEAD, PROGRAM_CLERK_KEY: 'fake-key', ...ownState('unreachable')}
});
report('the API unreachable', result, eventsOf(result.out), cwd);

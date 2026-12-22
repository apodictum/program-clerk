// Inside grok.sh's container, STAGE=sessions: `sessions-script.mjs` in grok's terminal interface, on a
// stand-in model that its config names, so with no sign-in and at no cost.

import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fakeServer} from '../helpers.mjs';
import {sessionsScript} from './sessions-script.mjs';
import {installPlugin, makeSandbox, run, saveKey} from './setup.mjs';
import {standInClaude} from './stand-in-claude.mjs';
import {BRIEF} from './stand-in.mjs';

const GROK = join(homedir(), '.local', 'bin', 'grok');
const INSTALL =
  'curl -fsSL --connect-timeout 20 --speed-limit 1024 --speed-time 30 --retry 3 https://x.ai/cli/unified/install.sh | bash';

installPlugin(process.env.REF);
saveKey('fake-key');
execFileSync('bash', ['-c', INSTALL], {stdio: ['ignore', 'ignore', 'inherit'], timeout: 900_000});
console.log('grok:', run(GROK, ['--version']));

const model = await standInClaude();
mkdirSync(join(homedir(), '.grok'), {recursive: true});
writeFileSync(
  join(homedir(), '.grok', 'config.toml'),
  `[models]
default = "stub"

[model.stub]
model = "stub-model"
base_url = "${model.env.ANTHROPIC_BASE_URL}/v1"
api_key = "made-up"
api_backend = "messages"
context_window = 200000
`
);
const api = await fakeServer({
  'GET /system/resume-brief': BRIEF,
  'POST /notes/query': {body: {items: [], total: 0}}
});
const cwd = makeSandbox('pc-test-sandbox');
const env = {PROGRAM_CLERK_URL: api.base, TERM: 'xterm-256color', LANG: 'C.UTF-8'};
const shell = (command, more) => ({
  name: 'Shell',
  input: {command, description: 'run it', block_until_ms: 30_000, ...more}
});
// When an agent in the background ends, grok wakes its session with a message that holds the agent's prompt,
// which the stand-in would take for the same work again.
const stepOf = model.steps.get.bind(model.steps);
model.steps.get = step =>
  step === 'agentwork' && model.outputs.has(step) ? shell('true') : stepOf(step);
let failed = 0;

const check = (ok, what, seen = '') => {
  if (!ok) ++failed;
  console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
};

await sessionsScript({
  cwd,
  model,
  api,
  check,
  writes: (path, contents) => ({name: 'Write', input: {path, contents}}),
  sleeps: seconds => shell(`sleep ${seconds}`),
  leaves: seconds => shell(`sleep ${seconds}`, {block_until_ms: 0}),
  helper: prompt => ({
    name: 'Task',
    input: {
      ...{description: 'helper', prompt, subagent_type: 'generalPurpose'},
      run_in_background: true
    }
  }),
  open: async tui => {
    tui.start([GROK, '--no-auto-update', '--trust', '--always-approve'], {cwd, env});
    await sleep(12_000);
    const [refused = ''] = /^.*hooks loaded with.*$/im.exec(tui.screen()) ?? [];
    check(!refused, 'grok takes each hook as it is written', refused);
  },
  stopTurn: async tui => tui.press('C-c'),
  finish: async () => {
    model.close();
    await api.close();
    console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
    process.exit(failed ? 1 : 0);
  }
});

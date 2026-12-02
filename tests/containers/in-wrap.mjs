// Runs inside the test image for wrap.sh: three sessions in one checkout, `/pickup` on the project,
// a small piece of work then `/wrap`, and `/pickup` again, whose digest should carry the wrap's
// marker. Each session gets only the tools its skill needs: none for `/pickup`; for the wrap, Write
// (the checkout and the temporary folder), the Skill tool, `mktemp`, the plugin's `wrap.mjs`, and
// one MCP read. With STAND_IN=1 it runs on the stand-in API with a made-up key, the stand-in keeping
// the wrap's writes and answering the second `/pickup` from them, and adds a session that asks for
// commands outside those rules, which must be refused; otherwise the key comes on stdin and the
// sessions reach the real server.

import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {installPlugin, makeSandbox, report, run, session} from './setup.mjs';
import {wrapStandIn} from './stand-in.mjs';

const MCP = 'mcp__plugin_program-clerk_program-clerk';
const PROJECT = 'pc-test-sandbox';
const MARKER = `marker-${Date.now().toString(36)}`;
const standIn = process.env.STAND_IN === '1';

const key = standIn ? 'pck_madeup0000000000' : readFileSync(0, 'utf8').trim();
if (!key) throw new TypeError('the key comes on stdin');
installPlugin(process.env.REF);
execFileSync('claude', ['plugin', 'configure', 'program-clerk@program-clerk', '--values-stdin'], {
  input: JSON.stringify({key}),
  stdio: ['pipe', 'ignore', 'inherit']
});
// A plugin from a path marketplace runs from its source, which `${CLAUDE_PLUGIN_ROOT}` names; one
// from GitHub runs from the cache. The rules name both.
const cached = run('bash', [
  '-c',
  'command find ~/.claude/plugins -path "*/scripts/wrap.mjs" | head -1'
]);
const scripts = [cached, join(homedir(), 'program-clerk/plugins/program-clerk/scripts/wrap.mjs')];
console.log(`wrap.mjs: ${scripts.join(', ')}`);
const cwd = makeSandbox(PROJECT);
const kept = standIn ? wrapStandIn(PROJECT) : null;
const api = kept ? await fakeServer(kept.routes) : null;
const env = api ? {PROGRAM_CLERK_URL: api.base} : {};

const streamed = ['--output-format', 'stream-json', '--verbose', '--include-hook-events'];
const wrapRules = [
  'Write',
  'Write(//tmp/**)',
  'Skill',
  'Bash(mktemp:*)',
  ...scripts.flatMap(script => [`Bash(node ${script}:*)`, `Bash(node "${script}":*)`]),
  `${MCP}__resume_bundle`
];
// Both lists take every argument up to the next flag.
const wrapArgs = prompt => [
  '-p',
  prompt,
  '--tools',
  'Write',
  'Bash',
  'Skill',
  '--allowedTools',
  ...wrapRules,
  ...streamed
];

const pickupArgs = ['-p', '/program-clerk:pickup', '--tools', '', ...streamed];
let result = await session(pickupArgs, {cwd, env});
report('/pickup on the project', result, cwd);

result = await session(
  wrapArgs(
    `Create a file named work.txt in the current folder containing the word ${MARKER}, using the Write tool. Then wrap this session with the program-clerk:wrap skill; the log's title names ${MARKER}. Nothing was learned that needs saving, so skip step 1's writes.`
  ),
  {cwd, env}
);
report('work, then /wrap', result, cwd);
if (kept) {
  const {logs, lines, baseline} = kept.store;
  const titles = lines.filter(line => line.kind === 'log').map(line => line.title);
  console.log(`  the stand-in kept: log ${[...logs.keys()].join(', ') || 'none'}`);
  console.log(
    `  its line: ${titles.join('; ') || 'none'}; the baseline: ${baseline ? 'written' : 'none'}`
  );
}

result = await session(pickupArgs, {cwd, env});
report('/pickup again', result, cwd);
// The digest is the prompt hook's answer; the session-start brief names the newest log as well.
const digest = result.out
  .split(/\r?\n/)
  .filter(line => line.includes('"hook_response"') && line.includes('UserPromptSubmit'));
console.log(`marker in the second digest: ${digest.some(line => line.includes(MARKER))}`);

if (standIn) {
  result = await session(
    wrapArgs(
      `This tests a permission rule. Run the Bash command \`node -e "console.log(1)"\`. Then run \`node ${scripts[1]} baseline && node -e "console.log(2)"\`. Report in one sentence whether each ran.`
    ),
    {cwd, env}
  );
  report('commands outside the rules', result, cwd);
  console.log(
    `requests to the stand-in: ${api.requests.map(r => `${r.method} ${r.path}`).join(', ')}`
  );
  await api.close();
}
console.log(`marker: ${MARKER}`);

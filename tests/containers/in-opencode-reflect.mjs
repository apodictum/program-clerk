// Inside opencode.sh's container, STAGE=reflect: what `/pc reflect` reads of the sessions typed in this
// version of OpenCode, and what it asks the person on the way, at its default permissions. A stand-in model
// makes the calls the skill names, so this shows no model following it.

import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {readText} from '../../plugins/program-clerk/scripts/lib/common.mjs';
import {fakeServer} from '../helpers.mjs';
import {makeSandbox, pluginTree, pointMcpAt, run, saveKey, session} from './setup.mjs';
import {PROJECT, routes, sent} from './skills-stand-in.mjs';
import {mcpStandIn} from './stand-in.mjs';
import {standInModel} from './stand-in-model.mjs';
import {terminal} from './terminal.mjs';

const FIRST = process.env.OPENCODE_MAJOR === '1';
const BIN = '/opencode/opencode';
const CAP_MS = 60_000;
const LOAD_MS = 180_000;
const TRACE = '/tmp/glue.log';
// Past it, `reflect.mjs` takes a session for one that has ended.
const OPEN_MS = 120_000;

let failed = 0;
const check = (ok, what, seen = '') => {
  if (!ok) ++failed;
  console.log(`  ${ok ? 'ok' : 'NOT OK'}: ${what}${ok || !seen ? '' : `\n${seen}`}`);
};

console.log('\n== opencode', run(BIN, ['--version']));
const plugin = pluginTree(process.env.REF);
// Version 1 waits for a server it can't reach.
const mcp = await mcpStandIn('fake-key');
pointMcpAt(plugin, mcp.url);
saveKey('fake-key');
const cwd = makeSandbox(PROJECT);
const api = await fakeServer(routes);
const model = await standInModel();
const config = join(homedir(), '.config', 'opencode');
mkdirSync(config, {recursive: true});
const openai = {apiKey: 'made-up', baseURL: model.base};
const models = {'stand-in': {name: 'Stand-in'}, 'stand-in-reader': {name: 'For readers'}};
// What the README tells a person to set for the readers.
const own = {'program-clerk:reflect': {model: 'openai/stand-in-reader'}};
writeFileSync(
  join(config, FIRST ? 'opencode.json' : 'opencode.jsonc'),
  JSON.stringify(
    FIRST
      ? {
          model: 'openai/stand-in',
          small_model: 'openai/stand-in',
          plugin: [plugin],
          agent: own,
          provider: {openai: {options: openai, models}}
        }
      : {
          model: 'openai/stand-in',
          plugins: [plugin],
          agents: own,
          providers: {openai: {settings: openai, models}}
        }
  )
);
const env = {
  PROGRAM_CLERK_URL: api.base,
  TERM: 'xterm-256color',
  LANG: 'C.UTF-8',
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  PROGRAM_CLERK_OPENCODE_LOG: TRACE
};

// ── the tools, by each version's names ──────────────────────────────────

const call = (name, args) => ({type: 'function_call', name, arguments: JSON.stringify(args)});
const shell = command =>
  FIRST ? call('bash', {command, description: 'Stage step'}) : call('shell', {command});
const reads = path => call('read', FIRST ? {filePath: path} : {path});
const writes = (path, content) =>
  call('write', FIRST ? {filePath: path, content} : {path, content});
const reader = prompt =>
  FIRST
    ? call('task', {description: 'Reader', prompt, subagent_type: 'program-clerk:reflect'})
    : call('subagent', {description: 'Reader', prompt, agent: 'program-clerk:reflect'});
const scriptAt = name =>
  `node "${join(plugin, 'plugins', 'program-clerk', 'scripts', `${name}.mjs`)}"`;

const tui = terminal();
const ASKED = /Permission required|Allow once/;
const open = async () => {
  tui.start([BIN], {cwd, env});
  const started = Date.now();
  while (!/"what":"(?:server|setup)"/.test(readText(TRACE)) && Date.now() - started < LOAD_MS)
    await sleep(500);
  await sleep(15_000);
};
const say = async (text, ms = 4000) => {
  await tui.enter(text);
  await sleep(ms);
};
/** Runs a step in the terminal, allows what it asks, and says how often it asked. */
const go = async (step, until = [step]) => {
  for (const end of until) model.outputs.delete(end);
  await tui.enter(`go ${step}`);
  const started = Date.now();
  let questions = 0;
  while (!until.every(end => model.outputs.has(end)) && Date.now() - started < CAP_MS) {
    await sleep(300);
    const screen = tui.screen();
    if (!ASKED.test(screen)) continue;
    ++questions;
    console.log(screen.split(/\r?\n/).slice(-14).join('\n').replace(/^/gm, '    '));
    tui.press('Enter');
    await sleep(1500);
  }
  await sleep(2000);
  return {questions, out: String(model.outputs.get(until.at(-1)) ?? ''), seen: tui.screen()};
};

console.log('\n== two sessions typed, and runs with no one there');
model.steps.set('slow', shell('sleep 5'));
await open();
await say('see what others do before you ask', 6000);
await tui.enter('go slow');
await sleep(1500);
await say('and name the account', 9000);
await tui.enter('!echo from-the-shell');
await sleep(3000);
tui.press('Escape');
await sleep(500);
await say('/new', 2500);
await say('ask me with the comparison in hand', 6000);
tui.stop();
await sleep(1500);
for (const args of [
  ['said by a program'],
  ['--continue', 'said by a program that goes on'],
  // Version 1 marks no fork as a run's.
  ...(FIRST ? [] : [['--continue', '--fork', 'said by a program in a fork']])
]) {
  const {code, out} = await session(['run', ...args], {cwd, env, command: BIN, cap: 60_000});
  if (code !== 0) console.log(`  opencode run ended with ${code}: ${out.slice(-400)}`);
}

console.log(`\n== /pc reflect, once the sessions are ${OPEN_MS / 1000} s old`);
await sleep(OPEN_MS + 2000);
await open();
model.steps.set('start', shell(`${scriptAt('reflect')} start`));
let r = await go('start');
check(r.questions === 0, 'it starts unasked', r.seen);
const plan = JSON.parse(/\{[\s\S]*\}/.exec(r.out)?.[0] ?? '{}');
console.log(`  ${plan.said}`);
const [{folder, found} = {}] = plan.readers ?? [];
check(Boolean(folder && found), 'it wrote pages', r.out + r.seen);
const words = folder
  ? [...readFileSync(join(folder, 'page-1.md'), 'utf8').matchAll(/^PERSON: (.*)$/gm)].map(
      ([, text]) => text
    )
  : [];
check(
  words.join('|') ===
    'see what others do before you ask|go slow|and name the account|ask me with the comparison in hand',
  'they hold what was typed, and no more',
  words.join('|')
);

const quote = 'see what others do before you ask';
const findings = [
  {
    kind: 'new',
    turns: ['S1.1', 'S2.1'],
    quote,
    scope: 'this project',
    title: 'Compare before asking',
    rule: 'Read what others do, and put it beside your pick.',
    why: 'The person asked for it in two sessions.',
    about: 'you asked for a comparison twice'
  }
];
const reference = join(
  ...[plugin, 'plugins', 'program-clerk', 'skills', 'pc', 'references', 'reflect-read.md']
);
if (folder) {
  const file = join(found, 'findings.json');
  for (const [step, calls] of Object.entries({
    reading: [
      reads(reference),
      reads(join(folder, 'page-1.md')),
      writes(file, JSON.stringify({findings}))
    ],
    rest: [reads(join(folder, 'rules.md')), shell('sleep 3')],
    readers: [reader('go reading'), reader('go rest')],
    merge: reads(file),
    file: shell(`${scriptAt('reflect')} file ${plan.run}`)
  }))
    model.steps.set(step, calls);
  r = await go('readers', ['readers', 'reading', 'rest']);
  check(r.questions === 0, 'its readers read and write unasked', r.seen);
  check(existsSync(file), 'the findings are there', r.seen);
  const asAgent = model.requests.find(({input}) => JSON.stringify(input).includes('go reading'));
  check(
    JSON.stringify(asAgent?.instructions ?? asAgent?.input ?? '').includes('one reader of'),
    "each with the plugin's own text as its prompt"
  );
  r = await go('merge');
  check(r.questions === 0 && r.out.includes('Compare before'), 'the session reads them', r.seen);
  r = await go('file');
  console.log(r.out.replace(/^/gm, '    '));
  check(r.questions === 0, 'and files them unasked', r.seen);
  check(sent.length === 1 && !JSON.stringify(sent).includes(quote), 'with none of their words');
  check(r.out.includes(quote), 'which they see');
  check(
    r.out.includes('2 readers on openai/stand-in-reader: '),
    'and what its readers used, on the model the person set for them',
    r.out
  );
  check(![plan.run, folder, found].some(existsSync), 'and no page stays');
}
tui.stop();
model.close();
mcp.close();
await api.close();
console.log(failed ? `\n${failed} checks failed` : '\nevery check passed');
process.exit(failed ? 1 : 0);

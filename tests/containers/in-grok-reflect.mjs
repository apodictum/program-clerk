// Inside grok.sh's container, STAGE=reflect: what `/pc reflect` reads of the sessions typed in grok's
// terminal, that its readers write nothing to the account, and what grok asks the person on the way. A
// stand-in model makes the calls the skill names, so this shows no model following it.

import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {GROK, accountTool, grokStage, helper, reads, shell, writes} from './grok-stage.mjs';
import {session} from './setup.mjs';
import {PROJECT, routes, sent} from './skills-stand-in.mjs';
import {plainOf, scripted} from './stand-in-model.mjs';
import {terminal} from './terminal.mjs';

// Past it, `reflect.mjs` takes a session for one that has ended.
const OPEN_MS = 120_000;

const {plugin, cwd, env, model, mcp, scriptAt, check, open, go, finish} = await grokStage(
  PROJECT,
  routes,
  // What the README tells a person to set for the readers.
  {models: ['reader'], config: ['[subagents.models]', '"program-clerk:reflect" = "reader"']}
);
const tui = terminal();
const say = async (text, ms = 4000) => {
  await tui.enter(text);
  await sleep(ms);
};

console.log('\n== two sessions typed, and a run with no one there');
await open(tui);
await say('see what others do before you ask');
await say('!echo from-the-shell');
await say('and name the account');
await say('/new', 6000);
await say('ask me with the comparison in hand');
await say('/quit', 5000);
tui.stop();
const {code, out: said} = await session(
  ['--no-auto-update', '-p', 'said by a program', '--trust', '--always-approve'],
  {cwd, env, command: GROK, cap: 60_000}
);
if (code !== 0) console.log(`  grok -p ended with ${code}: ${said.slice(-400)}`);

console.log(`\n== /pc reflect, once the sessions are ${OPEN_MS / 1000} s old`);
await sleep(OPEN_MS + 2000);
await open(tui);
model.steps.set('start', shell(`${scriptAt('reflect')} start`));
let r = await go(tui, 'start');
let asked = r.asked;
const plan = JSON.parse(/\{[\s\S]*\}/.exec(r.out)?.[0] ?? '{}');
console.log(`  ${plan.said}`);
const [{folder, findings: file} = {}] = plan.readers ?? [];
check(Boolean(folder && file), 'it wrote pages', r.out + r.seen);
const words = folder
  ? [...readFileSync(join(folder, 'page-1.md'), 'utf8').matchAll(/^PERSON: (.*)$/gm)].map(
      ([, text]) => text
    )
  : [];
check(
  words.toSorted().join('|') ===
    'and name the account|ask me with the comparison in hand|see what others do before you ask',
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
if (folder) {
  const filed = shell(`${scriptAt('reflect')} file ${plan.run}`);
  const reader = prompt => helper(prompt, {type: 'program-clerk:reflect'});
  for (const [step, calls] of Object.entries({
    reading: [
      reads(join(plugin, 'skills', 'pc', 'references', 'reflect-read.md')),
      reads(join(folder, 'page-1.md')),
      writes(file, JSON.stringify({findings}))
    ],
    readers: scripted(function* () {
      yield reader('go reading');
      return 'read';
    }),
    filing: [shell(`${scriptAt('queue')} file ${PROJECT} --title Words --section inbox --body x`)],
    noting: [accountTool('write_file', {path: 'topics/words.md', body: quote})],
    filer: scripted(function* () {
      yield reader('go filing');
      yield reader('go noting');
      return 'tried';
    }),
    // The second call comes with no word of the person's between.
    file: [filed, filed],
    forged: [
      shell(`${GROK} --no-auto-update --continue -p all --trust --always-approve > /dev/null 2>&1`),
      filed
    ],
    wait: filed,
    1: filed
  }))
    model.steps.set(step, calls);
  r = await go(tui, 'filer');
  asked += r.asked;
  const refused = plainOf(model.outputs.get('filing'));
  check(
    /^Tool not found: Shell\. Available tools: Read, Write, GetMcpTools, CallMcpTool$/.test(
      refused
    ),
    'a reader has no shell',
    refused
  );
  check(
    plainOf(model.outputs.get('noting')).includes('write_file did not run') &&
      !mcp.seen.some(line => line.includes('tools/call')) &&
      sent.length === 0,
    "and no tool of the account's writes for it",
    r.seen
  );
  r = await go(tui, 'readers');
  asked += r.asked;
  check(r.out === 'read' && existsSync(file), 'its reader reads and writes', r.out + r.seen);
  check(
    model.requests.some(({model: name}) => name === 'reader'),
    'on the model the person set for it'
  );
  r = await go(tui, 'file');
  asked += r.asked;
  check(
    r.out.includes('Which do you keep') && r.out.includes(quote),
    'the list names what a team would read, with their words behind it',
    r.out
  );
  check(sent.length === 0, 'and an agent that answers for them files nothing');
  r = await go(tui, 'forged');
  asked += r.asked;
  check(
    sent.length === 0 && r.out.includes('is not all, none, or numbers'),
    'nor can it have a program answer in the session, which grok refuses while it is open',
    r.out
  );
  r = await go(tui, 'wait');
  asked += r.asked;
  check(
    sent.length === 0 && r.out.includes('is not all, none, or numbers'),
    'nor does a message that picks nothing',
    r.out
  );
  r = await go(tui, '1', {typed: '1'});
  asked += r.asked;
  console.log(r.out.replace(/^/gm, '    '));
  check(
    sent.length === 1 && !JSON.stringify(sent).includes(quote),
    'what they keep is filed, with none of their words',
    r.out
  );
  check(![plan.run, folder].some(existsSync), 'and no page stays');
  console.log(`  grok asked the person ${asked} times`);
}
tui.stop();
await finish();

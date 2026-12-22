import test from 'tape-six';
import {styledOf} from '../plugins/program-clerk/scripts/lib/style.mjs';

const cyan = text => `\x1b[36m${text}\x1b[39m`;
const yellow = text => `\x1b[33m${text}\x1b[39m`;
const green = text => `\x1b[32m${text}\x1b[39m`;
const red = text => `\x1b[31m${text}\x1b[39m`;
const bold = text => `\x1b[1m${text}\x1b[22m`;

test('every Markdown bullet draws as one', t => {
  t.equal(styledOf('- a\n* b\n+ c'), ' • a\n • b\n • c');
});

test('an emphasis at a line start is no bullet', t => {
  t.equal(styledOf('*a* b'), '\x1b[3ma\x1b[23m b');
  t.equal(styledOf('**a** b'), '\x1b[1ma\x1b[22m b');
});

test('what a person can open or type is cyan', t => {
  for (const it of [
    'projects/shop/data/sessions/logs/2026-12-20-memory.markdown',
    '_admin/settings.md',
    '~/.cache/program-clerk/pickup/',
    '/home/dana/.cache/program-clerk/pickup/s1.md',
    'https://app.programclerk.dev/ui/proposals#01a2',
    '/pc import',
    '/pickup',
    '/program-clerk:wrap',
    '#294',
    'GHSA-q869-jw9f-fxrg',
    'CVE-2026-71430'
  ])
    t.equal(styledOf(`see ${it}, then`), `see ${cyan(it)}, then`, it);
  t.equal(styledOf('run `npm test`.'), `run ${cyan('npm test')}.`);
  t.equal(styledOf('  commit: 297dc1e Bump it.'), `  commit: ${cyan('297dc1e')} Bump it.`);
});

test('a slash inside a word opens nothing', t => {
  for (const text of ['GitHub example/pc.', 'on and/or off', 'example/wrap (JS/TS)', '1/2 done'])
    t.equal(styledOf(text), text);
});

test('a label the digest writes is bold, and what follows it is not', t => {
  const plan = 'projects/shop/plans/a.md';
  t.equal(styledOf(`Plan: ${plan}`), `${bold('Plan:')} ${cyan(plan)}`);
  t.equal(styledOf('Watching: 28 items'), `${bold('Watching:')} 28 items`);
  for (const line of [
    'Next, from the last log:',
    'From "shop: a log", written while that session ran:',
    'Backlog, 12 items, the first by priority and order:',
    'New in the Backlog since the last session:'
  ])
    t.equal(styledOf(line), bold(line));
  const prose = 'Nothing can be built now: each item waits.';
  t.equal(styledOf(prose), prose);
});

test("a section's heading is colored, and the last session's title is bold", t => {
  const [heading, , title, summary] = styledOf(
    '## How we finished\n\nshop: a thing\nBuilt it.'
  ).split(/\r?\n/);
  t.matchString(heading, /^\x1b\[1;38;5;75mHow we finished\x1b\[0m$/);
  t.equal(title, bold('shop: a thing'));
  t.equal(summary, 'Built it.');
});

test('yellow marks what waits for the person, alone', t => {
  t.equal(styledOf('- In the Inbox: a thing'), ` • ${yellow('In the Inbox:')} a thing`);
  t.equal(styledOf('- Mirrors a ticket: a thing'), ` • ${bold('Mirrors a ticket:')} a thing`);
  const [heading, item] = styledOf('## Waiting for you\n- 1 rule at https://a.dev/ui now').split(
    /\r?\n/
  );
  t.equal(heading, '\x1b[1;33mWaiting for you\x1b[0m');
  t.equal(item, ` • \x1b[33m1 rule at \x1b[36mhttps://a.dev/ui\x1b[33m now\x1b[39m`);
});

test("CI's result has its color", t => {
  const of = result => styledOf(`GitHub example/shop: CI ${result}.`);
  t.equal(of('success'), `GitHub example/shop: CI ${green('success')}.`);
  t.equal(of('failure'), `GitHub example/shop: CI ${red('failure')}.`);
  t.equal(of('queued'), `GitHub example/shop: CI ${yellow('queued')}.`);
});

test('the styles change no character of the text but its marks', t => {
  const text = [
    '# shop',
    '## Open',
    'Drift:',
    '  commit: 297dc1e Bump (#298)',
    '- A handoff waiting: a run-check, see ~/.cache/a/b and /pc check',
    '## Terms to accept',
    'New terms: https://a.dev/terms.'
  ].join('\n');
  const bare = styledOf(text).replace(/\x1b\[[\d;]*m/g, '');
  t.equal(bare, text.replace(/^#+ /gm, '').replace(/^- /gm, ' • '));
});

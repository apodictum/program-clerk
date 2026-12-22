import test from 'tape-six';
import {fitted} from '../plugins/program-clerk/scripts/lib/fit.mjs';

const MAX = 2_000;
const fit = text => fitted(text, {fits: t => t.length <= MAX});
const bulletsOf = (n, what) => Array.from({length: n}, (_, i) => `- ${what} ${i + 1}`);

test('a text that fits is left as it is', t => {
  const text = ['# p', '', ...bulletsOf(20, 'item')].join('\n');
  t.deepEqual(fit(text), {text, cut: 0});
});

test('the longest list loses its last lines, and says how many; the others keep theirs', t => {
  const open = bulletsOf(5, 'open item');
  const threads = bulletsOf(300, 'thread');
  const {text, cut} = fit(
    ['# p', '', '## Open', ...open, '', '## Outside', ...threads, '', '## Waiting', '- terms'].join(
      '\n'
    )
  );
  const lines = text.split(/\r?\n/);
  t.ok(text.length <= MAX);
  t.ok(open.every(line => lines.includes(line)));
  t.ok(lines.includes('- terms') && lines.includes('## Waiting'));
  const kept = threads.filter(line => lines.includes(line));
  t.deepEqual(kept, threads.slice(0, kept.length), 'the first ones stay');
  t.equal(cut, threads.length - kept.length);
  t.equal(lines[lines.indexOf(kept.at(-1)) + 1], `- and ${cut} more, cut here`);
});

test('a list of indented lines is cut as one of bullets is', t => {
  const commits = Array.from({length: 200}, (_, i) => `  commit: ${i} Did a thing.`);
  const {text, cut} = fit(['Drift:', ...commits].join('\n'));
  t.ok(text.length <= MAX && cut > 0);
  t.ok(text.startsWith(`Drift:\n${commits[0]}\n`));
});

test('a line too long by itself is cut in its middle of a word, never dropped', t => {
  const {text, cut} = fit(['# p', `- movement: ${'x'.repeat(5_000)}`, '', 'Next.'].join('\n'));
  t.ok(text.length <= MAX);
  t.matchString(text, /^# p\n- movement: x+… \(cut here\)\n\nNext\.$/);
  t.equal(cut, 1);
});

test('a text of short paragraphs alone still ends under the cap', t => {
  const {text} = fit(Array.from({length: 400}, (_, i) => `Line ${i}`).join('\n'));
  t.ok(text.length <= MAX);
});

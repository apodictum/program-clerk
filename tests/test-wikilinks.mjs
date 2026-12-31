import test from 'tape-six';
import {linkTargets} from '../plugins/program-clerk/scripts/lib/hygiene.mjs';
import {linksIn} from '../plugins/program-clerk/scripts/lib/wikilinks.mjs';

const LINUX = {skip: process.platform !== 'linux'};

test("a note's links are the ones the server reads: by target, outside code", t => {
  t.deepEqual(linksIn('See [[a]], [[ topics/b |shown]], and [[c#Part]].'), [
    'a',
    'topics/b',
    'c#Part'
  ]);
  t.deepEqual(linksIn('[[#Part]], [[ ]], [[]], and [[a\nb]]'), [], 'none of these names a note');
  t.deepEqual(linksIn('`[[a]]`, ``[[b]]``, and an open ` before [[c]]'), ['c']);
  t.deepEqual(linksIn('[[a|over\ntwo lines]] [[b|open] [[c]]'), ['a', 'c']);
});

test('a link that nothing ends takes no other with it', t => {
  t.deepEqual(linksIn('if [[ -f x; then\nsee [[a]]'), ['a']);
  t.deepEqual(linkTargets('if [[ -f x; then see [[a]]'), ['a'], 'nor in the lint');
});

test('a fence ends as Markdown says, whatever ends its lines', t => {
  const inside = (open, close = open) => `${open}js\n[[in]]\n${close}\n[[out]]\n`;
  for (const text of [
    inside('```'),
    inside('```').replaceAll('\n', '\r\n'),
    inside('    ```'),
    inside('~~~'),
    inside('```', '`````'),
    '````md\n```\n[[in]]\n```\n[[in]]\n````\n[[out]]\n'
  ])
    for (const read of [linksIn, linkTargets])
      t.deepEqual(read(text), ['out'], JSON.stringify(text));
  t.deepEqual(linksIn('```js\n[[a]]\n~~~\n[[b]]\n'), ['a', 'b'], 'an open one hides nothing');
  t.deepEqual(linksIn('``` a`b\n[[a]]\n```\n[[b]]'), ['a', 'b'], 'and this opens none');
});

test('the time to read a long note grows with its length alone', LINUX, t => {
  for (const mark of ['[[a ', '[[a|b ', '\n````\na', '`', '\n```a\r'])
    for (const read of [linksIn, linkTargets]) {
      const text = mark.repeat(262_144 / mark.length);
      const from = performance.now();
      read(text);
      t.ok(performance.now() - from < 2000, JSON.stringify(mark));
    }
});

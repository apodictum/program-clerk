import test from 'tape-six';
import {
  editDistance,
  tokenDistance,
  neighborPrefixes,
  nearestTags,
  NEIGHBOR_KEEP
} from '../plugins/program-clerk/scripts/lib/tag-distance.mjs';

// A `con` window as `/tags` returns it: by usage, the rare singular or plural twin last.
const CON_WINDOW = [
  {tag: 'conventions', recordCount: 90},
  {tag: 'context', recordCount: 60},
  {tag: 'container', recordCount: 50},
  {tag: 'control', recordCount: 40},
  {tag: 'contract-testing', recordCount: 30},
  {tag: 'config-file', recordCount: 20},
  {tag: 'consistency', recordCount: 15},
  {tag: 'concurrency', recordCount: 12},
  {tag: 'configuration', recordCount: 5},
  {tag: 'contracts', recordCount: 2},
  {tag: 'css', recordCount: 300},
  {tag: 'cli', recordCount: 250},
  {tag: 'api', recordCount: 400}
];

test('edit distance', t => {
  t.equal(editDistance('contract', 'contracts'), 1);
  t.equal(editDistance('config', 'configuration'), 7);
  t.equal(editDistance('same', 'same'), 0);
  t.equal(editDistance('', 'abc'), 3);
  t.equal(editDistance('contract', 'contracts', 1), 1);
  t.equal(editDistance('contract', 'contact', 1), 1);
  t.equal(editDistance('same', 'same', 0), 0);
  t.equal(editDistance('config', 'configuration', 2), Infinity, 'too long to be near');
  t.equal(editDistance('build-vs-buy', 'build-vs-own', 2), Infinity, 'as long, and not near');
});

test('contract: the rarely used plural ranks first, not tenth', t => {
  const ranked = nearestTags('contract', CON_WINDOW);
  t.equal(ranked[0].tag, 'contracts');
  t.equal(ranked[0].edits, 1);
  t.ok(ranked.length <= NEIGHBOR_KEEP);
});

test('config: the suffix family beats unrelated short tags', t => {
  const ranked = nearestTags('config', CON_WINDOW).map(r => r.tag);
  t.ok(ranked.indexOf('configuration') < 3, `configuration at ${ranked.indexOf('configuration')}`);
  for (const short of ['css', 'cli', 'api']) {
    const at = ranked.indexOf(short);
    t.ok(at === -1 || at > ranked.indexOf('configuration'), `${short} ranked ${at}`);
  }
});

test('ties break on usage, then on the tag name', t => {
  const ranked = nearestTags('abc', [
    {tag: 'abd', recordCount: 1},
    {tag: 'abe', recordCount: 9},
    {tag: 'abf', recordCount: 9}
  ]);
  t.deepEqual(
    ranked.map(r => r.tag),
    ['abe', 'abf', 'abd']
  );
});

// The `ado` and `bui` windows for `adopt-vs-build`. `build-vs-buy` carries `build-vs-adopt` as an
// alias, but `/tags` lists canonicals only, and a single 3-character window never fetched it.
const ADOPT_WINDOWS = [
  {tag: 'adoption', recordCount: 1},
  {tag: 'build', recordCount: 7},
  {tag: 'build-vs-buy', recordCount: 6},
  {tag: 'build-pipelines', recordCount: 4},
  {tag: 'build-archive', recordCount: 1},
  {tag: 'build-artifacts', recordCount: 1},
  {tag: 'build-hygiene', recordCount: 1},
  {tag: 'build-verification', recordCount: 1},
  {tag: 'builder', recordCount: 1},
  {tag: 'builtin', recordCount: 1}
];

test('token distance is Jaccard on the token multisets', t => {
  t.equal(tokenDistance('adopt-vs-build', 'build-vs-adopt'), 0);
  t.equal(tokenDistance('adopt-vs-build', 'build-vs-buy'), 0.5);
  t.equal(tokenDistance('adopt-vs-build', 'adoption'), 1);
  t.equal(tokenDistance('a-a-b', 'a-b-b'), 0.5);
  t.equal(tokenDistance('same', 'same'), 0);
});

test('neighbour prefixes: one window per word, deduplicated', t => {
  t.deepEqual(neighborPrefixes('adopt-vs-build'), ['ado', 'bui']);
  t.deepEqual(neighborPrefixes('build-vs-buy'), ['bui', 'buy']);
  t.deepEqual(neighborPrefixes('js-build'), ['js-', 'bui']);
  t.deepEqual(neighborPrefixes('ml'), ['ml']);
  t.deepEqual(neighborPrefixes('contract'), ['con']);
});

test('adopt-vs-build: the canonical sharing two words ranks first with no shared prefix', t => {
  const ranked = nearestTags('adopt-vs-build', ADOPT_WINDOWS);
  t.equal(ranked[0].tag, 'build-vs-buy');
  t.equal(ranked[0].tokenDistance, 0.5);
  t.ok(ranked[0].distance > 0.5, `edit distance alone: ${ranked[0].distance}`);
  t.equal(ranked.find(r => r.tag === 'adoption').tokenDistance, 1);
});

test('a word-order variant scores 0 and outranks the shared-word canonical', t => {
  const ranked = nearestTags('adopt-vs-build', [
    ...ADOPT_WINDOWS,
    {tag: 'build-vs-adopt', recordCount: 0}
  ]);
  t.equal(ranked[0].tag, 'build-vs-adopt');
  t.equal(ranked[0].tokenDistance, 0);
  t.equal(ranked[1].tag, 'build-vs-buy');
});

test('a suffix pair still wins on edit distance when no word is shared', t => {
  const ranked = nearestTags('contract', CON_WINDOW);
  t.equal(ranked[0].tag, 'contracts');
  t.equal(ranked[0].tokenDistance, 1);
});

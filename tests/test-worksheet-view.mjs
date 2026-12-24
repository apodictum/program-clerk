import test from 'tape-six';
import {
  PAGE_CHARS,
  pageLimitOf,
  pageOf,
  pagesOf,
  renderIndex,
  renderItem,
  showPage
} from '../plugins/program-clerk/scripts/lib/worksheet-view.mjs';

const tail = 'Step 26 shipped. Next: the last step.';
const chunk = (index, text) => ({index, text});
const delta = {
  filePath: 'projects/p/plans/plan.md',
  title: 'A plan',
  type: 'plan',
  read: 'delta',
  reason: 'possiblyStale',
  existingTags: ['plan'],
  bodyHash: 'h',
  currentAgent: {
    summary: 'A plan through step 21.',
    key_concepts: ['plan'],
    derived_from_hash: 'h',
    derived_at: 't'
  },
  bodyWikilinks: ['[[a]]'],
  relatedCandidates: [],
  delta: {
    bodyBytes: 9000,
    chunks: {total: 9, added: 2, removed: 0},
    addedBytes: 1400,
    removedBytes: 0,
    changedFraction: 0.15,
    addedChunks: [chunk(7, 'x'.repeat(600) + ' Step 25.'), chunk(8, 'y'.repeat(700) + ' ' + tail)]
  }
};

test('renderItem: a delta item shows every added chunk whole, its tail included', t => {
  const text = renderItem(delta, 1, 1);
  t.ok(text.includes(tail), 'the newest entry, past any head cut');
  t.ok(text.includes('x'.repeat(600) + ' Step 25.'));
  t.ok(text.includes('--- added chunk 2 of 2 (index 8) ---'));
  t.ok(text.includes('--- current summary ---\nA plan through step 21.'));
  t.ok(text.includes('reason: possiblyStale'));
  t.notOk(text.includes('derived_from_hash'), 'the hash is no judgment input');
  t.ok(text.endsWith('--- end of item 1 ---'));
});

test('renderItem: whether summaryHolds can answer the item, and why not', t => {
  const line = item => renderItem(item, 1, 1).match(/^summaryHolds: .*$/m)?.[0] ?? null;
  t.equal(line(delta), 'summaryHolds: yes, when the summary still holds');
  const drifted = {...delta, reason: undefined, bodyHash: 'h2'};
  t.equal(
    line(drifted),
    'summaryHolds: no, its summary was derived from an older body; write the summary as the enrichment'
  );
  t.equal(
    line({...delta, reason: 'oversized'}),
    'summaryHolds: no, its summary is past its bound; write the summary as the enrichment'
  );
  t.equal(
    line({...delta, reason: undefined, read: 'outline', outline: {bodyBytes: 1, headings: []}}),
    'summaryHolds: no, it was read as an outline, never whole; write the summary as the enrichment'
  );
  t.equal(
    line({...drifted, folder: 'f.md', read: 'folder-delta', changedPieces: []}),
    'summaryHolds: yes, when the summary still holds',
    "a folder's summary is written again with the folder's hash"
  );
  t.equal(line({filePath: 'a.md', read: 'full', body: 'x'}), null, 'no line with no currentAgent');
});

test('renderItem: full, folder-delta, and outline reads', t => {
  const body = 'line 1\n'.repeat(50) + tail;
  t.ok(renderItem({filePath: 'a.md', read: 'full', body}, 2, 3).includes(body));
  const pieces = [
    {filePath: 'f/one.md', updated: '2026-10-28', body: 'one'},
    {filePath: 'f/two.md', updated: '2026-10-29', body: tail}
  ];
  const folder = renderItem({filePath: 'f.md', read: 'folder-delta', changedPieces: pieces}, 1, 1);
  t.ok(folder.includes(`--- changed piece 2 of 2: f/two.md (2026-10-29) ---\n${tail}`));
  const outline = renderItem(
    {filePath: 'o.md', read: 'outline', outline: {bodyBytes: 99, headings: ['# A', '## B']}},
    1,
    1
  );
  t.ok(outline.includes('--- outline of 99 bytes ---\n# A\n## B'));
});

test('renderIndex: a line an item, numbered as the items are', t => {
  const index = renderIndex({items: [delta, {filePath: 'b.md', read: 'full', body: 'abc'}]});
  t.deepEqual(index.split(/\r?\n/), [
    '1. projects/p/plans/plan.md · read: delta · reason: possiblyStale · 2 added chunks',
    '2. b.md · read: full · 3 characters of body'
  ]);
});

const pages = (t, text, size) => {
  const out = [];
  for (let from = 0; from !== null;) {
    const {page, next} = pageOf(text, from, size);
    out.push(page);
    from = next;
  }
  return out;
};

test('pageOf: pages join back into the whole text', t => {
  const text = Array.from({length: 400}, (_, i) => `line ${i} ${'z'.repeat(i % 37)}`).join('\n');
  const parts = pages(t, text, 500);
  t.equal(parts.join(''), text);
  t.ok(
    parts.slice(0, -1).every(part => part.endsWith('\n')),
    'a page ends at a line'
  );
  t.ok(
    parts.every(part => part.length <= 500),
    'no page passes the size'
  );
});

test('pageOf: a line longer than a page is cut at the page size, never inside a pair', t => {
  const line = 'a'.repeat(9) + '🙂' + 'b'.repeat(30);
  const parts = pages(t, line, 10);
  t.equal(parts.join(''), line);
  t.equal(parts[0], 'a'.repeat(9), 'the pair is left whole for the next page');
  t.equal(parts[1], '🙂' + 'b'.repeat(8));
});

test('pageOf: a text that fits is one page', t => {
  t.deepEqual(pageOf('short', 0), {page: 'short', next: null});
  t.equal(PAGE_CHARS, 24000);
});

test('pagesOf: whole texts share a page while they fit, and a longer one starts its own', t => {
  const texts = ['a'.repeat(4), 'b'.repeat(5), 'c'.repeat(5), 'd'.repeat(25), 'e'.repeat(4), 'f'];
  t.deepEqual(pagesOf(texts, 10), [
    [
      {n: 0, from: 0, end: 4},
      {n: 1, from: 0, end: 5}
    ],
    [{n: 2, from: 0, end: 5}],
    [{n: 3, from: 0, end: 10}],
    [{n: 3, from: 10, end: 20}],
    [
      {n: 3, from: 20, end: 25},
      {n: 4, from: 0, end: 4}
    ],
    [{n: 5, from: 0, end: 1}]
  ]);
  t.deepEqual(pagesOf(['']), [[{n: 0, from: 0, end: 0}]], 'an empty list is still a page');
});

test('pagesOf: every text comes whole, in order, and no page passes the size', t => {
  const texts = Array.from({length: 60}, (_, i) => `${i} ${'line\n'.repeat((i * 37) % 90)}`);
  const all = pagesOf(texts, 200);
  const seen = texts.map(() => '');
  for (const parts of all) {
    const sliced = parts.map(({n, from, end}) => texts[n].slice(from, end));
    parts.forEach(({n}, i) => (seen[n] += sliced[i]));
    if (sliced.join('\n').length > 200) t.fail('a page past the size');
  }
  t.deepEqual(seen, texts);
});

// What Antigravity CLI 1.5.30 gives an agent of a command's output: its own lines, then 10,240 bytes less
// those, a line break as two.
const ANTIGRAVITY_SHOWS = 10_240;
const ITS_LINES =
  'A pre-tool hook changed the arguments of this tool call before it ran. Changed: BypassSandbox.\n\nThe tool ran.\nCommand exited with code 0.\n\nCommand output:\n';

// A page in each script, printed as the harness named by `env` prints it, and cut by `isCut`.
const everyPage = (t, env, isCut) => {
  const [size, breakBytes] = pageLimitOf(env);
  t.ok(breakBytes);
  const path = `/home/someone/.cache/program-clerk/sweep/${'s'.repeat(36)}/triage-${'h'.repeat(60)}.json`;
  const texts = [
    'the list\n'.repeat(900),
    'short',
    'é'.repeat(20_000),
    '漢字かな混じり文\n'.repeat(1500),
    '🙂'.repeat(5000),
    '\n'.repeat(12_000),
    'line\n'.repeat(60)
  ];
  const all = pagesOf(texts, size, breakBytes);
  const seen = texts.map(() => '');
  for (const [i, parts] of all.entries()) {
    for (const {n, from, end} of parts) seen[n] += texts[n].slice(from, end);
    const lines = [];
    showPage({path, texts, page: i + 1, env}, line => lines.push(line));
    if (isCut(lines.join('\n') + '\n')) t.fail(`page ${i + 1} is cut`);
  }
  t.deepEqual(seen, texts);
  return all.length;
};

test('in Antigravity every page comes whole, in any script, and in order', t => {
  t.deepEqual(pageLimitOf({}), [PAGE_CHARS, 0], "Claude Code's, and a terminal's");
  const isCut = output =>
    Buffer.byteLength((ITS_LINES + output).replace(/\n/g, '\r\n')) > ANTIGRAVITY_SHOWS;
  const pages = everyPage(t, {ANTIGRAVITY_ROOT_CONVERSATION_ID: 'a'}, isCut);
  t.ok(pages < 25, 'and the pages are full');
});

// Copilot CLI 1.0.129 gives an agent an output of 20,480 bytes at most, its own line among them, and the first
// 500 characters of a longer one with a file's path.
test('in Copilot every page comes whole, in any script, and in order', t => {
  const isCut = output =>
    Buffer.byteLength(`${output}<shellId: 0 completed with exit code 0>`) > 20_480;
  const pages = everyPage(t, {COPILOT_AGENT_SESSION_ID: 'a'}, isCut);
  t.ok(pages < 15, 'and the pages are full');
});

// Codex 0.180.0 gives an agent 40,000 bytes of an output, and cuts the rest from the middle.
test('in Codex every page comes whole, in any script, and in order', t => {
  everyPage(t, {CODEX_SESSION_ID: 'a'}, output => Buffer.byteLength(output) > 40_000);
});

// The Devin CLI 3000.17.20 shows 20,000 characters of an output, its own words among them, which the runs
// had in fewer than a thousand.
test('in Devin too, whose limit is in characters', t => {
  const pages = everyPage(t, {DEVIN_SESSION_ID: 'a'}, output => output.length > 19_000);
  t.ok(pages < 16, 'and the pages are full');
});

// Goose 1.63.0 shows 50,000 bytes of an output and 2,000 lines, and past either its last 50 lines alone.
test('in Goose too, whose limits are in bytes and in lines', t => {
  const isCut = output => Buffer.byteLength(output) > 50_000 || output.split(/\r?\n/).length > 2000;
  const pages = everyPage(t, {AGENT_SESSION_ID: 'a'}, isCut);
  t.ok(pages < 16, 'and the pages are full');
});

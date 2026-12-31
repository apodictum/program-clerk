import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {USAGE, run} from '../plugins/program-clerk/scripts/lib/enrich.mjs';
import {ApiError} from '../plugins/program-clerk/scripts/lib/sweep-api.mjs';
import {reportPathFor, sweepDir} from '../plugins/program-clerk/scripts/lib/sweep-files.mjs';
import {PAGE_CHARS, renderItem} from '../plugins/program-clerk/scripts/lib/worksheet-view.mjs';
import {fakeServer, removeAll, scratch} from './helpers.mjs';

const SESSION = '0123abcd-4567-89ef-0123-456789abcdef';

const note = (id, path, body, extra = {}) => ({
  recordId: id,
  filePath: path,
  type: 'note',
  title: id.toUpperCase(),
  bodyHash: `hash-${id}`,
  body,
  ...extra
});

const ONE_BODY = '# One\n\n## Part\n\n### Deep\n\nSee [[projects/a/two]] and `[[not/a/link]]`.\n';
const NOTES = [
  note('r1', 'projects/a/one.md', ONE_BODY),
  note('r2', 'projects/a/two.md', 'Two, with [[projects/a/one|one]].\n', {type: 'plan'}),
  note('r3', 'projects/b/held.md', 'Held elsewhere.\n'),
  note('r4', 'projects/b/empty.md', ' \n'),
  note('r5', 'projects/c/view.md', 'A view.\n'),
  note('ra', 'projects/p/log/_about.md', 'About the log.\n', {type: 'meta'})
];

// The lint lists r1 at the path it had before a move.
const UNENRICHED = [
  {recordId: 'r1', filePath: 'projects/a/old-one.md', type: 'note'},
  {recordId: 'r2', filePath: 'projects/a/two.md', type: 'plan'},
  {recordId: 'r3', filePath: 'projects/b/held.md', type: 'note'},
  {recordId: 'r4', filePath: 'projects/b/empty.md', type: 'note'}
];

const FOLDER = {
  recordId: 'ra',
  filePath: 'projects/p/log/_about.md',
  folder: 'projects/p/log.md',
  hash: 'folder-hash',
  pieces: 2,
  summary: false,
  stale: false
};

const LOG_BODY = '# Log\n\n' + 'Entry one, at some length.\n'.repeat(4);

// _about.md and a nested piece are not the folder's own entries.
const PIECES = [
  {filePath: 'projects/p/log/_about.md', title: 'About', updated: '2026-11-02', body: 'About.'},
  {filePath: 'projects/p/log/b.md', title: 'B', updated: '2026-11-02', body: 'Entry b.'},
  {filePath: 'projects/p/log/old/c.md', title: 'C', updated: '2026-11-03', body: 'Nested.'}
];

const routesOf = w => {
  const routes = {
    'GET /system/status': {body: {ok: true, allowance: null}},
    'GET /system/lint': () => ({
      body: {
        coverage: {
          enrichment: {
            total: 10,
            enriched: 4,
            unenriched: 6,
            unenrichedRecords: w.unenriched,
            folders: [w.folder]
          }
        }
      }
    }),
    'GET /suggestions': ({url}) => {
      const offset = Number(url.searchParams.get('offset'));
      return {body: {items: w.stale.slice(offset, offset + 100), total: w.stale.length}};
    },
    // Two rows a page, so a folder's pieces take more than one.
    'GET /sections': ({url}) => {
      const p = url.searchParams;
      if (p.has('filePath')) {
        const found = [...w.notes.values()].filter(n => n.filePath === p.get('filePath'));
        const items = found.map(({recordId, filePath}) => ({recordId, filePath}));
        return {body: {items, total: items.length}};
      }
      const all = PIECES.filter(
        x => x.filePath.startsWith(p.get('filePrefix')) && x.updated >= p.get('updatedSince')
      );
      const offset = Number(p.get('offset'));
      return {body: {items: all.slice(offset, offset + 2), total: all.length}};
    },
    'GET /notes/projects/p/log.md': {
      body: '---\ntype: log\n---\n' + LOG_BODY,
      headers: {'x-program-clerk-composed': 'true', etag: 'W/"log"'}
    },
    // A batch claim takes every note no other lease covers, under one token.
    'POST /leases/claim': ({json}) => {
      w.claims.push(json);
      const claimed = json.resources.filter(r => !w.held.has(r));
      const held = json.resources
        .filter(r => w.held.has(r))
        .map(resource => ({resource, holder: 'someone-else'}));
      return {
        body: {
          claimToken: claimed.length ? 'token-1' : null,
          expiresAt: '2026-11-17T12:30:00.000Z',
          claimed,
          held
        }
      };
    },
    'POST /leases/release': ({json}) => {
      w.releases.push(json);
      if (json.claimToken === 'token-x') {
        return {status: 409, body: {code: 'notHolder', error: 'held by another'}};
      }
      if (json.claimToken !== 'token-1' || w.released) {
        return {status: 404, body: {code: 'leaseNotFound', error: 'no such claim'}};
      }
      w.released = true;
      return {body: {released: 1}};
    }
  };
  for (const id of w.notes.keys()) {
    routes[`GET /sections/${id}`] = () => ({body: w.notes.get(id)});
    routes[`GET /sections/${id}/fm`] = () => ({body: {frontmatter: w.fm.get(id) ?? {}}});
    routes[`GET /sections/${id}/similar`] = () => ({body: {items: w.similar.get(id) ?? []}});
    routes[`GET /sections/${id}/enrichment-delta`] = () =>
      w.deltas.has(id) ? {body: w.deltas.get(id)} : {status: 404, body: {code: 'no_baseline'}};
  }
  return routes;
};

/** A world of NOTES, with `more` notes listed as unenriched after the lint's own four. */
const setUp = async (more = []) => {
  const dir = scratch();
  const w = {
    notes: new Map([...NOTES, ...more].map(n => [n.recordId, n])),
    unenriched: [
      ...UNENRICHED,
      ...more.map(({recordId, filePath, type}) => ({recordId, filePath, type}))
    ],
    fm: new Map(),
    similar: new Map(),
    deltas: new Map(),
    stale: [],
    folder: {...FOLDER},
    held: new Set(['note:projects/b/held.md']),
    claims: [],
    releases: [],
    released: false
  };
  const server = await fakeServer(routesOf(w));
  const env = {
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    CLAUDE_CODE_SESSION_ID: SESSION,
    XDG_CACHE_HOME: join(dir, 'cache'),
    XDG_STATE_HOME: join(dir, 'state')
  };
  const lines = [];
  const enrich = (argv, extra = {}) =>
    run(argv, {env: {...env, ...extra}, out: line => lines.push(line)});
  // The pool sends calls in no fixed order, so they compare sorted.
  const calls = (from = 0) =>
    server.requests
      .slice(from)
      .map(r => `${r.method} ${r.url}`)
      .sort();
  const file = (name, value) => {
    const path = join(dir, name);
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    return path;
  };
  const done = async () => {
    await server.close();
    removeAll(dir);
  };
  return {dir, w, env, server, enrich, lines, calls, file, done};
};

const json = path => JSON.parse(readFileSync(path, 'utf8'));

test('prepare backfill: the lint worklist, leased as one batch, in the session folder', async t => {
  const {w, env, enrich, lines, calls, file, done} = await setUp();
  w.fm.set('r1', {tags: ['alpha'], related: ['[[projects/c/known]]']});
  w.similar.set('r1', [
    {filePath: 'projects/c/known.md', title: 'Known', distance: 0.1},
    {filePath: 'projects/a/two.md', title: 'Two', distance: 0.1},
    {filePath: 'projects/c/near.md', title: 'Near', distance: 0.2},
    {filePath: 'projects/c/far.md', title: 'Far', distance: 0.5}
  ]);
  try {
    t.equal(await enrich(['prepare', '--holder=h1']), 0);
    const path = join(sweepDir(env), 'enrich-h1.json');
    t.deepEqual(lines, [
      `worksheet: ${path} — 3 item(s) (missing), 6 unenriched total, 1 need a body, 1 not claimed; claimed as h1`
    ]);
    if (process.platform !== 'win32') {
      t.equal(statSync(sweepDir(env)).mode & 0o777, 0o700, 'only its owner reads the folder');
    }
    t.deepEqual(
      calls(),
      [
        'GET /system/status',
        'GET /system/lint',
        'GET /sections/r1',
        'GET /sections/r2',
        'GET /sections/r3',
        'GET /sections/r4',
        'GET /sections/ra',
        'POST /leases/claim',
        'GET /sections/r1/fm?fields=-body',
        'GET /sections/r2/fm?fields=-body',
        'GET /sections/r4/fm?fields=-body',
        'GET /sections/ra/fm?fields=-body',
        'GET /sections/r1/similar?k=15',
        'GET /sections/r2/similar?k=15',
        'GET /notes/projects/p/log.md'
      ].sort(),
      'no context for the held note, no similar notes for the empty one or the folder'
    );
    t.equal(w.claims.length, 1);
    t.equal(w.claims[0].holder, 'h1');
    t.equal(w.claims[0].ttlSeconds, 1800);
    t.deepEqual(
      [...w.claims[0].resources].sort(),
      [
        'note:projects/a/one.md',
        'note:projects/a/two.md',
        'note:projects/b/empty.md',
        'note:projects/b/held.md',
        'note:projects/p/log/_about.md'
      ],
      'each note at its current path'
    );

    const ws = json(path);
    t.match(ws, {
      mode: 'missing',
      holder: 'h1',
      coverage: {total: 10, enriched: 4, unenriched: 6, worklistTruncated: true},
      claim: {holder: 'h1', claimToken: 'token-1', expiresAt: '2026-11-17T12:30:00.000Z'},
      held: [{resource: 'projects/b/held.md', holder: 'someone-else'}],
      unclaimed: ['projects/b/held.md'],
      needsABody: ['projects/b/empty.md']
    });
    t.notOk('reads' in ws);
    t.deepEqual(
      ws.items.map(item => item.filePath),
      ['projects/a/one.md', 'projects/a/two.md', 'projects/p/log/_about.md']
    );
    t.deepEqual(ws.items[0], {
      recordId: 'r1',
      filePath: 'projects/a/one.md',
      pathMoved: {from: 'projects/a/old-one.md', to: 'projects/a/one.md'},
      type: 'note',
      title: 'R1',
      bodyHash: 'hash-r1',
      existingTags: ['alpha'],
      existingRelated: ['[[projects/c/known]]'],
      bodyWikilinks: ['[[projects/a/two]]'],
      relatedCandidates: [{filePath: 'projects/c/near.md', title: 'Near', distance: 0.2}],
      read: 'full',
      body: ONE_BODY
    });
    t.deepEqual(ws.items[1].bodyWikilinks, ['[[projects/a/one]]'], 'an alias is dropped');
    t.deepEqual(ws.items[2], {
      recordId: 'ra',
      filePath: 'projects/p/log/_about.md',
      folder: 'projects/p/log.md',
      folderHash: 'folder-hash',
      pieces: 2,
      type: 'meta',
      title: 'RA',
      bodyHash: 'hash-ra',
      existingTags: [],
      existingRelated: [],
      bodyWikilinks: [],
      relatedCandidates: [],
      read: 'full',
      body: LOG_BODY
    });

    const limited = file('limited.json', '');
    lines.length = 0;
    t.equal(await enrich(['prepare', '--limit=2', '--holder=h2', `--out=${limited}`]), 0);
    t.deepEqual(lines, [
      `worksheet: ${limited} — 2 item(s) (missing), 6 unenriched total; claimed as h2`
    ]);
    t.deepEqual(
      json(limited).items.map(item => item.filePath),
      ['projects/a/one.md', 'projects/a/two.md']
    );

    await enrich(['show', `--worksheet=${limited}`]);
    t.ok(existsSync(`${limited}.shown`));
    lines.length = 0;
    t.equal(await enrich(['prepare', '--type=meta', '--holder=h3', `--out=${limited}`]), 0);
    t.notOk(existsSync(`${limited}.shown`), 'no page of the new worksheet counts as read');
    t.deepEqual(
      json(limited).items.map(item => item.filePath),
      ['projects/p/log/_about.md'],
      'a folder is a meta note'
    );
  } finally {
    await done();
  }
});

test('a second prepare under a holder whose pass ended answers with its report, and leases nothing', async t => {
  const {env, server, enrich, lines, done} = await setUp();
  try {
    const report = JSON.stringify({kind: 'enrich', holder: 'h1', written: ['projects/a/one.md']});
    mkdirSync(sweepDir(env), {recursive: true});
    writeFileSync(reportPathFor('h1', env), report);
    t.equal(await enrich(['prepare', '--holder=h1']), 0);
    t.equal(server.requests.length, 0);
    t.matchString(lines.join('\n'), /^this pass has ended, .*run nothing more\.\r?\n\{/);
    t.ok(lines.join('\n').includes(report));
    t.notOk(existsSync(join(sweepDir(env), 'enrich-h1.json')), 'no new worksheet');
  } finally {
    await done();
  }
});

test('a second apply writes nothing over a pass that ended clean, and finishes one that had failures', async t => {
  const {env, server, enrich, lines, file, done} = await setUp();
  const summary = 'A summary of the note, long enough.';
  const enrichment = {summary, key_concepts: ['one'], complexity: 'prose'};
  const item = {
    recordId: 'r1',
    filePath: 'projects/a/one.md',
    bodyHash: 'hash-r1',
    bodyWikilinks: []
  };
  const ws = file('ws.json', {mode: 'missing', holder: 'h1', items: [item]});
  let failing = true;
  server.routes['GET /notes/projects/a/one.md'] = {body: ONE_BODY, headers: {etag: '"a1"'}};
  server.routes['PUT /notes/projects/a/one.md'] = () =>
    failing ? {status: 409, body: {code: 'claimedByOther', error: 'held'}} : {body: {}};
  const apply = () => {
    lines.length = 0;
    return enrich([
      'apply',
      `--worksheet=${ws}`,
      `--enrichments=${file('enr.json', {'projects/a/one.md': enrichment})}`
    ]);
  };
  const puts = () => server.requests.filter(r => r.method === 'PUT').length;
  try {
    t.equal(await apply(), 1);
    failing = false;
    t.equal(await apply(), 0, 'the same file again, which finishes it');
    t.equal(puts(), 2);
    const kept = readFileSync(reportPathFor('h1', env), 'utf8');
    t.deepEqual(JSON.parse(kept).written, ['projects/a/one.md']);

    t.equal(await apply(), 0);
    t.equal(puts(), 2, 'a third writes nothing');
    t.equal(readFileSync(reportPathFor('h1', env), 'utf8'), kept);
    t.matchString(lines.join('\n'), /^this pass has ended, /);

    writeFileSync(reportPathFor('h1', env), kept.slice(0, -9));
    t.equal(await apply(), 0);
    t.deepEqual(
      JSON.parse(readFileSync(reportPathFor('h1', env), 'utf8')).written,
      ['projects/a/one.md'],
      'a report cut short ends no pass, and is written again'
    );
  } finally {
    await done();
  }
});

test('prepare backfill with --records: only the paths, ids, and folders listed', async t => {
  const {w, enrich, lines, calls, file, done} = await setUp();
  const records = file(
    'records.txt',
    'projects/a/two.md\r\nr4\r\n\r\nprojects/p/log.md\r\nprojects/z/unlisted.md'
  );
  const out = file('ws.json', '');
  try {
    t.equal(await enrich(['prepare', `--records=${records}`, '--holder=h1', `--out=${out}`]), 0);
    t.deepEqual(lines, [
      `worksheet: ${out} — 2 item(s) (missing), 6 unenriched total, 1 need a body; claimed as h1`
    ]);
    t.deepEqual(
      calls().filter(c => /^GET \/sections\/\w+$/.test(c)),
      ['GET /sections/r2', 'GET /sections/r4', 'GET /sections/ra']
    );
    t.deepEqual([...w.claims[0].resources].sort(), [
      'note:projects/a/two.md',
      'note:projects/b/empty.md',
      'note:projects/p/log/_about.md'
    ]);
    const ws = json(out);
    t.deepEqual(
      ws.items.map(item => item.filePath),
      ['projects/a/two.md', 'projects/p/log/_about.md']
    );
    t.deepEqual(ws.needsABody, ['projects/b/empty.md']);
  } finally {
    await done();
  }
});

test('prepare --records with no --limit takes the whole list, at most 200', async t => {
  const many = Array.from({length: 50}, (_, i) =>
    note(`m${i}`, `projects/m/n${String(i).padStart(2, '0')}.md`, `Note ${i}.\n`)
  );
  const {w, server, enrich, file, done} = await setUp(many);
  const records = file('chunk.txt', many.map(n => n.filePath).join('\n') + '\n');
  const out = file('ws.json', '');
  try {
    t.equal(await enrich(['prepare', `--records=${records}`, '--holder=h1', `--out=${out}`]), 0);
    t.equal(json(out).items.length, 50, 'a shard of 50 is not cut to the default 30');
    t.equal(w.claims[0].resources.length, 50);

    t.equal(
      await enrich([
        'prepare',
        `--records=${records}`,
        '--limit=20',
        '--holder=h2',
        `--out=${out}`
      ]),
      0
    );
    t.equal(json(out).items.length, 20, 'an explicit --limit still narrows it');

    const from = server.requests.length;
    const big = file('big.txt', Array.from({length: 201}, (_, i) => `id${i}`).join('\n'));
    const e = await t.rejects(enrich(['prepare', `--records=${big}`]), TypeError);
    t.equal(e.message, '--limit must be 1..200');
    t.equal(server.requests.length, from, 'refused before any call');
    t.equal(
      await enrich(['prepare', `--records=${big}`, '--limit=5', '--holder=h3', `--out=${out}`]),
      0,
      'a long list under an explicit --limit is fine'
    );
  } finally {
    await done();
  }
});

test('prepare --stale: deltas within the threshold, the rest whole, a folder by its pieces', async t => {
  const {w, enrich, lines, calls, file, done} = await setUp();
  w.stale = [
    {
      id: 's1',
      payload: {recordId: 'r1', filePath: 'projects/a/one.md', reason: 'possiblyStale'}
    },
    {id: 's2', payload: {recordId: 'r2', filePath: 'projects/a/two.md'}}
  ];
  Object.assign(w.folder, {summary: true, stale: true});
  const oneAgent = {summary: 'One, summarized.', related_proposed: ['[[projects/c/near]]']};
  w.fm.set('r1', {agent: oneAgent});
  w.fm.set('r2', {agent: {summary: 'Two, summarized.'}});
  w.fm.set('ra', {agent: {summary: 'The log.', derived_at: '2026-11-01T10:00:00Z'}});
  const delta = {
    bodyBytes: 900,
    chunks: {total: 5, added: 1, removed: 0},
    addedBytes: 180,
    removedBytes: 0,
    changedFraction: 0.2,
    addedChunks: [{index: 4, text: 'The newest entry.'}]
  };
  w.deltas.set('r1', {baseline: 'b1', ...delta});
  w.deltas.set('r2', {baseline: 'b2', ...delta, changedFraction: 0.6});
  const out = file('ws.json', '');
  try {
    t.equal(await enrich(['prepare', '--stale', '--holder=h1', `--out=${out}`]), 0);
    t.deepEqual(lines, [
      `worksheet: ${out} — 3 item(s) (stale, 2 read as a delta), 6 unenriched total; claimed as h1`
    ]);
    const seen = calls();
    for (const call of [
      'GET /suggestions?kind=agentEnrichmentStale&status=pending&limit=100&offset=0',
      'GET /sections/r1/enrichment-delta',
      'GET /sections/r2/enrichment-delta',
      'GET /sections/r2/similar?k=15',
      'GET /sections?filePrefix=projects%2Fp%2Flog%2F&updatedSince=2026-11-01&sort=filePath&order=asc&limit=100&offset=0',
      'GET /sections?filePrefix=projects%2Fp%2Flog%2F&updatedSince=2026-11-01&sort=filePath&order=asc&limit=100&offset=2'
    ]) {
      t.ok(seen.includes(call), call);
    }
    t.notOk(seen.includes('GET /sections/r1/similar?k=15'), 'a delta needs no similar notes');

    const ws = json(out);
    t.equal(ws.mode, 'stale');
    t.deepEqual(ws.reads, {delta: 2, outline: 0, full: 1, fullThreshold: 0.4});
    t.deepEqual(
      w.claims.map(c => [c.holder, [...c.resources].sort(), c.ttlSeconds]),
      [
        [
          'h1',
          ['note:projects/a/one.md', 'note:projects/a/two.md', 'note:projects/p/log/_about.md'],
          1800
        ]
      ]
    );
    t.equal(ws.claim.claimToken, 'token-1');
    const [one, two, log] = ws.items;
    t.match(one, {
      filePath: 'projects/a/one.md',
      currentAgent: oneAgent,
      suggestionId: 's1',
      reason: 'possiblyStale',
      read: 'delta',
      delta
    });
    t.notOk('body' in one);
    t.match(two, {suggestionId: 's2', read: 'full', body: NOTES[1].body});
    t.notOk('reason' in two);
    t.match(log, {
      filePath: 'projects/p/log/_about.md',
      currentAgent: {summary: 'The log.'},
      read: 'folder-delta',
      changedPieces: [
        {filePath: 'projects/p/log/b.md', title: 'B', updated: '2026-11-02', body: 'Entry b.'}
      ]
    });
    t.equal(log.changedPieces.length, 1, 'neither _about.md nor a nested piece');
  } finally {
    await done();
  }
});

test('prepare --stale: a folder with no piece written since its summary has lost some, and is read whole', async t => {
  const {w, enrich, file, done} = await setUp();
  Object.assign(w.folder, {summary: true, stale: true});
  w.fm.set('ra', {agent: {summary: 'The log.', derived_at: '2027-01-01T10:00:00Z'}});
  const out = file('ws.json', '');
  try {
    await enrich(['prepare', '--stale', '--holder=h1', `--out=${out}`]);
    const [log] = json(out).items;
    t.equal(log.filePath, 'projects/p/log/_about.md');
    t.equal(log.read, 'full');
    t.ok(typeof log.body === 'string' && !('changedPieces' in log), 'its text, and no empty delta');
  } finally {
    await done();
  }
});

test('prepare --stale: a note of a page or less that lost a tenth of its text is read whole', async t => {
  const {w, enrich, file, done} = await setUp();
  w.stale = ['r1', 'r2'].map(recordId => ({id: recordId, payload: {recordId, filePath: recordId}}));
  for (const id of ['r1', 'r2']) w.fm.set(id, {agent: {summary: 'It holds.'}});
  const read = async (bodyBytes, removedBytes) => {
    const delta = {
      ...{baseline: 'b', bodyBytes, removedBytes, addedBytes: 10, changedFraction: 0.2},
      ...{chunks: {total: 5, added: 1, removed: 1}, addedChunks: [{index: 4, text: 'New.'}]}
    };
    w.deltas.set('r1', delta);
    const out = file('ws.json', '');
    await enrich(['prepare', '--stale', '--holder=h1', `--out=${out}`]);
    return json(out).items.find(item => item.recordId === 'r1').read;
  };
  try {
    t.equal(await read(2000, 199), 'delta', 'a little removed');
    t.equal(await read(2000, 200), 'full', 'a tenth: the summary may name what went');
    t.equal(await read(PAGE_CHARS, PAGE_CHARS / 10), 'full');
    t.equal(await read(PAGE_CHARS + 1, PAGE_CHARS), 'delta', 'past a page, the change alone');
    t.equal(await read(2000, 0), 'delta', 'nothing removed');
  } finally {
    await done();
  }
});

test('prepare --stale leaves out a suggestion that names no note, and --refresh refuses one', async t => {
  const {w, server, enrich, lines, file, done} = await setUp();
  const missing = {status: 404, body: {code: 'recordNotFound', error: 'no record with that id'}};
  for (const id of ['undefined', 'gone']) server.routes[`GET /sections/${id}`] = missing;
  w.stale = [
    {id: 's1', payload: {reason: 'an agent filed it'}},
    {id: 's2', payload: {recordId: 'gone', filePath: 'projects/a/one.md'}},
    {id: 's3', payload: {recordId: 'r1', filePath: 'projects/a/one.md'}}
  ];
  w.fm.set('r1', {agent: {summary: 'One, summarized.'}});
  const out = file('ws.json', '');
  try {
    t.equal(await enrich(['prepare', '--stale', '--holder=h1', `--out=${out}`]), 0);
    t.deepEqual(
      json(out).items.map(item => item.recordId),
      ['r1']
    );
    t.matchString(lines.at(-1), /, 2 suggestions name no note;/);
    t.deepEqual(w.claims.at(-1).resources, ['note:projects/a/one.md']);
    const records = file('records.txt', 'gone\n');
    await t.rejects(
      enrich(['prepare', '--refresh', '--holder=h2', `--records=${records}`]),
      /^404 recordNotFound/
    );
  } finally {
    await done();
  }
});

test('prepare --stale: a folder whose _about.md has a stale suggestion of its own is one item, listed or not', async t => {
  const {w, enrich, file, done} = await setUp();
  // An oversized summary on a folder's _about.md files a stale suggestion for the same note.
  w.stale = [
    {
      id: 's9',
      payload: {recordId: 'ra', filePath: 'projects/p/log/_about.md', reason: 'oversized'}
    }
  ];
  Object.assign(w.folder, {summary: true, stale: true});
  w.fm.set('ra', {agent: {summary: 'The log.', derived_at: '2026-11-01T10:00:00Z'}});
  const out = file('ws.json', '');
  try {
    t.equal(await enrich(['prepare', '--stale', '--holder=h1', `--out=${out}`]), 0);
    t.deepEqual(
      json(out).items.map(item => [item.filePath, item.reason]),
      [['projects/p/log/_about.md', 'oversized']],
      'with no list, and with the reason its suggestion gives'
    );
    const records = file('stale.txt', 'projects/p/log/_about.md\nprojects/p/log.md\n');
    t.equal(
      await enrich(['prepare', '--stale', `--records=${records}`, '--holder=h2', `--out=${out}`]),
      0
    );
    t.deepEqual(
      json(out).items.map(item => item.filePath),
      ['projects/p/log/_about.md'],
      'and with both its paths listed'
    );
  } finally {
    await done();
  }
});

test('prepare reads a body past five pages as an outline, in every mode', async t => {
  const big = '# Big\n\n## Part\n\n' + 'line of text\n'.repeat(10000);
  const {w, enrich, lines, file, done} = await setUp([
    note('r6', 'projects/a/big.md', big),
    note('r7', 'projects/a/edge.md', 'y'.repeat(5 * 24000))
  ]);
  const out = file('ws.json', '');
  try {
    t.equal(await enrich(['prepare', '--holder=h1', `--out=${out}`]), 0);
    t.matchString(lines.at(-1), /, 1 read as an outline\b/);
    const byPath = Object.fromEntries(json(out).items.map(item => [item.filePath, item]));
    t.deepEqual(byPath['projects/a/big.md'].outline, {
      bodyBytes: Buffer.byteLength(big),
      headings: ['# Big', '## Part']
    });
    t.equal(byPath['projects/a/big.md'].read, 'outline');
    t.notOk('body' in byPath['projects/a/big.md'], 'a backfill item past five pages');
    t.equal(byPath['projects/a/edge.md'].read, 'full', 'five pages exactly are read whole');
    t.equal(byPath['projects/a/one.md'].read, 'full');

    w.stale = [{id: 's6', payload: {recordId: 'r6', filePath: 'projects/a/big.md'}}];
    w.fm.set('r6', {agent: {summary: 'Big, summarized.'}});
    t.equal(await enrich(['prepare', '--stale', '--holder=h2', `--out=${out}`]), 0);
    const ws = json(out);
    t.match(ws.items, [{filePath: 'projects/a/big.md', read: 'outline'}], 'a stale one too');
    t.deepEqual(ws.reads, {delta: 0, outline: 1, full: 0, fullThreshold: 0.4});
  } finally {
    await done();
  }
});

test('prepare --refresh --outline: the listed notes as given, each by its headings', async t => {
  const {w, server, enrich, lines, calls, file, done} = await setUp();
  w.fm.set('r1', {agent: {summary: 'One, summarized at length.'}});
  const out = file('ws.json', '');
  try {
    const records = file('list.txt', 'projects/a/one.md\nr2\nprojects/p/log.md\n');
    t.equal(
      await enrich([
        'prepare',
        '--refresh',
        '--outline',
        `--records=${records}`,
        '--holder=h1',
        `--out=${out}`
      ]),
      0
    );
    t.deepEqual(lines, [
      `worksheet: ${out} — 3 item(s) (refresh, 3 read as an outline), 6 unenriched total; claimed as h1`
    ]);
    t.ok(
      calls().includes('GET /sections?filePath=projects%2Fa%2Fone.md&fields=recordId,filePath'),
      'a path is looked up; an id and a folder are not'
    );
    t.equal(calls().filter(c => c.startsWith('GET /sections?')).length, 1);
    const ws = json(out);
    t.equal(ws.mode, 'refresh');
    t.deepEqual(
      w.claims.map(c => [c.holder, [...c.resources].sort()]),
      [
        [
          'h1',
          ['note:projects/a/one.md', 'note:projects/a/two.md', 'note:projects/p/log/_about.md']
        ]
      ]
    );
    t.deepEqual(
      ws.items.map(item => [item.filePath, item.read, item.outline]),
      [
        [
          'projects/a/one.md',
          'outline',
          {bodyBytes: Buffer.byteLength(ONE_BODY), headings: ['# One', '## Part']}
        ],
        [
          'projects/a/two.md',
          'outline',
          {bodyBytes: Buffer.byteLength(NOTES[1].body), headings: []}
        ],
        ['projects/p/log/_about.md', 'outline', {bodyBytes: LOG_BODY.length, headings: ['# Log']}]
      ]
    );
    t.deepEqual(ws.items[0].currentAgent, {summary: 'One, summarized at length.'});
    t.equal(ws.items[1].currentAgent, null);

    const from = server.requests.length;
    const gone = file('gone.txt', 'projects/z/gone.md\n');
    const e = await t.rejects(enrich(['prepare', '--refresh', `--records=${gone}`]));
    t.equal(e.message, 'no note at: projects/z/gone.md');
    t.notOk(e instanceof TypeError);
    t.notOk(calls(from).includes('POST /leases/claim'), 'nothing claimed');
  } finally {
    await done();
  }
});

test('show: the list and the items that fit, then a page a call, with no key and no call', async t => {
  const {server, enrich, lines, file, done} = await setUp();
  const body = 'line of text\n'.repeat(2500);
  const items = ['One.', 'Two.', body, 'Four.'].map((text, i) => ({
    filePath: `${i + 1}.md`,
    read: 'full',
    body: text
  }));
  const ws = file('ws.json', {items});
  const texts = items.map((item, i) => renderItem(item, i + 1, 4));
  const noKey = {PROGRAM_CLERK_KEY: '', PROGRAM_CLERK_URL: ''};
  const show = async (...more) => {
    lines.length = 0;
    t.equal(await enrich(['show', `--worksheet=${ws}`, ...more], noKey), 0);
    return lines.join('\n');
  };
  const rest = p =>
    `--- page ${p - 1} of 3; the next, in a call of its own: show --worksheet=${ws} --page=${p} ---`;
  try {
    const index =
      '1. 1.md · read: full · 4 characters of body\n2. 2.md · read: full · 4 characters of body\n' +
      '3. 3.md · read: full · 32500 characters of body\n4. 4.md · read: full · 5 characters of body';
    t.equal(await show(), [index, texts[0], texts[1], rest(2)].join('\n'));

    const cut = texts[2].lastIndexOf('\n', 24000 - 1) + 1;
    t.equal(await show('--page=2'), [texts[2].slice(0, cut), rest(3)].join('\n'));
    t.equal(
      await show('--page=3'),
      [
        '--- item 3, continued ---',
        texts[2].slice(cut),
        texts[3],
        '--- page 3 of 3, the last ---'
      ].join('\n')
    );

    for (const page of ['0', '4', '1.5', 'x']) {
      const e = await t.rejects(enrich(['show', `--worksheet=${ws}`, `--page=${page}`]), TypeError);
      t.equal(e.message, '--page must be 1..3');
    }
    await t.rejects(enrich(['show', `--worksheet=${ws}`, '--item=1']), TypeError);
    t.equal(server.requests.length, 0);
  } finally {
    await done();
  }
});

const WORKSHEET = {
  mode: 'stale',
  claim: {holder: 'h1', claimToken: 'token-1', expiresAt: '2026-11-17T12:30:00.000Z'},
  items: [
    // The worksheet still has r1 at the path it left.
    {
      recordId: 'r1',
      filePath: 'projects/a/old-one.md',
      bodyHash: 'hash-r1',
      bodyWikilinks: ['[[projects/a/two]]']
    },
    {
      recordId: 'r2',
      filePath: 'projects/a/two.md',
      bodyHash: 'hash-r2',
      bodyWikilinks: [],
      reason: 'possiblyStale',
      currentAgent: {summary: 'Two, still.', derived_from_hash: 'hash-r2'}
    },
    {recordId: 'r5', filePath: 'projects/c/view.md', bodyHash: 'hash-r5', bodyWikilinks: []},
    {
      recordId: 'ra',
      filePath: 'projects/p/log/_about.md',
      folder: 'projects/p/log.md',
      folderHash: 'folder-hash',
      bodyHash: 'hash-ra',
      bodyWikilinks: [],
      currentAgent: {
        summary: 'The log, as it was.',
        key_concepts: ['log'],
        complexity: 'log-entry'
      }
    },
    {recordId: 'r4', filePath: 'projects/b/empty.md', bodyHash: 'hash-r4', bodyWikilinks: []}
  ]
};

const ENRICHMENTS = {
  'projects/a/old-one.md': {
    summary: '  One, enriched at length.  ',
    key_concepts: ['one'],
    tags_suggested: null,
    edge_classifications: {'[[projects/a/two]]': 'derived-from'},
    complexity: 'prose'
  },
  'projects/a/two.md': {summaryHolds: true},
  'projects/c/view.md': {summary: 'A view, enriched.', key_concepts: ['view'], complexity: 'hub'},
  'projects/p/log/_about.md': {summaryHolds: true},
  'projects/b/empty.md': null
};

test('apply: If-Match at the current path, a 412 read again, a composed view refused', async t => {
  const {w, env, server, enrich, lines, calls, file, done} = await setUp();
  let etag = 1;
  const ifMatch = [];
  const puts = new Map();
  const put =
    path =>
    ({req, json: body}) => {
      ifMatch.push([path, req.headers['if-match']]);
      puts.set(path, body);
      if (path === 'one' && etag === 1) {
        etag = 2;
        return {status: 412, body: {code: 'preconditionFailed', error: 'the note changed'}};
      }
      return {body: {ok: true}};
    };
  server.routes['GET /notes/projects/a/one.md'] = () => ({
    body: '---\ntitle: One\n---\nOne body.\n',
    headers: {etag: `"e${etag}"`}
  });
  server.routes['PUT /notes/projects/a/one.md'] = put('one');
  server.routes['GET /notes/projects/c/view.md'] = {
    body: 'A view.\n',
    headers: {'x-program-clerk-composed': 'true', etag: '"v1"'}
  };
  server.routes['GET /notes/projects/p/log/_about.md'] = {
    body: '---\ntype: meta\n---\nAbout the log.\n',
    headers: {etag: '"a1"'}
  };
  server.routes['PUT /notes/projects/p/log/_about.md'] = put('about');
  server.routes['POST /sections/r2/summary-checked'] = {body: {ok: true}};
  const ws = file('ws.json', {...WORKSHEET, holder: 'h1'});
  const enrichments = file('enr.json', {enrichments: ENRICHMENTS});
  try {
    await enrich(['show', `--worksheet=${ws}`]);
    lines.length = 0;
    t.equal(await enrich(['apply', `--worksheet=${ws}`, `--enrichments=${enrichments}`]), 1);
    t.ok(existsSync(enrichments), 'an apply with a failure keeps its input for the run again');
    const {written, confirmed, needsABody, failures} = JSON.parse(lines.at(-1));
    t.match(
      json(reportPathFor('h1', env)),
      {written, confirmed, needsABody, failures},
      "the sweep's report has each note by name from here"
    );
    t.deepEqual(JSON.parse(lines.at(-1)), {
      mode: 'stale',
      written: ['projects/a/one.md'],
      confirmed: ['projects/a/two.md', 'projects/p/log/_about.md'],
      skipped: 1,
      needsABody: [],
      failures: [
        {
          filePath: 'projects/c/view.md',
          status: 409,
          code: 'composedView',
          message: 'projects/c/view.md is a composed folder view'
        }
      ],
      claim: 'released'
    });
    t.deepEqual(
      ifMatch.filter(([path]) => path === 'one').map(([, tag]) => tag),
      ['"e1"', '"e2"'],
      'the second write carries the tag read again'
    );
    t.deepEqual(puts.get('one'), {
      frontmatter: {
        agent: {
          derived_from_hash: 'auto',
          derived_at: 'auto',
          summary: 'One, enriched at length.',
          key_concepts: ['one'],
          tags_suggested: [],
          related_proposed: [],
          edge_classifications: {'[[projects/a/two]]': 'derived-from'},
          complexity: 'prose'
        }
      },
      body: 'One body.\n'
    });
    t.match(puts.get('about'), {
      frontmatter: {agent: {derived_from_hash: 'folder-hash', summary: 'The log, as it was.'}},
      body: 'About the log.\n'
    });
    const seen = calls();
    t.notOk(
      seen.some(c => c.includes('old-one')),
      'nothing at the path the note left'
    );
    t.notOk(seen.includes('PUT /notes/projects/c/view.md'));
    t.deepEqual(
      server.requests.filter(r => r.path.endsWith('/summary-checked')).map(r => r.json),
      [{bodyHash: 'hash-r2'}]
    );
    t.deepEqual(w.releases, [{holder: 'h1', claimToken: 'token-1'}]);

    const from = server.requests.length;
    lines.length = 0;
    t.equal(
      await enrich(['apply', `--worksheet=${ws}`, `--enrichments=${enrichments}`, '--dry-run']),
      0
    );
    t.deepEqual(JSON.parse(lines[0]), {
      dryRun: true,
      wouldWrite: ['projects/a/old-one.md', 'projects/c/view.md'],
      wouldConfirm: ['projects/a/two.md', 'projects/p/log/_about.md'],
      skipped: 1
    });
    t.equal(server.requests.length, from, 'a dry run sends nothing');
    t.ok(existsSync(enrichments), 'and keeps its input for the run that writes');
  } finally {
    await done();
  }
});

test('apply: a note gone since prepare is one failure, and the batch is still released', async t => {
  const {w, env, server, enrich, lines, file, done} = await setUp();
  server.routes['GET /sections/r5'] = {
    status: 404,
    body: {code: 'notFound', error: 'no such note'}
  };
  const ws = file('ws.json', {...WORKSHEET, holder: 'h1'});
  // Every note but the view skipped: null, or left out of the map.
  const only = Object.fromEntries(
    Object.keys(ENRICHMENTS)
      .filter(path => path !== 'projects/a/two.md')
      .map(path => [path, path === 'projects/c/view.md' ? ENRICHMENTS[path] : null])
  );
  const enrichments = file('enr.json', {enrichments: only});
  try {
    t.equal(await enrich(['apply', `--worksheet=${ws}`, `--enrichments=${enrichments}`]), 1);
    t.match(JSON.parse(lines.at(-1)), {
      written: [],
      skipped: 4,
      failures: [{filePath: 'projects/c/view.md', status: 404, code: 'notFound'}],
      claim: 'released'
    });
    t.deepEqual(w.releases, [{holder: 'h1', claimToken: 'token-1'}]);
    const report = json(reportPathFor('h1', env));
    t.match(report, {kind: 'enrich', holder: 'h1'});
    t.ok(report.resolvedAt <= new Date().toISOString());
    t.deepEqual(
      report.skipped,
      [
        {recordId: 'r1', filePath: 'projects/a/old-one.md'},
        {recordId: 'r2', filePath: 'projects/a/two.md'},
        {recordId: 'ra', filePath: 'projects/p/log/_about.md'},
        {recordId: 'r4', filePath: 'projects/b/empty.md'}
      ],
      'the notes left unjudged, a failed one not among them, so a sweep hands them out no more'
    );
  } finally {
    await done();
  }
});

// Items a confirmation cannot answer: the server confirms only a summary derived from the body as
// it stands, and a summary past its bound fails the lint whatever its hash.
const UNCONFIRMABLE = [
  {
    recordId: 'r6',
    filePath: 'projects/a/drifted.md',
    bodyHash: 'hash-r6',
    bodyWikilinks: [],
    read: 'delta',
    currentAgent: {summary: 'Drifted, as it was.', derived_from_hash: 'hash-old'}
  },
  {
    recordId: 'r7',
    filePath: 'projects/a/long.md',
    bodyHash: 'hash-r7',
    bodyWikilinks: [],
    read: 'outline',
    currentAgent: {summary: 'Long, at length.', derived_from_hash: 'hash-r7'}
  },
  {
    recordId: 'rb',
    filePath: 'projects/p/big/_about.md',
    folder: 'projects/p/big.md',
    folderHash: 'big-hash',
    bodyHash: 'hash-rb',
    bodyWikilinks: [],
    read: 'full',
    reason: 'oversized',
    currentAgent: {summary: 'Big, at length.', derived_from_hash: 'big-hash'}
  },
  {
    recordId: 'r8',
    filePath: 'projects/a/bare.md',
    bodyHash: 'hash-r8',
    bodyWikilinks: [],
    read: 'full',
    currentAgent: {key_concepts: ['bare'], derived_from_hash: 'hash-r8'}
  }
];

test('apply refuses a faulty enrichments file before any write: exit 3', async t => {
  const {server, enrich, file, done} = await setUp();
  const ws = file('ws.json', {...WORKSHEET, items: [...WORKSHEET.items, ...UNCONFIRMABLE]});
  const valid = ENRICHMENTS['projects/a/old-one.md'];
  const holds = {summaryHolds: true};
  const cases = [
    [{'projects/z/nope.md': null}, /^enrichments reference paths not in the worksheet: projects/],
    [{'projects/a/old-one.md': {...valid, summary: 'short'}}, /summary must be a string/],
    [{'projects/a/old-one.md': {...valid, key_concepts: []}}, /key_concepts must be/],
    [{'projects/a/old-one.md': {...valid, complexity: 'dense'}}, /complexity must be one of/],
    [{'projects/a/old-one.md': {...valid, related_proposed: [1]}}, /related_proposed must be/],
    [
      {'projects/a/old-one.md': {...valid, edge_classifications: {'[[elsewhere]]': 'cites'}}},
      /\[\[elsewhere\]\] is not a body wikilink of this note — nothing written$/
    ],
    [
      {'projects/a/old-one.md': {...valid, edge_classifications: {'[[projects/a/two]]': 'kin'}}},
      /edge type "kin" invalid/
    ],
    [
      {'projects/a/old-one.md': holds},
      /: summaryHolds cannot answer it: it has no currentAgent \(only --stale and --refresh items have one\); write the summary as the enrichment — nothing written$/
    ],
    [
      {'projects/a/drifted.md': holds, 'projects/a/two.md': holds},
      /^projects\/a\/drifted\.md: summaryHolds cannot answer it: its summary was derived from an older body;/
    ],
    [{'projects/a/long.md': holds}, /cannot answer it: it was read as an outline, never whole;/],
    [{'projects/p/big/_about.md': holds}, /cannot answer it: its summary is past its bound;/],
    [{'projects/a/bare.md': holds}, /cannot answer it: it has no summary to confirm;/]
  ];
  try {
    for (const [enrichments, message] of cases) {
      const e = await t.rejects(
        enrich(['apply', `--worksheet=${ws}`, `--enrichments=${file('enr.json', enrichments)}`])
      );
      t.equal(e.exitCode, 3);
      t.matchString(e.message, message);
    }
    t.equal(server.requests.length, 0);
  } finally {
    await done();
  }
});

test('apply confirms a summary only once show printed every page of its item', async t => {
  const {server, enrich, lines, file, done} = await setUp();
  const short = {
    recordId: 'r1',
    filePath: 'projects/a/one.md',
    bodyHash: 'hash-r1',
    bodyWikilinks: [],
    read: 'full',
    body: 'One.\n',
    currentAgent: {summary: 'One, as it is.', derived_from_hash: 'hash-r1'}
  };
  const long = {
    recordId: 'r2',
    filePath: 'projects/a/two.md',
    bodyHash: 'hash-r2',
    bodyWikilinks: [],
    read: 'full',
    body: 'line of text\n'.repeat(2500),
    currentAgent: {summary: 'Two, at length.', derived_from_hash: 'hash-r2'}
  };
  server.routes['POST /sections/r2/summary-checked'] = {body: {ok: true}};
  const ws = file('ws.json', {mode: 'refresh', claim: null, items: [short, long]});
  const show = (...more) => enrich(['show', `--worksheet=${ws}`, ...more]);
  const apply = () =>
    enrich([
      'apply',
      `--worksheet=${ws}`,
      `--enrichments=${file('enr.json', {[long.filePath]: {summaryHolds: true}})}`
    ]);
  const refused = async (page, message) => {
    const e = await t.rejects(apply());
    t.equal(e.exitCode, 3);
    t.equal(
      e.message,
      `projects/a/two.md: summaryHolds needs every page of the item read: show --worksheet=${ws} --page=${page} — nothing written`,
      message
    );
  };
  try {
    await refused(2, 'nothing shown');
    await show();
    await refused(2, "the list and another item's page are not this one's");
    await show('--page=2');
    await refused(3, 'the first page alone names the next');
    await show('--page=3');
    lines.length = 0;
    t.equal(await apply(), 0, 'every page shown');
    t.deepEqual(JSON.parse(lines.at(-1)).confirmed, ['projects/a/two.md']);
    t.equal(server.requests.filter(r => r.path.endsWith('/summary-checked')).length, 1);
  } finally {
    await done();
  }
});

test('release gives the batch back: released, lapsed, reported, or none', async t => {
  const {w, server, enrich, lines, file, done} = await setUp();
  const ws = file('ws.json', {claim: {holder: 'h1', claimToken: 'token-1'}, items: []});
  try {
    t.equal(await enrich(['release', `--worksheet=${ws}`]), 0);
    t.deepEqual(JSON.parse(lines.at(-1)), {claim: 'released'});
    t.deepEqual(w.releases, [{holder: 'h1', claimToken: 'token-1'}]);
    t.equal(await enrich(['release', `--worksheet=${ws}`]), 0);
    t.deepEqual(JSON.parse(lines.at(-1)), {claim: 'lapsed'});

    const other = file('other.json', {claim: {holder: 'h1', claimToken: 'token-x'}, items: []});
    t.equal(await enrich(['release', `--worksheet=${other}`]), 0);
    t.deepEqual(JSON.parse(lines.at(-1)), {
      claim: {status: 409, code: 'notHolder', message: 'held by another'}
    });

    const from = server.requests.length;
    const none = file('none.json', {claim: null, items: []});
    t.equal(await enrich(['release', `--worksheet=${none}`]), 0);
    t.deepEqual(JSON.parse(lines.at(-1)), {claim: 'none'});
    t.equal(server.requests.length, from);
  } finally {
    await done();
  }
});

test('usage errors are TypeErrors before any call; no key and failed calls are not', async t => {
  const {server, enrich, lines, done} = await setUp();
  try {
    for (const argv of [
      [],
      ['nope'],
      ['prepare', '--limit=0'],
      ['prepare', '--limit=201'],
      ['prepare', '--bogus'],
      ['prepare', '--full-threshold=2'],
      ['prepare', '--refresh'],
      ['prepare', '--refresh', '--records=x.txt', '--stale'],
      ['prepare', '--outline'],
      ['apply', '--worksheet=w.json'],
      ['release'],
      ['show']
    ]) {
      await t.rejects(enrich(argv), TypeError, argv.join(' ') || '(nothing)');
    }
    const e = await t.rejects(enrich(['prepare'], {PROGRAM_CLERK_KEY: ''}));
    t.notOk(e instanceof TypeError);
    t.matchString(e.message, /^no key/);
    t.equal(server.requests.length, 0);
    t.equal(await enrich(['--help']), 0);
    t.deepEqual(lines, [USAGE]);

    server.routes['GET /system/lint'] = {
      status: 403,
      body: {code: 'forbidden', error: 'no access'}
    };
    const failed = await t.rejects(enrich(['prepare']));
    t.equal(failed.message, '403 forbidden — no access');
    t.ok(failed.cause instanceof ApiError);

    server.routes['GET /system/lint'] = {body: {coverage: {}}};
    const old = await t.rejects(enrich(['prepare']));
    t.matchString(old.message, /no coverage\.enrichment/);
    t.notOk(old instanceof TypeError);
  } finally {
    await done();
  }
});

const ENTRY = fileURLToPath(
  new URL('../plugins/program-clerk/scripts/sweep/enrich.mjs', import.meta.url)
);

const runEntry = (args, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ENTRY, ...args], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));
    child.on('error', reject);
    child.on('close', code => resolve({code, stdout, stderr}));
  });

test('the script runs as a process: exit 0, 1, 2, and 3', async t => {
  const {env, file, done} = await setUp();
  const all = {...process.env, ...env};
  try {
    let r = await runEntry(['prepare', '--holder=h1'], all);
    const path = join(sweepDir(env), 'enrich-h1.json');
    t.deepEqual(
      [r.code, r.stderr, r.stdout],
      [
        0,
        '',
        `worksheet: ${path} — 3 item(s) (missing), 6 unenriched total, 1 need a body, 1 not claimed; claimed as h1\n`
      ]
    );

    r = await runEntry(['show', `--worksheet=${path}`], {...all, PROGRAM_CLERK_KEY: ''});
    t.equal(r.code, 0);
    t.matchString(r.stdout, /^1\. projects\/a\/one\.md · read: full · /);

    r = await runEntry(['prepare', '--outline'], all);
    t.equal(r.code, 2);
    t.matchString(r.stderr, /^--outline goes with --refresh/);

    const enrichments = file('enr.json', {'projects/z/nope.md': null});
    r = await runEntry(['apply', `--worksheet=${path}`, `--enrichments=${enrichments}`], all);
    t.deepEqual([r.code, r.stdout], [3, '']);
    t.matchString(r.stderr, /not in the worksheet: projects\/z\/nope\.md/);

    r = await runEntry(['prepare'], {...all, PROGRAM_CLERK_KEY: ''});
    t.equal(r.code, 1);
    t.matchString(r.stderr, /^no key/);
  } finally {
    await done();
  }
});

test('prepare claims nothing once the account is at its live reserve', async t => {
  const {w, server, enrich, done} = await setUp();
  server.routes['GET /system/status'] = {
    body: {allowance: {liveReserve: 0.25, requests: {available: 45, capacity: 180}, writes: null}}
  };
  try {
    const e = await t.rejects(enrich(['prepare', '--holder=h1']));
    t.equal(e.exitCode, 3);
    t.matchString(e.message, /^requests 45 of 180 left, at or under the 25% this account keeps/);
    t.equal(w.claims.length, 0);
  } finally {
    await done();
  }
});

test('prepare that fails once it has its notes gives them back', async t => {
  const {w, server, enrich, file, done} = await setUp();
  server.routes['GET /sections/r1/fm'] = {status: 500, body: {code: 'internalError', error: 'out'}};
  try {
    // One note, so no other read is on its way when the server closes.
    const records = file('records.txt', 'r1\n');
    await t.rejects(
      enrich(['prepare', '--holder=h1', `--records=${records}`]),
      /^500 internalError — out/
    );
    t.equal(w.claims.length, 1);
    t.match(w.releases, [{holder: 'h1', claimToken: 'token-1'}]);
  } finally {
    await done();
  }
});

test('apply marks a summary as of the body its agent read, when the note has changed since', async t => {
  const {w, server, enrich, file, done} = await setUp();
  const written = async (now, changes = () => {}) => {
    const puts = [];
    w.notes.get('r1').bodyHash = now;
    server.routes['GET /notes/projects/a/one.md'] = {body: 'As it is.\n', headers: {etag: '"e1"'}};
    server.routes['PUT /notes/projects/a/one.md'] = ({json: put}) => {
      puts.push(put.frontmatter.agent.derived_from_hash);
      return changes(puts) ?? {body: {ok: true}};
    };
    const [one] = WORKSHEET.items;
    const ws = file('ws.json', {mode: 'missing', items: [{...one, bodyHash: 'hash-read'}]});
    const enrichments = file('enr.json', {
      [one.filePath]: {
        summary: 'What it says, at length.',
        key_concepts: ['one'],
        complexity: 'prose'
      }
    });
    t.equal(await enrich(['apply', `--worksheet=${ws}`, `--enrichments=${enrichments}`]), 0);
    return puts;
  };
  try {
    t.deepEqual(await written('hash-read'), ['auto'], 'the server stamps the body as it stands');
    t.deepEqual(await written('hash-later'), ['hash-read'], 'so it reads as stale at once');
    const during = puts => {
      if (puts.length > 1) return undefined;
      w.notes.get('r1').bodyHash = 'hash-later';
      return {status: 412, body: {code: 'preconditionFailed', error: 'the note changed'}};
    };
    t.deepEqual(await written('hash-read', during), ['auto', 'hash-read'], 'changed as it wrote');
  } finally {
    await done();
  }
});

test('a second prepare of a pass at work leases nothing and leaves its worksheet', async t => {
  const {w, env, enrich, lines, done} = await setUp();
  const file = join(sweepDir(env), 'enrich-h1.json');
  const prepare = () => enrich(['prepare', '--holder=h1']);
  try {
    // The stand-in's batch ends on a day that has passed.
    const claim = {holder: 'h1', claimToken: 'token-1'};
    await Promise.all([prepare(), prepare()]);
    t.equal(w.claims.length, 1, 'two agents started at once');
    const live = {...json(file), claim: {...claim, expiresAt: '2999-01-01T00:00:00Z'}};
    writeFileSync(file, JSON.stringify(live));
    t.equal(await prepare(), 0);
    t.deepEqual([w.claims.length, json(file)], [1, live]);
    t.ok(lines.at(-1).startsWith(`this pass is prepared already, and its worksheet is ${file}.`));
    await enrich(['release', `--worksheet=${file}`]);
    await prepare();
    t.equal(w.claims.length, 2, 'one given back is prepared anew');
  } finally {
    await done();
  }
});

test('prepare --stale reads no more of the queue than its list needs', async t => {
  const {w, enrich, calls, file, done} = await setUp();
  const row = i => ({id: `s${i}`, payload: {recordId: `x${i}`, filePath: `x/${i}.md`}});
  w.stale = [
    {id: 'a', payload: {recordId: 'r1', filePath: 'projects/a/one.md'}},
    ...Array.from({length: 299}, (_, i) => row(i))
  ];
  Object.assign(w.folder, {summary: true, stale: true});
  for (const id of ['r1', 'ra']) w.fm.set(id, {agent: {summary: 'It is.'}});
  const pages = async (...entries) => {
    const records = file('records.txt', `${entries.join('\n')}\n`);
    const out = file('ws.json', '');
    await enrich(['prepare', '--stale', `--records=${records}`, `--out=${out}`]);
    t.equal(json(out).items.length, entries.includes('no/such.md') ? 1 : entries.length);
    return calls().filter(call => call.includes('kind=agentEnrichmentStale')).length;
  };
  try {
    t.equal(await pages('projects/a/one.md', 'projects/p/log.md'), 1, 'a folder is no suggestion');
    t.equal(await pages('projects/a/one.md', 'no/such.md'), 1 + 3, 'three pages hold them all');
  } finally {
    await done();
  }
});

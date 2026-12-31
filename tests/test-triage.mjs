import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {ApiError} from '../plugins/program-clerk/scripts/lib/sweep-api.mjs';
import {USAGE, run} from '../plugins/program-clerk/scripts/lib/triage.mjs';
import {
  renderTriageIndex,
  renderTriageItem
} from '../plugins/program-clerk/scripts/lib/triage-view.mjs';
import {
  reportPathFor,
  worksheetPathFor
} from '../plugins/program-clerk/scripts/lib/sweep-files.mjs';
import {fakeServer, removeAll, scratch} from './helpers.mjs';
import {suggestionRoutes} from './suggestions.mjs';

const SESSION = '0123abcd-4567-89ef-0123-456789abcdef';

const setUp = async (rows = [], routes = {}) => {
  const dir = scratch();
  const store = new Map(rows.map(r => [r.id, {claimedBy: null, token: null, ...r}]));
  const server = await fakeServer({
    'GET /system/status': {body: {ok: true, allowance: null}},
    ...suggestionRoutes(store),
    ...routes
  });
  const env = {
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    CLAUDE_CODE_SESSION_ID: SESSION,
    XDG_CACHE_HOME: join(dir, 'cache'),
    XDG_STATE_HOME: join(dir, 'state')
  };
  const lines = [];
  const warnings = [];
  const triage = (argv, extra = {}) =>
    run(argv, {
      env: {...env, ...extra},
      out: line => lines.push(line),
      warn: line => warnings.push(line)
    });
  // A claim that lapsed, and one taken by another claim, possibly under the same holder name.
  const lapse = id =>
    Object.assign(store.get(id), {status: 'pending', claimedBy: null, token: null});
  const take = (id, holder) =>
    Object.assign(store.get(id), {status: 'claimed', claimedBy: holder, token: randomUUID()});
  const asked = () => server.requests.filter(({path}) => path !== '/system/status');
  const calls = (from = 0) =>
    asked()
      .slice(from)
      .map(r => `${r.method} ${r.url}`);
  const done = async () => {
    await server.close();
    removeAll(dir);
  };
  return {dir, env, store, server, triage, lines, warnings, lapse, take, asked, calls, done};
};

const record = (path, title) => ({filePath: path, title, type: 'note', status: 'active'});

const TAG_ROWS = [
  {
    id: 's1',
    kind: 'tagSuggestion',
    status: 'pending',
    payload: {
      tag: 'testing',
      recordId: 'r1',
      filePath: 'projects/a/old.md',
      evidence: {source: 'vector', asserted: false}
    },
    context: {
      records: {r1: record('projects/a/new.md', 'A')},
      tag: {inTaxonomy: true, canonical: 'testing', description: 'Tests.'}
    }
  },
  {
    id: 's2',
    kind: 'tagSuggestion',
    status: 'pending',
    payload: {tag: 'testing', recordId: 'r2', filePath: 'projects/b/b.md'},
    context: {records: {r2: record('projects/b/b.md', 'B')}, tag: {inTaxonomy: true}}
  },
  {
    id: 's3',
    kind: 'tagSuggestion',
    status: 'pending',
    payload: {tag: 'other', recordId: 'r3', filePath: 'projects/c/c.md'},
    context: {records: {r3: record('projects/c/c.md', 'C')}, tag: {inTaxonomy: true}}
  },
  {id: 'n1', kind: 'newTag', status: 'rejected', payload: {tag: 'testing', recordId: 'r9'}},
  {id: 'n2', kind: 'newTag', status: 'pending', payload: {tag: 'other', recordId: 'r8'}}
];

const EDGE_ROWS = [
  {
    id: 'e1',
    kind: 'edgeType',
    status: 'pending',
    payload: {
      fromRecord: 'r1',
      toRecord: 'r2',
      fromPath: 'projects/a/x.md',
      toPath: 'projects/b/decisions.md',
      context: 'as [[projects/b/decisions]] says',
      evidence: {source: 'structural', asserted: true}
    },
    context: {
      records: {r1: record('projects/a/x.md', 'X'), r2: record('projects/b/decisions.md', 'D')}
    }
  },
  {
    id: 'e2',
    kind: 'edgeType',
    status: 'pending',
    payload: {
      fromRecord: 'r1',
      toRecord: 'r3',
      fromPath: 'projects/a/x.md',
      toPath: 'projects/c/queue.md',
      context: 'see [[projects/c/queue]]'
    },
    context: {records: {r1: record('projects/a/x.md', 'X')}}
  }
];

// An earlier entry with the target's basename must not shadow the exact one after it.
const EDGE_FM = {
  'GET /sections/r1/fm': {
    body: {
      frontmatter: {
        agent: {
          edge_classifications: {
            '[[projects/z/decisions]]': 'cites',
            '[[projects/b/decisions]]': 'derived-from',
            '[[projects/y/queue]]': 'revises'
          }
        }
      }
    }
  }
};

test('prepare without a claim prints the worksheet, each prior read from the source note', async t => {
  const {triage, lines, calls, done, asked} = await setUp(EDGE_ROWS, EDGE_FM);
  try {
    t.equal(await triage(['prepare', 'edgeType', '--limit=2']), 0);
    t.deepEqual(calls(), [
      'GET /suggestions?kind=edgeType&status=pending&limit=2&expand=context',
      'GET /sections/r1/fm?fields=-body'
    ]);
    t.equal(asked()[0].auth, 'Bearer test-key');
    t.matchString(asked()[0].agent, /^program-clerk-plugin\//);
    t.equal(lines.length, 1);
    const worksheet = JSON.parse(lines[0]);
    t.match(worksheet, {
      kind: 'edgeType',
      claimed: false,
      holder: null,
      claimToken: null,
      totalPending: 2
    });
    const [e1, e2] = worksheet.items;
    t.deepEqual([e1.id, e2.id, worksheet.items.length], ['e1', 'e2', 2]);
    t.equal(e1.prior, 'derived-from', 'the exact path wins over an earlier basename');
    t.equal(e2.prior, 'revises', 'a basename one entry has stands in');
    t.equal(e1.snippet, 'as [[projects/b/decisions]] says');
    t.notOk('pathMoved' in e1.from, 'a path that did not move leaves no mark');
    t.match(e2.to, {recordId: 'r3', recordMissing: true});
    t.deepEqual(e1.evidence, {source: 'structural', asserted: true});
    t.deepEqual(
      e2.evidence,
      {source: 'agent', asserted: false},
      'a row with no evidence reads as an agent judgment, unasserted'
    );
  } finally {
    await done();
  }
});

test('prepare with a claim writes the worksheet to the holder file, with companions', async t => {
  const {env, store, triage, lines, calls, done, asked} = await setUp(TAG_ROWS);
  try {
    t.equal(
      await triage([
        'prepare',
        'tagSuggestion',
        '--claim',
        '--holder=h1',
        '--ttl=600',
        '--limit=5'
      ]),
      0
    );
    t.deepEqual(calls(), [
      'POST /suggestions/claim?expand=context',
      'GET /suggestions?kind=newTag&status=rejected&limit=100&offset=0',
      'GET /suggestions?kind=newTag&status=pending&limit=100&offset=0'
    ]);
    t.deepEqual(asked()[0].json, {
      kind: 'tagSuggestion',
      holder: 'h1',
      limit: 5,
      ttlSeconds: 600
    });
    const file = worksheetPathFor('h1', env);
    t.deepEqual(lines, [`worksheet: ${file} — 3 item(s), 3 pending total, claimed by h1`]);
    if (process.platform !== 'win32') t.equal(statSync(dirname(file)).mode & 0o777, 0o700);
    const worksheet = JSON.parse(readFileSync(file, 'utf8'));
    t.match(worksheet, {
      kind: 'tagSuggestion',
      claimed: true,
      holder: 'h1',
      claimToken: store.get('s1').token,
      totalPending: 3
    });
    t.deepEqual(
      worksheet.items.map(({id}) => id),
      ['s1', 's2', 's3']
    );
    const [s1, , s3] = worksheet.items;
    t.match(s1, {
      tag: 'testing',
      inTaxonomy: true,
      canonical: 'testing',
      tagDescription: 'Tests.',
      companionVerdict: 'rejected',
      record: {pathMoved: {from: 'projects/a/old.md', to: 'projects/a/new.md'}}
    });
    t.deepEqual(
      s1.companionNewTags.map(c => [c.status, c.suggestionId]),
      [['rejected', 'n1']]
    );
    t.equal(s3.companionVerdict, 'pending');
  } finally {
    await done();
  }
});

test('prepare newTag: the server lookup ranks neighbours; without it, prefix windows', async t => {
  const NEW_TAG = [
    {
      id: 't1',
      kind: 'newTag',
      status: 'pending',
      payload: {tag: 'contract', recordId: 'r1', filePath: 'a.md'},
      context: {records: {r1: record('a.md', 'A')}, tag: null}
    }
  ];
  const TAGS = [
    {tag: 'context', recordCount: 60},
    {tag: 'contracts', recordCount: 2}
  ];
  const {server, triage, lines, calls, done, asked} = await setUp(NEW_TAG, {
    'GET /tags': ({url}) => {
      const prefix = url.searchParams.get('prefix');
      const items = TAGS.filter(x => x.tag.startsWith(prefix));
      return {body: {items, total: items.length}};
    }
  });
  try {
    await triage(['prepare', 'newTag']);
    t.deepEqual(calls(1), ['POST /tags/nearest', 'GET /tags?prefix=con&limit=100']);
    let [group] = JSON.parse(lines[0]).items;
    t.match(group, {tag: 'contract', count: 1, neighborWindows: [{prefix: 'con', total: 2}]});
    t.equal(group.neighbors[0].tag, 'contracts');
    t.equal(group.records[0].suggestionId, 't1');

    server.routes['POST /tags/nearest'] = {
      body: {queries: [{exact: null, items: [...TAGS].reverse()}]}
    };
    const from = asked().length;
    await triage(['prepare', 'newTag']);
    t.deepEqual(calls(from + 1), ['POST /tags/nearest']);
    t.deepEqual(asked()[from + 1].json, {tags: ['contract'], k: 10});
    [group] = JSON.parse(lines[1]).items;
    t.deepEqual(group.neighborSource, {route: '/tags/nearest', k: 10});
    t.deepEqual(
      group.neighbors.map(n => n.tag),
      ['contracts', 'context'],
      "the server's order"
    );
  } finally {
    await done();
  }
});

test("prepare duplicate with --scan: the scan line on stderr, each note's head", async t => {
  const DUP = [
    {
      id: 'd1',
      kind: 'duplicate',
      status: 'pending',
      payload: {aRecord: 'r1', bRecord: 'r2', aPath: 'a.md', bPath: 'b.md', distance: 0.05},
      context: {records: {r1: record('a.md', 'A'), r2: record('b2.md', 'B')}}
    }
  ];
  const {triage, lines, warnings, calls, server, done} = await setUp(DUP, {
    'POST /maintenance/find-duplicates': {body: {filed: 1}},
    'GET /notes/a.md': {body: '---\ntitle: A\n---\nBody of A.\r\nSecond line.\n'}
  });
  try {
    await triage(['prepare', 'duplicate', '--scan=0.2']);
    t.equal(calls()[0], 'POST /maintenance/find-duplicates?maxDistance=0.2');
    t.deepEqual(warnings, ['scan: {"filed":1}']);
    const [item] = JSON.parse(lines[0]).items;
    t.equal(item.a.bodyHead, 'Body of A.\nSecond line.\n');
    t.deepEqual(item.b.pathMoved, {from: 'b.md', to: 'b2.md'});
    t.matchString(item.b.bodyHead, /^<unreadable: 404 /);

    server.routes['POST /maintenance/find-duplicates'] = {body: '  '};
    await t.rejects(
      triage(['prepare', 'duplicate', '--scan']),
      /no answer on POST \/maintenance\/find-duplicates/,
      'a scan that failed partway is said, and nothing is prepared from it'
    );
  } finally {
    await done();
  }
});

test('show: the list, then the items whole, a page a call, with no key and no call', async t => {
  const {dir, triage, lines, done, asked} = await setUp();
  const head = 'line of the body\n'.repeat(2000);
  const note = (id, path, extra = {}) => ({recordId: id, filePath: path, title: id, ...extra});
  const items = [
    {
      id: 'd1',
      distance: 0.04,
      evidence: {source: 'vector', asserted: false},
      a: note('r1', 'a.md', {summary: 'A, in full.', bodyHead: head}),
      b: note('r2', 'b.md', {bodyHead: 'B.\n'})
    },
    {
      id: 'd2',
      distance: 0.1,
      evidence: {source: 'vector', asserted: false},
      a: note('r3', 'c.md'),
      b: note('r4', 'd.md')
    }
  ];
  const ws = join(dir, 'ws.json');
  writeFileSync(ws, JSON.stringify({kind: 'duplicate', items}));
  const noKey = {PROGRAM_CLERK_KEY: '', PROGRAM_CLERK_URL: ''};
  try {
    t.equal(await triage(['show', `--worksheet=${ws}`], noKey), 0);
    t.deepEqual(lines, [
      '1. d1 · a.md ~ b.md · distance 0.04 · vector, unasserted\n2. d2 · c.md ~ d.md · distance 0.1 · vector, unasserted',
      `--- page 1 of 3; the next, in a call of its own: show --worksheet=${ws} --page=2 ---`
    ]);

    const whole = renderTriageItem('duplicate', items[0], 1, 2);
    t.ok(whole.startsWith('item 1 of 2: d1\nevidence: vector, unasserted\n'));
    t.ok(whole.includes(`--- a: the body's opening ---\n${head}`), 'a note opening as text, whole');
    t.ok(whole.includes('"summary": "A, in full."'));
    const next = whole.lastIndexOf('\n', 24000 - 1) + 1;
    lines.length = 0;
    t.equal(await triage(['show', `--worksheet=${ws}`, '--page=2'], noKey), 0);
    t.equal(lines[0], whole.slice(0, next));

    lines.length = 0;
    t.equal(await triage(['show', `--worksheet=${ws}`, '--page=3'], noKey), 0);
    t.equal(
      lines.join('\n'),
      [
        '--- item 1, continued ---',
        whole.slice(next),
        renderTriageItem('duplicate', items[1], 2, 2),
        '--- page 3 of 3, the last ---'
      ].join('\n')
    );

    await t.rejects(triage(['show', `--worksheet=${ws}`, '--page=4'], noKey), TypeError);
    t.equal(asked().length, 0);
  } finally {
    await done();
  }
});

test('renderTriageIndex: a line an item, by what each kind is about', t => {
  const evidence = {source: 'structural', asserted: true};
  t.equal(
    renderTriageIndex({kind: 'newTag', items: [{tag: 'testing', count: 2, evidence}]}),
    '1. testing · 2 notes · structural, asserted'
  );
  t.equal(
    renderTriageIndex({
      kind: 'tagSuggestion',
      items: [{id: 's1', tag: 'testing', record: {recordId: 'r1', filePath: 'a.md'}, evidence}]
    }),
    '1. s1 · testing on a.md · structural, asserted'
  );
  t.equal(
    renderTriageIndex({
      kind: 'edgeType',
      items: [{id: 'e1', from: {recordId: 'r1'}, toPath: 'b.md', evidence}]
    }),
    '1. e1 · r1 → b.md · structural, asserted'
  );
});

const decide = (dir, decisions) => {
  const file = join(dir, 'decisions.json');
  writeFileSync(file, JSON.stringify(decisions));
  return file;
};

const claimed = async (setup, holder = 'h1') => {
  await setup.triage(['prepare', 'tagSuggestion', '--claim', `--holder=${holder}`]);
  return worksheetPathFor(holder, setup.env);
};

test('resolve sends the batch with the claim token, reopens the skips, and writes the report', async t => {
  const setup = await setUp(TAG_ROWS);
  const {dir, env, store, triage, lines, calls, done, asked} = setup;
  try {
    const worksheet = await claimed(setup);
    const token = store.get('s1').token;
    const decisions = decide(dir, {s1: 'accept', s2: 'reject', s3: 'defer'});
    const from = asked().length;
    const started = new Date().toISOString();
    t.equal(
      await triage([
        'resolve',
        'tagSuggestion',
        `--worksheet=${worksheet}`,
        `--decisions=${decisions}`
      ]),
      0
    );
    t.notOk(existsSync(decisions), 'the decisions served, and under the temp folder they go');
    t.deepEqual(calls(from), ['POST /suggestions/resolve-batch', 'POST /suggestions/s3/reopen']);
    t.deepEqual(asked()[from].json, {
      resolvedBy: 'h1',
      claimToken: token,
      items: [
        {id: 's1', decision: 'accept'},
        {id: 's2', decision: 'reject'}
      ]
    });
    t.deepEqual(asked()[from + 1].json, {claimToken: token});
    t.deepEqual(
      ['s1', 's2', 's3'].map(id => store.get(id).status),
      ['accepted', 'rejected', 'pending']
    );
    const report = JSON.parse(lines.at(-1));
    t.match(report, {
      kind: 'tagSuggestion',
      resolvedBy: 'h1',
      accepted: 1,
      rejected: 1,
      skipped: 1,
      reopened: ['s3'],
      failures: [],
      reportFile: reportPathFor('h1', env)
    });
    t.ok(report.resolvedAt >= started, 'resolvedAt is this run');
    t.deepEqual(
      report.tagsAdded,
      [{tag: 'testing', record: 'projects/a/new.md'}],
      'the change by name, for the report of a sweep'
    );
    t.deepEqual(
      report.evidence,
      [
        {source: 'vector', asserted: false, judged: 1, skipped: 0},
        {source: 'agent', asserted: false, judged: 1, skipped: 1}
      ],
      'what the pass judged and what it left, by how each finding was made'
    );
    t.deepEqual(JSON.parse(readFileSync(reportPathFor('h1', env), 'utf8')), report);
  } finally {
    await done();
  }
});

test('a second prepare under a holder whose pass ended answers with its report, and changes nothing', async t => {
  const setup = await setUp(TAG_ROWS);
  const {dir, env, triage, lines, calls, done} = setup;
  try {
    const worksheet = await claimed(setup);
    const decisions = decide(dir, {s1: 'accept', s2: 'reject', s3: 'defer'});
    const resolve = ['resolve', 'tagSuggestion', `--worksheet=${worksheet}`];
    await triage([...resolve, `--decisions=${decisions}`]);
    const kept = [worksheet, reportPathFor('h1', env)].map(path => readFileSync(path, 'utf8'));
    const from = calls().length;
    lines.length = 0;
    t.equal(await triage(['prepare', 'tagSuggestion', '--claim', '--holder=h1']), 0);
    t.deepEqual(calls(from), [], 'it claims nothing');
    t.matchString(lines.join('\n'), /^this pass has ended, .*run nothing more\.\r?\n\{/);
    t.ok(lines.join('\n').includes(kept[1].trim()), 'the report, for the agent to reply with');
    t.deepEqual(
      [worksheet, reportPathFor('h1', env)].map(path => readFileSync(path, 'utf8')),
      kept,
      "the worksheet and the sweep's record of the pass stand"
    );

    // An agent told so has judged the old worksheet again all the same.
    lines.length = 0;
    const others = decide(dir, {s1: 'reject', s2: 'accept'});
    t.equal(await triage([...resolve, `--decisions=${others}`]), 0);
    t.deepEqual(calls(from), [], 'and resolves nothing');
    t.equal(readFileSync(reportPathFor('h1', env), 'utf8'), kept[1]);
    t.matchString(lines.join('\n'), /^this pass has ended, /);

    await triage(['prepare', 'tagSuggestion', '--claim', '--holder=h2']);
    t.ok(calls(from).length > 0, 'another holder is another pass');
  } finally {
    await done();
  }
});

test('the report names each link a pass typed, and none it left as it was', async t => {
  const setup = await setUp(EDGE_ROWS);
  const {dir, triage, lines, done} = setup;
  try {
    const out = join(dir, 'ws.json');
    await triage(['prepare', 'edgeType', `--out=${out}`]);
    const decisions = decide(dir, {e1: 'derived-from', e2: 'cites'});
    t.equal(
      await triage(['resolve', 'edgeType', `--worksheet=${out}`, `--decisions=${decisions}`]),
      0
    );
    t.deepEqual(JSON.parse(lines.at(-1)).linksTyped, [
      {from: 'projects/a/x.md', to: 'projects/b/decisions.md', edgeType: 'derived-from'}
    ]);
  } finally {
    await done();
  }
});

test('a claim that lapsed before resolve: the batch lands, and a skip reads as released', async t => {
  const setup = await setUp(TAG_ROWS);
  const {dir, triage, lines, lapse, store, done} = setup;
  try {
    const worksheet = await claimed(setup);
    for (const id of ['s1', 's2', 's3']) lapse(id);
    const decisions = decide(dir, {s1: 'accept', s2: 'reject', s3: null});
    t.equal(
      await triage([
        'resolve',
        'tagSuggestion',
        `--worksheet=${worksheet}`,
        `--decisions=${decisions}`
      ]),
      0
    );
    const report = JSON.parse(lines.at(-1));
    t.match(report, {accepted: 1, rejected: 1, reopened: ['s3'], failures: []});
    t.equal(store.get('s3').status, 'pending');
  } finally {
    await done();
  }
});

test('a claim taken before resolve: its items fail, the report is still written, exit 1', async t => {
  const setup = await setUp(TAG_ROWS);
  const {dir, env, triage, lines, take, store, done} = setup;
  try {
    const worksheet = await claimed(setup);
    take('s1', 'other');
    take('s3', 'h1');
    const decisions = decide(dir, {s1: 'accept', s2: 'reject', s3: 'skip'});
    t.equal(
      await triage([
        'resolve',
        'tagSuggestion',
        `--worksheet=${worksheet}`,
        `--decisions=${decisions}`
      ]),
      1
    );
    const report = JSON.parse(lines.at(-1));
    t.match(report, {accepted: 0, rejected: 1, skipped: 1, reopened: []});
    t.deepEqual(report.tagsAdded, [], 'no change that was refused');
    t.deepEqual(
      report.failures.map(f => [f.where, f.status, f.code]),
      [
        ['resolve:s1', 200, 'claimedByOther'],
        ['reopen:s3', 409, 'claimedByOther']
      ]
    );
    t.deepEqual(
      ['s1', 's3'].map(id => [store.get(id).status, store.get(id).claimedBy]),
      [
        ['claimed', 'other'],
        ['claimed', 'h1']
      ],
      "the other claims' items are untouched"
    );
    t.deepEqual(JSON.parse(readFileSync(reportPathFor('h1', env), 'utf8')), report);
  } finally {
    await done();
  }
});

test('a reopen that meets a suspended account stops resolve with its line', async t => {
  const setup = await setUp(TAG_ROWS);
  const {dir, server, triage, done} = setup;
  try {
    const worksheet = await claimed(setup);
    server.routes['POST /suggestions/s3/reopen'] = {
      status: 503,
      body: {error: 'Paused.', code: 'tenantSuspended'}
    };
    const decisions = decide(dir, {s1: 'accept', s2: 'reject', s3: 'skip'});
    const argv = ['resolve', 'tagSuggestion', `--worksheet=${worksheet}`];
    const error = await triage([...argv, `--decisions=${decisions}`]).then(
      () => null,
      e => e
    );
    t.equal(
      error?.message,
      '[pc] Paused. Until the account is back, the plugin and its tools do nothing.'
    );
  } finally {
    await done();
  }
});

const NEW_TAG_ROWS = [
  ['t1', 'contract', 'r1', 'a.md'],
  ['t2', 'contract', 'r2', 'b.md'],
  ['t3', 'fresh', 'r3', 'c.md'],
  ['t4', 'dup', 'r4', 'd.md'],
  ['t5', 'junk', 'r5', 'e.md'],
  ['t6', 'later', 'r6', 'f.md']
].map(([id, tag, recordId, path]) => ({
  id,
  kind: 'newTag',
  status: 'pending',
  payload: {tag, recordId: recordId, filePath: path},
  context: {records: {[recordId]: record(path, id)}, tag: null}
}));

test('resolve newTag: a tag the taxonomy has already is accepted in the batch', async t => {
  const conflict = {status: 409, body: {code: 'conflict', error: 'already in the taxonomy'}};
  const setup = await setUp(NEW_TAG_ROWS, {
    'POST /tags/nearest': NEAREST,
    'POST /tags/taxonomy': ({json}) =>
      json.tag === 'contract' ? conflict : {body: {linked: 1, accepted: 1}},
    'POST /tags/aliases': conflict,
    'PATCH /tags/taxonomy/duplicates': {body: {}},
    'DELETE /sections/r5/tags/junk': {body: {tags: ['kept']}}
  });
  const {dir, env, store, triage, lines, calls, done, asked} = setup;
  try {
    await triage(['prepare', 'newTag', '--claim', '--holder=h2']);
    const worksheet = worksheetPathFor('h2', env);
    const token = store.get('t1').token;
    const decisions = decide(dir, {
      contract: {action: 'taxonomy'},
      fresh: {action: 'taxonomy', description: 'New.'},
      dup: {action: 'alias', canonical: 'duplicates', description: 'Broader.'},
      junk: {action: 'reject'},
      later: null
    });
    const from = asked().length;
    t.equal(
      await triage(['resolve', 'newTag', `--worksheet=${worksheet}`, `--decisions=${decisions}`]),
      0
    );
    t.deepEqual(calls(from), [
      'POST /tags/taxonomy',
      'POST /tags/taxonomy',
      'POST /tags/aliases',
      'PATCH /tags/taxonomy/duplicates',
      'DELETE /sections/r5/tags/junk',
      'POST /suggestions/resolve-batch',
      'POST /suggestions/t6/reopen'
    ]);
    const sent = asked()
      .slice(from)
      .map(r => r.json);
    t.deepEqual(sent.slice(0, 4), [
      {tag: 'contract'},
      {tag: 'fresh', description: 'New.'},
      {alias: 'dup', canonical: 'duplicates'},
      {description: 'Broader.'}
    ]);
    t.deepEqual(
      sent[5],
      {
        resolvedBy: 'h2',
        claimToken: token,
        items: [
          {id: 't1', decision: 'accept'},
          {id: 't2', decision: 'accept'},
          {id: 't4', decision: 'accept'},
          {id: 't5', decision: 'reject'}
        ]
      },
      "conflict on the add or the alias accepts the tag's items; the add that landed accepted its own"
    );
    t.deepEqual(sent[6], {claimToken: token});
    const report = JSON.parse(lines.at(-1));
    t.deepEqual(
      [report.accepted, report.rejected, report.skipped, report.reopened, report.failures],
      [4, 1, 1, ['t6'], []]
    );
    t.deepEqual(report.taxonomyAdded, [{tag: 'fresh', linked: 1, autoAccepted: 1}]);
    t.deepEqual(report.aliased, []);
    t.deepEqual(report.descriptionsUpdated, [{tag: 'duplicates', description: 'Broader.'}]);
    t.deepEqual(report.tagsStripped, [{tag: 'junk', record: 'e.md', remaining: ['kept']}]);
    t.deepEqual(
      ['t1', 't2', 't4', 't5', 't6'].map(id => store.get(id).status),
      ['accepted', 'accepted', 'accepted', 'rejected', 'pending']
    );
  } finally {
    await done();
  }
});

const pair = (id, [aId, aPath], [bId, bPath], bMissing = false) => ({
  id,
  kind: 'duplicate',
  status: 'pending',
  payload: {aRecord: aId, bRecord: bId, aPath: aPath, bPath: bPath, distance: 0.04},
  context: {
    records: {[aId]: record(aPath, aId), ...(bMissing ? {} : {[bId]: record(bPath, bId)})}
  }
});

const DUP_ROWS = [
  pair('d1', ['r1', 'n/1.md'], ['r2', 'n/2.md']),
  pair('d2', ['rA', 'n/a.md'], ['rB', 'n/b.md']),
  pair('d3', ['r3', 'n/3.md'], ['r4', 'n/4.md']),
  pair('d4', ['r5', 'n/5.md'], ['r6', 'n/6.md']),
  pair('d5', ['r7', 'n/7.md'], ['r8', 'n/8.md']),
  pair('d6', ['r9', 'n/9.md'], ['r0', 'n/0.md'], true)
];

test('resolve duplicate: related links both notes, a merge candidate is released', async t => {
  const setup = await setUp(DUP_ROWS, {
    'PATCH /sections/rA/fm': {body: {}},
    'PATCH /sections/rB/fm': {body: {}}
  });
  const {dir, env, store, triage, lines, calls, done, asked} = setup;
  try {
    await triage(['prepare', 'duplicate', '--claim', '--holder=h3']);
    const worksheet = worksheetPathFor('h3', env);
    const resolve = decisions =>
      triage([
        'resolve',
        'duplicate',
        `--worksheet=${worksheet}`,
        `--decisions=${decide(dir, decisions)}`
      ]);
    const from = asked().length;
    const e = await t.rejects(resolve({d6: 'related'}));
    t.equal(e.exitCode, 3);
    t.matchString(e.message, /related decision for d6: a record no longer exists/);
    t.equal(asked().length, from, 'nothing sent');

    t.equal(
      await resolve({
        d1: 'reject',
        d2: 'related',
        d3: 'merge-candidate',
        d4: {action: 'contradiction', note: 'They disagree.'},
        d5: 'related'
      }),
      1
    );
    t.deepEqual(calls(from), [
      'PATCH /sections/rA/fm',
      'PATCH /sections/rB/fm',
      'PATCH /sections/r7/fm',
      'PATCH /sections/r8/fm',
      'POST /suggestions/resolve-batch',
      'POST /suggestions/d3/reopen',
      'POST /suggestions/d6/reopen',
      'POST /suggestions/d5/reopen'
    ]);
    t.deepEqual(asked()[from].json, {
      ops: [{op: 'add', path: '/related', value: '[[n/b]]'}]
    });
    t.deepEqual(asked()[from + 1].json, {
      ops: [{op: 'add', path: '/related', value: '[[n/a]]'}]
    });
    t.deepEqual(
      asked()[from + 4].json.items,
      [
        {id: 'd1', decision: 'reject'},
        {id: 'd2', decision: 'accept'},
        {id: 'd4', decision: 'reject'}
      ],
      'd5, whose link failed, is left out of the batch'
    );
    const report = JSON.parse(lines.at(-1));
    t.deepEqual(
      [report.accepted, report.rejected, report.skipped, report.reopened],
      [1, 2, 2, ['d3', 'd6', 'd5']],
      'd5, both of whose links failed, is skipped once and released'
    );
    t.deepEqual(
      report.failures.map(f => [f.where, f.status, f.code]),
      [
        ['related:d5', 404, 'routeNotFound'],
        ['related:d5', 404, 'routeNotFound']
      ]
    );
    t.deepEqual(report.mergeCandidates, [{id: 'd3', a: 'n/3.md', b: 'n/4.md', distance: 0.04}]);
    t.deepEqual(report.contradictions, [
      {id: 'd4', a: 'n/5.md', b: 'n/6.md', note: 'They disagree.'}
    ]);
    t.deepEqual(report.relatedAdded, [{a: 'n/a.md', b: 'n/b.md'}], 'no pair whose link failed');
    t.deepEqual(
      ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'].map(id => store.get(id).status),
      ['rejected', 'accepted', 'pending', 'rejected', 'pending', 'pending']
    );
  } finally {
    await done();
  }
});

test('decisions refused before any write: exit 3, nothing sent', async t => {
  const setup = await setUp([...TAG_ROWS, ...EDGE_ROWS], EDGE_FM);
  const {dir, server, triage, done, asked} = setup;
  try {
    const worksheet = await claimed(setup);
    const from = asked().length;
    const resolve = (kind, decisions, file = worksheet) =>
      triage(['resolve', kind, `--worksheet=${file}`, `--decisions=${decide(dir, decisions)}`]);
    let e = await t.rejects(resolve('tagSuggestion', {s1: 'accept', zz: 'reject'}));
    t.equal(e.exitCode, 3);
    t.matchString(e.message, /not in the worksheet: zz$/);
    e = await t.rejects(resolve('tagSuggestion', {s1: 'maybe'}));
    t.equal(e.exitCode, 3);
    e = await t.rejects(resolve('edgeType', {s1: 'accept'}));
    t.matchString(e.message, /worksheet is for kind tagSuggestion, not edgeType/);

    const out = join(dir, 'edges.json');
    await triage(['prepare', 'edgeType', `--out=${out}`]);
    e = await t.rejects(resolve('edgeType', {e1: 'cousin-of'}, out));
    t.matchString(e.message, /unknown edge decision "cousin-of"/);
    t.notOk(
      asked()
        .slice(from)
        .some(r => r.method !== 'GET'),
      'no write reached the server'
    );
  } finally {
    await done();
  }
});

test("release reopens what the worksheet's token still holds", async t => {
  const setup = await setUp(TAG_ROWS);
  const {store, triage, lines, lapse, take, calls, done, asked} = setup;
  try {
    await claimed(setup);
    lapse('s2');
    take('s2', 'h1');
    take('s3', 'other');
    const from = asked().length;
    t.equal(await triage(['release', 'tagSuggestion', '--holder=h1']), 0);
    t.deepEqual(
      calls(from).filter(call => call.startsWith('POST')),
      ['POST /suggestions/s1/reopen', 'POST /suggestions/s2/reopen']
    );
    t.deepEqual(lines.at(-1), 'released 1 of the 3 that h1 claimed');
    t.deepEqual(
      ['s1', 's2', 's3'].map(id => store.get(id).status),
      ['pending', 'claimed', 'claimed']
    );
    await t.rejects(triage(['release', 'tagSuggestion']), TypeError);
    const e = await t.rejects(triage(['release', 'tagSuggestion', '--holder=nobody']), TypeError);
    t.matchString(e.message, /^release: no readable worksheet at /);
  } finally {
    await done();
  }
});

test('usage errors are TypeErrors, sent before any call; no key is refused too', async t => {
  const {triage, lines, done, asked} = await setUp();
  try {
    for (const argv of [
      [],
      ['triage', 'newTag'],
      ['prepare', 'bogus'],
      ['prepare', 'newTag', '--limit=0'],
      ['prepare', 'newTag', '--limit=101'],
      ['prepare', 'newTag', '--nope'],
      ['prepare', 'newTag', '--scan'],
      ['resolve', 'newTag', '--worksheet=w.json']
    ]) {
      await t.rejects(triage(argv), TypeError, argv.join(' ') || '(nothing)');
    }
    const e = await t.rejects(triage(['prepare', 'newTag'], {PROGRAM_CLERK_KEY: ''}));
    t.notOk(e instanceof TypeError);
    t.matchString(e.message, /^no key/);
    t.equal(asked().length, 0);
    t.equal(await triage(['--help']), 0);
    t.deepEqual(lines, [USAGE]);
  } finally {
    await done();
  }
});

test('a failed call names its status and code; the ApiError rides on cause', async t => {
  const {triage, done} = await setUp([], {
    'POST /suggestions/claim': {status: 409, body: {code: 'busy', error: 'come back later'}}
  });
  try {
    const e = await t.rejects(triage(['prepare', 'newTag', '--claim']));
    t.equal(e.message, '409 busy — come back later');
    t.ok(e.cause instanceof ApiError);
    t.deepEqual([e.cause.status, e.cause.code], [409, 'busy']);
  } finally {
    await done();
  }
});

const ENTRY = fileURLToPath(
  new URL('../plugins/program-clerk/scripts/sweep/triage.mjs', import.meta.url)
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
  const setup = await setUp([...TAG_ROWS, ...EDGE_ROWS], EDGE_FM);
  const {dir, env, take, done} = setup;
  const all = {...process.env, ...env};
  try {
    let r = await runEntry(['prepare', 'edgeType'], all);
    t.deepEqual([r.code, r.stderr], [0, '']);
    t.equal(JSON.parse(r.stdout).items.length, 2);

    r = await runEntry(['prepare', 'nope'], all);
    t.equal(r.code, 2);
    t.matchString(r.stderr, /^kind must be one of /);

    const worksheet = await claimed(setup);
    r = await runEntry(
      [
        'resolve',
        'tagSuggestion',
        `--worksheet=${worksheet}`,
        `--decisions=${decide(dir, {zz: 'accept'})}`
      ],
      all
    );
    t.deepEqual([r.code, r.stdout], [3, '']);
    t.matchString(r.stderr, /not in the worksheet: zz/);

    take('s2', 'other');
    r = await runEntry(
      [
        'resolve',
        'tagSuggestion',
        `--worksheet=${worksheet}`,
        `--decisions=${decide(dir, {s1: 'accept', s2: 'accept', s3: 'accept'})}`
      ],
      all
    );
    t.equal(r.code, 1);
    t.match(JSON.parse(r.stdout), {accepted: 2, failures: [{where: 'resolve:s2'}]});
  } finally {
    await done();
  }
});

test('prepare claims nothing once the account is at its live reserve', async t => {
  const {server, store, triage, done} = await setUp(TAG_ROWS);
  server.routes['GET /system/status'] = {
    body: {allowance: {liveReserve: 0.25, requests: {available: 45, capacity: 180}, writes: null}}
  };
  try {
    const e = await t.rejects(triage(['prepare', 'tagSuggestion', '--claim', '--holder=h1']));
    t.equal(e.exitCode, 3);
    t.matchString(e.message, /^requests 45 of 180 left, at or under the 25% this account keeps/);
    t.equal(store.get('s1').status, 'pending');
  } finally {
    await done();
  }
});

// The server's lookup, which knows no tag here: an answer for each tag it is asked about.
const NEAREST = ({json}) => ({body: {queries: json.tags.map(() => ({exact: null, items: []}))}});

const manyRows = count =>
  Array.from({length: count}, (_, i) => ({
    id: `s${i}`,
    kind: 'tagSuggestion',
    status: 'pending',
    payload: {tag: 'testing', recordId: `r${i}`, filePath: `n/${i}.md`},
    context: {records: {}, tag: {inTaxonomy: true}}
  }));

test('release gives back its own claim however many others hold, and undoes nothing settled', async t => {
  const setup = await setUp(manyRows(102));
  const {store, triage, lines, done} = setup;
  try {
    await triage(['prepare', 'tagSuggestion', '--claim', '--holder=other', '--limit=100']);
    await claimed(setup);
    // Its own resolve settled one before it stopped.
    Object.assign(store.get('s100'), {status: 'accepted', claimedBy: null, resolvedBy: 'h1'});
    t.equal(await triage(['release', 'tagSuggestion', '--holder=h1']), 0);
    t.equal(lines.at(-1), 'released 1 of the 2 that h1 claimed');
    t.deepEqual(
      ['s0', 's100', 's101'].map(id => store.get(id).status),
      ['claimed', 'accepted', 'pending']
    );
  } finally {
    await done();
  }
});

test('a second prepare of a pass at work claims nothing and leaves its worksheet, begun at once or later', async t => {
  const setup = await setUp(manyRows(6));
  const {env, store, triage, lines, done} = setup;
  const prepare = () => triage(['prepare', 'tagSuggestion', '--claim', '--holder=h1', '--limit=2']);
  const held = () => [...store.values()].filter(({status}) => status === 'claimed').length;
  const file = worksheetPathFor('h1', env);
  try {
    t.deepEqual(await Promise.all([prepare(), prepare()]), [0, 0]);
    t.equal(held(), 2, 'two agents started at once');
    t.ok(lines.some(line => line.startsWith('this pass is being prepared by a command')));
    const first = readFileSync(file, 'utf8');
    t.equal(await prepare(), 0);
    t.deepEqual([held(), readFileSync(file, 'utf8')], [2, first]);
    t.ok(lines.at(-1).startsWith(`this pass is prepared already, and its worksheet is ${file}.`));

    await triage(['release', 'tagSuggestion', '--holder=h1']);
    await prepare();
    t.equal(held(), 2, 'one given back is prepared anew');
    const sheet = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({...sheet, claimExpires: '2026-01-01T00:00:00Z'}));
    await prepare();
    t.equal(held(), 4, 'and one whose claim has lapsed');
  } finally {
    await done();
  }
});

test('a prepare that fails once it has its claim gives it back, and can run again', async t => {
  const setup = await setUp(NEW_TAG_ROWS, {'POST /tags/nearest': {status: 500, body: {code: 'x'}}});
  const {env, server, store, triage, done} = setup;
  // One at a time, so no other call is on its way when the server closes.
  const prepare = () => triage(['prepare', 'newTag', '--claim', '--holder=h1', '--limit=1']);
  try {
    await t.rejects(prepare(), /^500 x/);
    t.notOk([...store.values()].some(({status}) => status === 'claimed'));
    t.notOk(existsSync(worksheetPathFor('h1', env)));
    server.routes['POST /tags/nearest'] = NEAREST;
    t.equal(await prepare(), 0);
  } finally {
    await done();
  }
});

test('a pass that finds nothing to claim still leaves its report', async t => {
  const {dir, env, triage, done} = await setUp([]);
  try {
    await triage(['prepare', 'tagSuggestion', '--claim', '--holder=h1']);
    const argv = ['resolve', 'tagSuggestion', `--worksheet=${worksheetPathFor('h1', env)}`];
    const e = await t.rejects(triage([...argv, `--decisions=${decide(dir, null)}`]));
    t.deepEqual([e.exitCode, e.message], [3, 'the decisions file holds no map']);
    t.equal(await triage([...argv, `--decisions=${decide(dir, {})}`]), 0);
    t.match(JSON.parse(readFileSync(reportPathFor('h1', env), 'utf8')), {
      accepted: 0,
      failures: []
    });
  } finally {
    await done();
  }
});

test('a tag operation that fails gives its suggestions back; one whose tag landed keeps them settled', async t => {
  const nearest = NEAREST;
  const setup = await setUp(NEW_TAG_ROWS, {
    'POST /tags/nearest': nearest,
    'POST /tags/aliases': ({json}) => {
      if (json.canonical === 'nope') return {status: 404, body: {code: 'notFound', error: 'none'}};
      for (const row of setup.store.values())
        if (row.payload.tag === json.alias)
          Object.assign(row, {status: 'accepted', claimedBy: null});
      return {body: {linked: 1, accepted: 1}};
    },
    'PATCH /tags/taxonomy/contracts': {status: 500, body: {code: 'internalError', error: 'out'}}
  });
  const {dir, env, store, triage, lines, done} = setup;
  const statusOf = tag =>
    [...store.values()].filter(({payload}) => payload.tag === tag).map(({status}) => status);
  try {
    await triage(['prepare', 'newTag', '--claim', '--holder=h1']);
    const decisions = decide(dir, {
      dup: {action: 'alias', canonical: 'nope'},
      contract: {action: 'alias', canonical: 'contracts', description: 'Deals.'}
    });
    const argv = ['resolve', 'newTag', `--worksheet=${worksheetPathFor('h1', env)}`];
    t.equal(await triage([...argv, `--decisions=${decisions}`]), 1);
    const report = JSON.parse(lines.at(-1));
    t.deepEqual(report.failures.map(({where}) => where).toSorted(), [
      'alias:contract',
      'alias:dup'
    ]);
    t.deepEqual([...new Set(statusOf('dup'))], ['pending']);
    t.deepEqual([...new Set(statusOf('contract'))], ['accepted']);
    t.ok(
      [...store.values()].every(({status}) => status !== 'claimed'),
      'nothing is left held'
    );
  } finally {
    await done();
  }
});

test('a tag named decisions is judged like any other', async t => {
  const [first] = NEW_TAG_ROWS;
  const row = {...first, payload: {...first.payload, tag: 'decisions'}};
  const setup = await setUp([row], {
    'POST /tags/nearest': NEAREST,
    [`DELETE /sections/${row.payload.recordId}/tags/decisions`]: {body: {tags: []}}
  });
  const {dir, env, store, triage, done} = setup;
  try {
    await triage(['prepare', 'newTag', '--claim', '--holder=h1']);
    const argv = ['resolve', 'newTag', `--worksheet=${worksheetPathFor('h1', env)}`];
    const file = decide(dir, {decisions: {action: 'reject'}});
    t.equal(await triage([...argv, `--decisions=${file}`]), 0);
    t.equal(store.get(row.id).status, 'rejected');
  } finally {
    await done();
  }
});

test('the report of a pass keeps each change by name, whatever failed or was cut short', async t => {
  const added = [{tag: 'testing', record: 'projects/a/new.md'}];
  const start = async () => {
    const setup = await setUp(TAG_ROWS);
    const worksheet = await claimed(setup);
    const argv = ['resolve', 'tagSuggestion', `--worksheet=${worksheet}`];
    const resolve = decisions =>
      setup.triage([...argv, `--decisions=${decide(setup.dir, decisions)}`]);
    const report = () => JSON.parse(readFileSync(reportPathFor('h1', setup.env), 'utf8'));
    return {...setup, resolve, report};
  };

  const failed = await start();
  try {
    failed.take('s2', 'other');
    t.equal(await failed.resolve({s1: 'accept', s2: 'reject'}), 1);
    const first = failed.report();
    t.match(first, {accepted: 1, tagsAdded: added});
    const from = failed.calls().length;
    t.equal(await failed.resolve({s1: 'accept', s2: 'reject'}), 0);
    t.deepEqual(
      [failed.calls(from), failed.report()],
      [[], first],
      'run again, it answers with it'
    );
  } finally {
    await failed.done();
  }

  const lost = await start();
  try {
    const settle = lost.server.routes['POST /suggestions/resolve-batch'];
    const out = {status: 500, body: {code: 'internalError', error: 'the answer was lost'}};
    lost.server.routes['POST /suggestions/resolve-batch'] = request => {
      // Of three, two land before the server fails.
      settle({json: {...request.json, items: request.json.items.slice(0, 2)}});
      return out;
    };
    t.equal(await lost.resolve({s1: 'accept', s2: 'reject', s3: 'accept'}), 1);
    t.match(lost.report(), {accepted: 1, rejected: 1, tagsAdded: added, reopened: ['s3']});
    t.equal(lost.store.get('s3').status, 'pending', 'and the third goes back to the queue');
  } finally {
    await lost.done();
  }

  const cut = await start();
  try {
    const reopen = cut.server.routes['POST /suggestions/s3/reopen'];
    cut.server.routes['POST /suggestions/s3/reopen'] = {
      status: 503,
      body: {error: 'Paused.', code: 'tenantSuspended'}
    };
    await t.rejects(cut.resolve({s1: 'accept', s2: 'reject', s3: 'skip'}));
    cut.server.routes['POST /suggestions/s3/reopen'] = reopen;
    t.equal(await cut.resolve({s1: 'accept', s2: 'reject', s3: 'skip'}), 0, 'with no report yet');
    t.match(cut.report(), {
      ...{accepted: 1, rejected: 1, skipped: 1, reopened: ['s3']},
      ...{tagsAdded: added, failures: []}
    });
  } finally {
    await cut.done();
  }
});

test('the lookup of new tags takes them in one call, or fifty in each', async t => {
  const rows = Array.from({length: 60}, (_, i) => ({
    id: `n${String(i).padStart(2, '0')}`,
    kind: 'newTag',
    status: 'pending',
    payload: {tag: `tag-${i}`, recordId: `r${i}`, filePath: `n/${i}.md`},
    context: {records: {}}
  }));
  const {triage, lines, calls, asked, done} = await setUp(rows, {
    'POST /tags/nearest': ({json}) => ({
      body: {queries: json.tags.map(tag => ({exact: `is-${tag}`, items: []}))}
    })
  });
  try {
    await triage(['prepare', 'newTag', '--limit=100']);
    const lookups = asked().filter(({path}) => path === '/tags/nearest');
    t.deepEqual(
      lookups.map(({json}) => json.tags.length).toSorted((a, b) => b - a),
      [50, 10]
    );
    t.equal(calls().length, 3);
    const {items} = JSON.parse(lines[0]);
    t.ok(items.length === 60 && items.every(({tag, exact}) => exact === `is-${tag}`));
  } finally {
    await done();
  }
});

test('the skips go back to the queue a few at a time, and are reported in order', async t => {
  const setup = await setUp(manyRows(20));
  const {dir, server, env, triage, lines, done} = setup;
  let atOnce = 0;
  let most = 0;
  for (let i = 0; i < 20; ++i) {
    const reopen = server.routes[`POST /suggestions/s${i}/reopen`];
    server.routes[`POST /suggestions/s${i}/reopen`] = async request => {
      most = Math.max(most, ++atOnce);
      await new Promise(resolve => setTimeout(resolve, 5));
      --atOnce;
      return reopen(request);
    };
  }
  try {
    await claimed(setup);
    const argv = ['resolve', 'tagSuggestion', `--worksheet=${worksheetPathFor('h1', env)}`];
    t.equal(await triage([...argv, `--decisions=${decide(dir, {})}`]), 0);
    t.deepEqual(
      JSON.parse(lines.at(-1)).reopened,
      Array.from({length: 20}, (_, i) => `s${i}`)
    );
    t.equal(most, 6);
  } finally {
    await done();
  }
});

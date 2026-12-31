import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import {hostname, tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {ALL_KINDS, optionsOf, run} from '../plugins/program-clerk/scripts/lib/sweep.mjs';
import {reportPathFor, sweepDir} from '../plugins/program-clerk/scripts/lib/sweep-files.mjs';
import {startOf} from '../plugins/program-clerk/scripts/lib/sweep-prompts.mjs';
import {fakeServer, makeRepo, NO_HOME, removeAll, runHook, scratch} from './helpers.mjs';

const SESSION = '5eed5eed-0000-4000-8000-000000000001';

const writesLong = async (api, file) => {
  const {writeJson} = await import(api);
  writeJson(file, {failures: Array.from({length: 500}, () => 'conflict')});
};

test(
  'a file of a sweep is replaced whole or not at all',
  {skip: process.platform === 'win32'},
  t => {
    const dir = scratch();
    const file = join(dir, 'report.json');
    const api = new URL('../plugins/program-clerk/scripts/lib/sweep-api.mjs', import.meta.url).href;
    const code = `(${writesLong})(${JSON.stringify(api)}, ${JSON.stringify(file)})`;
    // No file past a kilobyte, as on a disk that fills up.
    const limited = limit => {
      const {status, signal} = spawnSync('bash', [
        ...['-c', `ulimit -c 0; ${limit}exec "$0" -e "$1"`],
        ...[process.execPath, code]
      ]);
      return signal ?? status;
    };
    try {
      writeFileSync(file, '{"failures": []}');
      t.notEqual(limited('ulimit -f 1; '), 0, 'the write fails');
      t.equal(readFileSync(file, 'utf8'), '{"failures": []}', 'and the old text stands');
      t.equal(limited(''), 0);
      t.equal(JSON.parse(readFileSync(file, 'utf8')).failures.length, 500);
    } finally {
      removeAll(dir);
    }
  }
);

// The test sets the counts: `by` the suggestion kinds, `unenriched` and `folders` the lint's.
const setUp = async () => {
  const dir = scratch();
  const world = {
    by: {},
    unenriched: 0,
    backfill: [],
    oversized: 0,
    oversizedIds: [],
    folders: [],
    pending: {},
    failing: false,
    summaries: {},
    written: {},
    allowance: null
  };
  const server = await fakeServer({
    'GET /system/lint': () => ({
      body: {
        ok: !world.failing,
        totalIssues: world.failing ? 1 : 0,
        coverage: {
          enrichment: {
            unenriched: world.unenriched,
            unenrichedRecords: world.backfill,
            // The server judges a summary stale only where there is one.
            folders: world.folders.map(folder => ({summary: true, ...folder}))
          }
        },
        checks: {
          oversizedSummaries: {
            count: world.oversized,
            samples: world.oversizedIds.map(id => ({id}))
          },
          broken_links: {count: world.failing ? 1 : 0, samples: world.failing ? ['a.md'] : []},
          sizeBound: {
            count: 1,
            advisory: true,
            samples: [{filePath: 'big.md', role: 'x', bytes: 9, bound: 1, remedy: 'split'}]
          }
        }
      }
    }),
    'GET /suggestions/summary': () => ({body: {byKind: world.by}}),
    'GET /system/status': () => ({body: {ok: true, allowance: world.allowance}}),
    'POST /maintenance/cleanup-lint': {body: {removed: 0}},
    'POST /maintenance/embed-pending': () =>
      world.embedFails
        ? {status: 500, body: {code: 'internalError', error: 'the embedder is out'}}
        : {body: {embedded: 0}},
    'POST /maintenance/gc-tags': {body: {tags: []}},
    'GET /sections/*': ({url}) => {
      const [, , id] = url.pathname.split('/');
      const derived_at = world.summaries[id];
      return {body: {frontmatter: derived_at ? {agent: {summary: 's', derived_at}} : {}}};
    },
    'GET /sections': ({url}) => {
      const dir = url.searchParams.get('filePrefix');
      const items = [
        ...Array.from({length: world.written[dir] ?? 0}, (_, i) => ({filePath: `${dir}${i}.md`})),
        {filePath: `${dir}_about.md`},
        {filePath: `${dir}archive/old.md`}
      ];
      return {
        body: {items: items.slice(Number(url.searchParams.get('offset'))), total: items.length}
      };
    },
    'GET /suggestions': ({url}) => {
      const items = world.pending[url.searchParams.get('kind')] ?? [];
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return {body: {items: items.slice(offset), total: items.length}};
    }
  });
  const env = {
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    CLAUDE_CODE_SESSION_ID: SESSION,
    ...NO_HOME,
    XDG_CACHE_HOME: join(dir, 'cache'),
    XDG_STATE_HOME: join(dir, 'state'),
    CLAUDE_CONFIG_DIR: join(dir, 'claude')
  };
  const sweep = async argv => {
    const lines = [];
    await run(argv, {env, cwd: dir, out: text => lines.push(text)});
    return JSON.parse(lines.join('\n'));
  };
  const done = async () => {
    await server.close();
    removeAll(dir);
  };
  return {dir, env, server, world, sweep, done};
};

test("step 0 keeps a topic's title and reads no piece back; the report's counts are the driver's", t => {
  const skill = readFileSync(
    new URL('../plugins/program-clerk/skills/sweep/SKILL.md', import.meta.url),
    'utf8'
  );
  const words = text => new RegExp(text.split(' ').join('\\s+'));
  const brief = /^ {3}The brief for each agent:([\s\S]*?)\r?\n\r?\n/m.exec(skill)?.[1] ?? '';
  t.matchString(brief, /`title`/, "a topic's title goes beside its name, or the slug replaces it");
  t.notOk(/heading with no body/.test(brief.replace(/\s+/g, ' ')), 'the closing lint finds them');
  t.matchString(brief, /`invalid_topics`/, 'a refused topic list is fixed, never worked around');
  const step = /^0\. \*\*Split and regroup,([\s\S]*?)^1\. \*\*/m.exec(skill)?.[1] ?? '';
  t.matchString(step, words('A rules note is split and regrouped like any other'), 'none is left');
  for (const note of ['projects/<project>/feedback.md', '_rules/team.md', '_rules/people/<id>.md'])
    t.ok(step.includes(`\`${note}\``), note);
  t.matchString(step, /`personOnly`/, 'what the server keeps for a person reaches them');
  const report = /^5\. \*\*Report,\*\*([\s\S]*)/m.exec(skill)?.[1] ?? '';
  t.matchString(report, words('Every count in it comes from the done report'), 'none of its own');
  t.matchString(report, /`emptyHeadings`/, 'an empty heading reaches the person');
  t.matchString(report, /`unlisted`/, 'so does what the lint counted past its samples');
  t.matchString(report, /`embedAtClose`/, 'a closing embed that failed reaches the person');
  const harnesses = ['enrich', 'triage']
    .map(name =>
      readFileSync(
        new URL(`../plugins/program-clerk/scripts/lib/${name}.mjs`, import.meta.url),
        'utf8'
      )
    )
    .join('\n');
  const named = /from `passReports`([\s\S]*?)marked `missing`/.exec(report)[1];
  for (const [, field] of named.matchAll(/`(\w+)`/g))
    t.ok(new RegExp(`\\b${field}: `).test(harnesses), `a pass's report holds ${field}`);
});

test('each agent names its tools one by one', t => {
  const plugin = new URL('../plugins/program-clerk/', import.meta.url);
  const textOf = path => readFileSync(new URL(path, plugin), 'utf8');
  const tools = {};
  for (const file of readdirSync(new URL('agents/', plugin))) {
    const [, head] = textOf(`agents/${file}`).split(/^---$/m);
    const list = /^tools:([^:]+?)(?=^\w+:|$(?![^]))/m.exec(head)[1];
    tools[file.replace('.md', '')] = list.split(',').map(name => name.trim());
  }
  t.deepEqual(Object.keys(tools).sort(), ['reflect', 'sweep', 'sweep-lead', 'sweep-tools']);
  t.deepEqual(tools.reflect, ['Read', 'Write'], 'a reader of old sessions runs nothing');
  t.deepEqual(tools.sweep, ['Bash', 'Read', 'Write']);
  t.deepEqual(tools['sweep-lead'], ['Agent', 'Bash', 'Read', 'Write'], 'it edits no note itself');
  const skill = textOf('skills/sweep/SKILL.md').split(/^---$/m)[1];
  t.matchString(skill, /^context: fork$/m, 'the sweep runs apart from the session');
  t.equal(/^agent: program-clerk:(\S+)$/m.exec(skill)[1], 'sweep-lead');
  t.notOk(
    tools['sweep-tools'].some(name => name.includes('*')),
    'a wildcard loads every schema'
  );
  const named = prefix =>
    tools['sweep-tools'].filter(name => name.startsWith(prefix)).map(n => n.slice(prefix.length));
  t.deepEqual(
    named('mcp__program-clerk__'),
    named('mcp__plugin_program-clerk_program-clerk__'),
    'the same tools under either name of the server'
  );
});

test("an agent that stops at a refusal goes on past a sandbox's block, which says how", t => {
  const agents = new URL('../plugins/program-clerk/agents/', import.meta.url);
  const stopping = readdirSync(agents)
    .map(name => [name, readFileSync(new URL(name, agents), 'utf8').replace(/\s+/g, ' ')])
    .filter(([, text]) => / refused, try nothing in its place/.test(text));
  t.deepEqual(stopping.map(([name]) => name).sort(), ['sweep-tools.md', 'sweep.md']);
  for (const [name, text] of stopping)
    t.matchString(
      text,
      /did nothing and says after `\[pc\]` how to run it again is not refused/,
      name
    );
});

test("an agent's printed task holds all it needs: files that are there, its own names, its command", t => {
  const common = {holder: 'h-1', scratch: '/tmp/scratch-h-1', limit: 100};
  const listed = {...common, limit: undefined, recordsFile: '/tmp/a b/list.txt', records: 4};
  const kinds = {tags: ['newTag', 'tagSuggestion'], edges: ['edgeType'], duplicates: ['duplicate']};
  const starts = [
    ['enrich', {...common, mode: 'backfill'}, /enrich\.mjs" prepare --holder=h-1 --limit=100`/],
    [
      'enrich',
      {...listed, mode: 'stale'},
      /enrich\.mjs" prepare --stale --holder=h-1 "--records=\/tmp\/a b\/list\.txt"`/
    ],
    [
      'enrich',
      {...listed, mode: 'refresh', outline: true},
      /prepare --refresh --outline --holder=h-1 /
    ],
    ...Object.entries(kinds).flatMap(([pass, all]) =>
      all.map(triageKind => [
        pass,
        {...common, triageKind},
        new RegExp(`triage\\.mjs" prepare ${triageKind} --claim --holder=h-1 --limit=100\``)
      ])
    ),
    ['reports', common, /claim_suggestions and holder h-1/]
  ];
  for (const [pass, fields, command] of starts) {
    const {agent, description, prompt} = startOf(pass, fields, {readsRules: true, project: 'shop'});
    const what = `${pass} ${fields.mode ?? fields.triageKind ?? ''}`;
    t.equal(agent, `program-clerk:${pass === 'reports' ? 'sweep-tools' : 'sweep'}`, what);
    t.matchString(prompt, command, what);
    // A model given the folder alone can write onto it.
    t.matchString(
      prompt,
      /\/tmp\/scratch-h-1\/(?:(?:enrichments|decisions)\.json|item-1\.txt)\b/,
      what
    );
    t.notOk(/undefined|\$\{|<\w+>/.test(prompt + description), what);
    const files = [...prompt.matchAll(/(?:^|[ "])((?:\/|[A-Z]:\/)[^"`]*?\.(?:md|mjs))/g)].map(
      m => m[1]
    );
    t.ok(files.length >= 2 && files.every(file => existsSync(file)), `${what}: ${files}`);
  }
  t.matchString(
    startOf('enrich', {...common, mode: 'stale'}, {fileTool: 'fs_write'}).prompt,
    / Write a file of yours with fs_write alone: its folder is there already\. /
  );
  const [none, some] = ['', 'shop'].map(project => startOf('reports', common, {project}).prompt);
  t.ok(some.includes('the queue of project shop') && !none.includes('the queue of project'));
  t.notOk(
    none.includes('agents/sweep-tools.md'),
    'its rules come with it, but for the two that read them'
  );
});

test('options: a pass by the name /sweep takes, a kind by its own, and a TypeError for anything else', t => {
  t.deepEqual(optionsOf(['begin', '--include=newTag,inefficiencyDetected']).opts.include, [
    'newTag',
    'report'
  ]);
  t.deepEqual(optionsOf(['next', '--state=s.json']).opts.state, 's.json');
  t.equal(optionsOf(['begin', '--max-rounds=2']).opts.maxRounds, 2);
  t.throws(() => optionsOf(['start']), TypeError);
  for (const option of ['--exclude=tags,edges', '--exclude=tags,tagSuggestion,edges'])
    t.deepEqual(
      optionsOf(['begin', option]).opts.exclude.toSorted(),
      ['edgeType', 'newTag', 'tagSuggestion'],
      option
    );
  const skill = readFileSync(
    new URL('../plugins/program-clerk/skills/sweep/SKILL.md', import.meta.url),
    'utf8'
  );
  const named = /^\/sweep <pass> +one pass: (.+)$/m.exec(skill)[1].match(/[a-z]+(?=,|$)/g);
  const all = optionsOf(['begin', `--include=${named.join()}`]).opts.include;
  t.deepEqual(all.toSorted(), ALL_KINDS.toSorted(), 'the passes a person types are every kind');
  t.deepEqual(optionsOf(['begin', '--exclude=retire, edges']).opts.exclude, ['edgeType']);
  t.throws(() => optionsOf(['begin', '--include=retire']), /unknown pass: retire\n/);
  t.throws(() => optionsOf(['begin', '--exclude=tag']), /unknown pass: tag\n/);
  t.throws(() => optionsOf(['next', '--exclude=tags']), /unknown option: --exclude/);
  t.throws(() => optionsOf(['begin', '--max-passes=0']), TypeError);
  t.throws(() => optionsOf(['begin', '--include-destructive']), /unknown option/);
});

test('a dry run measures and writes nothing', async t => {
  const {env, server, world, sweep, done} = await setUp();
  try {
    world.by = {newTag: 3, compactionCandidate: 2};
    world.unenriched = 5;
    server.routes['POST /maintenance/expire-logs'] = {
      body: {logs: [{recordId: 'l', filePath: 'logs/a.md', ageDays: 91}], deleted: 0}
    };
    server.routes['POST /maintenance/gc-tags'] = {body: {tags: ['unused'], deleted: 0}};
    const listed = (filePath, more) => ({
      payload: {recordId: 'r', filePath, type: 'query', ageDays: 181, rule: 'query > 180d', ...more}
    });
    world.pending.archiveCandidate = [
      listed('queries/b.md'),
      listed('raw/c.md', {type: 'fleeting'}),
      listed(undefined),
      listed('logs/a.md', {type: 'log'})
    ];
    const plan = await sweep(['begin', '--dry-run', '--exclude=duplicate']);
    t.deepEqual(plan.wouldRun, ['enrichBackfill', 'newTag', 'compactionCandidate']);
    t.notOk(plan.actionSet.includes('duplicate'));
    t.deepEqual(
      plan.wouldSettle,
      {
        logs: [{filePath: 'logs/a.md', ageDays: 91}],
        notes: [{filePath: 'queries/b.md', ageDays: 181}],
        tags: ['unused']
      },
      'what begin settles by itself, by name'
    );
    t.notOk(
      server.requests.some(
        ({method, url}) => method !== 'GET' && !/^\/notes\/query|\?dryRun=1$/.test(url)
      ),
      'and nothing is written'
    );
    t.notOk(existsSync(sweepDir(env)), 'no state');
  } finally {
    await done();
  }
});

test('begin archives each note the retention scan lists, but a log, a raw note, and what an agent filed', async t => {
  const {server, world, sweep, done} = await setUp();
  const listed = (recordId, filePath, more) => ({
    id: `s-${recordId}`,
    created: '2027-01-13T00:00:00.000Z',
    payload: {recordId, filePath, type: 'query', ageDays: 181, rule: 'query > 180d', ...more}
  });
  try {
    server.routes['POST /maintenance/expire-logs'] = {body: {logs: []}};
    server.routes['POST /maintenance/find-retention-candidates'] = {body: {filed: 5}};
    server.routes['PATCH /sections/*'] = ({url}) =>
      url.pathname.includes('/gone/')
        ? {status: 404, body: {code: 'notFound', error: 'no such note'}}
        : {body: {}};
    world.pending.archiveCandidate = [
      listed('report', 'projects/p/reports/a.md'),
      listed('log', 'logs/b.md', {type: 'log', rule: 'log > 90d'}),
      listed('draft', 'raw/c.md', {type: 'fleeting', rule: 'fleeting > 30d'}),
      listed('asked', 'queries/d.md', {rule: undefined}),
      listed('unnamed'),
      listed('gone', 'queries/e.md'),
      listed('answer', 'queries/f.md', {ageDays: 200})
    ];
    const {oneShots} = await sweep(['begin']);
    const {archived, errors} = oneShots.archiveExpired;
    t.deepEqual(archived, [
      {filePath: 'projects/p/reports/a.md', ageDays: 181},
      {filePath: 'queries/f.md', ageDays: 200}
    ]);
    t.deepEqual(
      errors.map(({filePath}) => filePath),
      ['queries/e.md'],
      'one that fails holds up none of the others'
    );
    t.matchString(errors[0].error, /^404 on PATCH .*no such note/);
    const calls = server.requests.map(r => `${r.method} ${r.path}`);
    t.deepEqual(
      server.requests.filter(r => r.method === 'PATCH').map(r => [r.path, r.json]),
      ['report', 'gone', 'answer'].map(id => [
        `/sections/${id}/fm`,
        {ops: [{op: 'set', path: '/status', value: 'archived'}]}
      ])
    );
    const order = [
      'POST /maintenance/expire-logs',
      'POST /maintenance/find-retention-candidates',
      'GET /suggestions',
      'PATCH /sections/report/fm',
      'GET /system/lint'
    ].map(call => calls.indexOf(call));
    t.deepEqual(
      order,
      order.toSorted((a, b) => a - b),
      'the logs go first, the scan before its list is read, and the counts come after'
    );
    t.notOk(order.includes(-1));
  } finally {
    await done();
  }
});

test("what needs a look is the closing lint's to say, never a count from before the passes", async t => {
  const {server, sweep, done} = await setUp();
  const fixed = {orphanEmbeddings: {recordsAffected: 2, chunksDeleted: 5}};
  const needsReview = {
    embeddingHashDrift: 1,
    recordsWithoutEmbeddings: 0,
    temporalAnomalies: 0,
    danglingTagAliases: 1
  };
  server.routes['POST /maintenance/cleanup-lint'] = {body: {totalFixed: 2, fixed, needsReview}};
  const left = {embeddingHashDrift: {count: 1, samples: [{id: 'r1', filePath: 'a.md'}]}};
  try {
    for (const checks of [{}, left]) {
      server.routes['GET /system/lint'] = {
        body: {ok: checks !== left, totalIssues: 0, coverage: {}, checks}
      };
      const report = await sweep(['begin']);
      t.equal(report.status, 'done');
      t.deepEqual(report.oneShots.cleanupLint, {totalFixed: 2, fixed}, 'what it mended stays');
      t.deepEqual(report.lint.failing, checks, 'what is left, each by name');
    }
  } finally {
    await done();
  }
});

test("the closing lint's empty headings reach the report, a server without the check says so", async t => {
  const {server, sweep, done} = await setUp();
  const lintOf = checks => ({body: {ok: true, totalIssues: 0, coverage: {}, checks}});
  const piece = i => ({id: `r${i}`, filePath: `p/${i}.md`, headings: [`Part ${i}`]});
  const samples = Array.from({length: 10}, (_, i) => piece(i));
  try {
    server.routes['GET /system/lint'] = lintOf({
      emptyHeadings: {count: 12, samples, advisory: true},
      smallSplits: {
        count: 1,
        samples: [{filePath: 's.md', role: 'x', bytes: 1, bound: 9}],
        advisory: true
      }
    });
    const report = await sweep(['begin']);
    t.equal(report.status, 'done');
    t.deepEqual(
      report.emptyHeadings,
      samples.map(({filePath, headings}) => ({filePath, headings}))
    );
    t.deepEqual(report.unlisted, {emptyHeadings: 2}, 'what the lint counted past its samples');
    t.deepEqual(report.lint.failing, {}, 'an advisory check fails nothing');
    server.routes['GET /system/lint'] = lintOf({});
    const older = await sweep(['begin']);
    t.deepEqual(
      [older.emptyHeadings, older.unlisted],
      [null, {}],
      'not checked, so not said as none'
    );
  } finally {
    await done();
  }
});

test('begin runs the one-shots, then plans the first stage with work; next moves on and floors', async t => {
  const {env, server, world, sweep, done} = await setUp();
  try {
    world.by = {newTag: 150, edgeType: 2, report: 0};
    let plan = await sweep(['begin']);
    const posts = server.requests
      .filter(r => r.method === 'POST' && r.path.startsWith('/maintenance/'))
      .map(r => r.path);
    t.deepEqual(posts.sort(), [
      '/maintenance/cleanup-lint',
      '/maintenance/embed-pending',
      '/maintenance/expire-logs',
      '/maintenance/find-retention-candidates',
      '/maintenance/gc-tags'
    ]);
    t.equal(plan.state, join(sweepDir(env), 'state.json'));
    const {expireLogs, archiveExpired} = JSON.parse(readFileSync(plan.state, 'utf8')).oneShots;
    t.deepEqual(expireLogs, {skipped: 'routeAbsent', route: '/maintenance/expire-logs'});
    t.deepEqual(archiveExpired, {
      skipped: 'routeAbsent',
      route: '/maintenance/find-retention-candidates'
    });
    t.match(plan, {status: 'dispatch', round: 1, stage: 2});
    t.equal(plan.dispatch.length, 1);
    t.match(plan.dispatch[0], {kind: 'newTag', pass: 'tags', count: 150});
    t.equal(plan.dispatch[0].agents.length, 2, 'one agent a hundred items');
    t.matchString(
      plan.dispatch[0].agents[0].holder,
      /^sweep-\d{4}-\d\d-\d\d-[0-9a-f]{6}-newTag-r1p1$/
    );
    t.equal(plan.estimateSeconds, 45 + 100 * 5);

    world.by = {newTag: 0, edgeType: 2};
    plan = await sweep(['next', '--answered']);
    t.match(plan, {status: 'dispatch', stage: 3});
    t.deepEqual(
      plan.dispatch.map(e => e.kind),
      ['edgeType']
    );
    const embeds = () => server.requests.filter(r => r.path === '/maintenance/embed-pending');
    t.equal(embeds().length, 1, 'a next that dispatches embeds nothing');

    plan = await sweep(['next', '--answered']);
    t.equal(plan.status, 'done', 'a count that did not drop is floored, and nothing is left');
    const paths = server.requests.map(r => r.path);
    const embedAt = paths.lastIndexOf('/maintenance/embed-pending');
    t.equal(embeds().length, 2);
    t.equal(paths[embedAt + 1], '/system/lint', "the passes' writes are embedded before the lint");
    t.deepEqual(plan.embedAtClose, {embedded: 0});
    t.deepEqual(plan.floors, {edgeType: 2});
    t.equal(plan.reason, 'converged');
    t.deepEqual(plan.residue, {edgeType: 2});
    t.match(plan.lint, {ok: true, failing: {}});
    t.deepEqual(plan.sizeBound, [
      {filePath: 'big.md', role: 'x', bytes: 9, bound: 1, remedy: 'split'}
    ]);
    const keys = value =>
      value && typeof value === 'object'
        ? Object.entries(value).flatMap(([key, v]) => [
            ...(Array.isArray(value) ? [] : [key]),
            ...keys(v)
          ])
        : [];
    t.deepEqual(
      keys(plan).filter(key => !/^[a-z][a-zA-Z0-9]*$/.test(key)),
      [],
      'every key of the done report is camelCase'
    );
  } finally {
    await done();
  }
});

test('each agent gets a scratch folder of its own beside the state, and next removes them', async t => {
  const {env, world, sweep, done} = await setUp();
  try {
    world.by = {newTag: 150};
    let plan = await sweep(['begin']);
    const folders = plan.dispatch.flatMap(entry => entry.agents.map(agent => agent.scratch));
    t.equal(folders.length, 2);
    t.equal(new Set(folders).size, 2, 'one folder an agent');
    for (const folder of folders) {
      t.equal(dirname(folder ?? ''), sweepDir(env), 'in the sweep folder, beside the state');
      t.ok(folder && existsSync(folder) && statSync(folder).isDirectory(), 'made before dispatch');
    }
    writeFileSync(join(folders[0], 'decisions.json'), '{}');

    world.by = {newTag: 0};
    plan = await sweep(['next', '--answered']);
    t.equal(plan.status, 'done');
    for (const folder of folders) t.notOk(existsSync(folder), 'next removes it, files and all');
    t.ok(existsSync(join(sweepDir(env), 'state.json')), 'and keeps the state');
  } finally {
    await done();
  }
});

test('next writes the state where it read it, and uses no folder that begin did not make', async t => {
  const {dir, world, sweep, done} = await setUp();
  try {
    world.by = {newTag: 150};
    let plan = await sweep(['begin']);
    const state = JSON.parse(readFileSync(plan.state, 'utf8'));
    const elsewhere = join(dir, 'elsewhere');
    const theirs = join(elsewhere, `scratch-${plan.dispatch[0].agents[0].holder}`);
    mkdirSync(theirs, {recursive: true});
    const moved = {...state, file: join(elsewhere, 'state.json')};
    writeFileSync(plan.state, JSON.stringify({...moved, scratch: elsewhere}));
    await t.rejects(sweep(['next', '--answered']), /names a folder that no sweep made/);
    t.ok(existsSync(theirs), 'nothing there is removed');

    writeFileSync(plan.state, JSON.stringify(moved));
    world.by = {newTag: 0};
    plan = await sweep(['next', '--answered']);
    t.equal(plan.status, 'done');
    t.notOk(existsSync(moved.file), 'whatever the state says of itself');
    t.notEqual(readFileSync(plan.state, 'utf8'), JSON.stringify(moved), 'and it is written there');
  } finally {
    await done();
  }
});

test('in Codex, whose sandbox keeps an agent out of the cache, they are in the temp folder', async t => {
  const {env, world, sweep, done} = await setUp();
  delete env.CLAUDE_CODE_SESSION_ID;
  env.CODEX_SESSION_ID = '01a26266-946c-72c0-be25-e4cdbb666a05';
  try {
    world.by = {newTag: 150};
    let plan = await sweep(['begin']);
    const folders = plan.dispatch.flatMap(entry => entry.agents.map(agent => agent.scratch));
    const made = dirname(folders[0]);
    t.equal(dirname(made), tmpdir());
    t.ok(
      folders.every(folder => dirname(folder) === made && existsSync(folder)),
      'one made for the sweep, with a folder an agent'
    );
    t.equal(dirname(plan.state), sweepDir(env), 'the state stays out of their reach');
    world.by = {newTag: 0};
    plan = await sweep(['next', '--answered']);
    t.equal(plan.status, 'done');
    t.notOk(existsSync(made), 'and it goes with the sweep');
  } finally {
    await done();
  }
});

test('enrichment comes first: backfill chunked, stale frozen at begin and sharded, oversized one an agent', async t => {
  const {world, sweep, done} = await setUp();
  try {
    world.unenriched = 120;
    world.backfill = Array.from({length: 120}, (_, i) => ({filePath: `n/${i}.md`}));
    world.by = {agentEnrichmentStale: 5, newTag: 1};
    world.pending = {
      agentEnrichmentStale: [
        ...Array.from({length: 5}, (_, i) => ({
          id: `s${i}`,
          payload: {recordId: `s${i}`, filePath: `s/${i}.md`},
          created: '2000-01-01T00:00:00Z'
        })),
        {
          id: 'late',
          payload: {recordId: 'late', filePath: 's/late.md'},
          created: '2999-01-01T00:00:00Z'
        }
      ]
    };
    world.oversized = 2;
    world.oversizedIds = ['r1', 'r2'];
    const plan = await sweep(['begin']);
    t.match(plan, {status: 'dispatch', stage: 1});
    const byKind = Object.fromEntries(plan.dispatch.map(e => [e.kind, e]));
    t.deepEqual(Object.keys(byKind), ['enrichBackfill', 'enrichStale', 'enrichOversized']);
    t.equal(byKind.enrichBackfill.pass, 'enrich');
    t.deepEqual(
      byKind.enrichBackfill.agents.map(a => a.records),
      [50, 50, 20],
      'a backfill past a hundred notes goes out in chunks of fifty'
    );
    t.equal(
      readFileSync(byKind.enrichBackfill.agents[2].recordsFile, 'utf8').split(/\r?\n/)[0],
      'n/100.md'
    );
    t.deepEqual(
      byKind.enrichStale.agents.map(a => a.records),
      [4, 1],
      'four stale notes an agent, the one filed after begin left out'
    );
    t.match(byKind.enrichOversized.agents, [
      {mode: 'refresh', outline: true, records: 1},
      {mode: 'refresh', outline: true, records: 1}
    ]);
    t.equal(readFileSync(byKind.enrichOversized.agents[1].recordsFile, 'utf8'), 'r2\n');
    t.equal(
      plan.estimateSeconds,
      null,
      'a backfill has no measured rate, so the plan has no estimate'
    );
  } finally {
    await done();
  }
});

test('a stale folder summary is stale enrichment: counted, sharded by the note it composes, once', async t => {
  const {world, sweep, done} = await setUp();
  const folder = (id, stale) => ({
    recordId: id,
    filePath: `p/${id}/_about.md`,
    folder: `p/${id}.md`,
    stale
  });
  try {
    world.folders = [folder('fa', true), folder('fb', false), folder('fc', true)];
    // An oversized summary on a folder's _about.md is a stale suggestion for the same note.
    world.by = {agentEnrichmentStale: 1};
    world.pending = {
      agentEnrichmentStale: [
        {
          id: 's0',
          payload: {recordId: 'fc', filePath: 'p/fc/_about.md'},
          created: '2000-01-01T00:00:00Z'
        }
      ]
    };
    let plan = await sweep(['begin']);
    t.match(plan, {status: 'dispatch', stage: 1});
    const [stale] = plan.dispatch;
    t.match(
      stale,
      {kind: 'enrichStale', pass: 'enrich', count: 3},
      'counted by source: the suggestion and the two stale folders'
    );
    t.deepEqual(
      stale.agents.map(a => a.records),
      [2],
      'each note once'
    );
    t.equal(readFileSync(stale.agents[0].recordsFile, 'utf8'), 'p/fc/_about.md\np/fa.md\n');

    world.folders = [folder('fa', false), folder('fb', false), folder('fc', false)];
    world.by = {};
    world.pending = {};
    plan = await sweep(['next', '--answered']);
    t.match(plan, {status: 'done', reason: 'converged', residue: {}});
  } finally {
    await done();
  }
});

test('a stale folder summary waits a week, unless a quarter of its pieces changed since', async t => {
  const {world, server, sweep, done} = await setUp();
  const ago = days => new Date(Date.now() - days * 86400000).toISOString();
  const folder = id => ({
    recordId: id,
    filePath: `p/${id}/_about.md`,
    folder: `p/${id}.md`,
    pieces: 10,
    stale: true
  });
  try {
    world.folders = ['fa', 'fb', 'fc', 'fd'].map(folder);
    world.summaries = {fa: ago(2), fb: ago(2), fc: ago(8)};
    world.written = {'p/fa/': 2, 'p/fb/': 3};
    const due = new Date(Date.parse(world.summaries.fa) + 7 * 86400000).toISOString().slice(0, 10);
    const waiting = [{folder: 'p/fa.md', changed: 2, pieces: 10, due}];

    const dry = await sweep(['begin', '--dry-run']);
    t.equal(dry.counts.enrichStale, 3, 'a quarter changed, a week old, or no date');
    t.deepEqual(dry.waitingFolders, waiting);
    const asked = server.requests.find(r => r.path === '/sections');
    t.equal(new URL(asked.url, 'http://x').searchParams.get('updatedSince'), world.summaries.fa);

    const plan = await sweep(['begin']);
    t.equal(
      readFileSync(plan.dispatch[0].agents[0].recordsFile, 'utf8'),
      'p/fb.md\np/fc.md\np/fd.md\n'
    );
    world.folders = [
      folder('fa'),
      ...['fb', 'fc', 'fd'].map(id => ({...folder(id), stale: false}))
    ];
    const report = await sweep(['next', '--answered']);
    t.match(report, {status: 'done', reason: 'converged', residue: {}});
    t.deepEqual(report.waitingFolders, waiting, 'named with its day, and not residue');
  } finally {
    await done();
  }
});

test("the sweep's agents run on the model named for it, then the person's own, then the account's default", async t => {
  const {env, server, world, sweep, done} = await setUp();
  const settings = models => {
    server.routes['POST /notes/query'] = {
      body: {items: [{path: '_admin/settings.md', frontmatter: {models}}]}
    };
  };
  try {
    world.by = {duplicate: 2};
    t.notOk('model' in (await sweep(['begin'])), 'none of ours');
    settings({'claude-code': {sweep: 'haiku', reflect: 'opus'}});
    t.equal((await sweep(['begin', '--dry-run'])).model, 'haiku', 'for the notes split before it');
    t.equal((await sweep(['begin'])).model, 'haiku');
    t.equal((await sweep(['begin', '--model=opus'])).model, 'opus');
    world.by = {duplicate: 1};
    t.equal((await sweep(['next', '--answered'])).model, 'opus', 'one sweep, one choice');
    const own = {...env, CLAUDE_CODE_SUBAGENT_MODEL: 'their-model'};
    const printed = [];
    await run(['begin'], {env: own, out: text => printed.push(text)});
    t.notOk(
      'model' in JSON.parse(printed[0]),
      "none is passed, so Claude Code applies the person's"
    );
    settings({codex: {sweep: 'other'}});
    t.notOk('model' in (await sweep(['begin'])), "another harness's");
    await t.rejects(sweep(['begin', '--model=']), TypeError);
    await t.rejects(sweep(['begin', '--model=a b']), TypeError);

    const started = model =>
      runHook('session-mark.mjs', {session_id: SESSION, model}, {...process.env, ...env});
    await started('claude-opus-5-5');
    t.equal((await sweep(['begin', '--model=current'])).model, 'opus', "the session's");
    await started('glm-5');
    await t.rejects(
      sweep(['begin', '--model=current']),
      /glm-5.*CLAUDE_CODE_SUBAGENT_MODEL/,
      "its agents' own parent is the lead, on another model"
    );
  } finally {
    await done();
  }
});

test("only the sweep's lead names a model: an agent that names one overrides the person's", t => {
  const agents = new URL('../plugins/program-clerk/agents/', import.meta.url);
  const named = readdirSync(agents).filter(file =>
    /^model:/m.test(readFileSync(new URL(file, agents), 'utf8').split(/^---$/m)[1])
  );
  t.deepEqual(named, ['sweep-lead.md']);
});

test('one sweep at a time in an account: a lease taken at begin, renewed at next, released when done', async t => {
  const {env, server, world, sweep, done} = await setUp();
  const lease = () => server.leases.get('sweep:account');
  try {
    world.by = {duplicate: 2};
    await sweep(['begin', '--dry-run']);
    t.notOk(lease(), 'a dry run takes no lease');

    await sweep(['begin']);
    const taken = {...lease()};
    t.match(taken, {holder: `${hostname().split('.')[0]}/5eed5eed`});
    t.ok(Date.parse(taken.expiresAt) - Date.now() <= 3600 * 1000, 'it lapses within the hour');

    const other = {...env, CLAUDE_CODE_SESSION_ID: '0ther0ther-0000'};
    await t.rejects(
      run(['begin'], {env: other, out: () => {}}),
      new RegExp(`another sweep runs in this account: ${taken.holder}, since ${taken.claimedAt}`)
    );
    const dry = [];
    await run(['begin', '--dry-run'], {env: other, out: text => dry.push(text)});
    t.match(
      JSON.parse(dry.join('\n')),
      {dryRun: true, running: {holder: taken.holder, claimedAt: taken.claimedAt}},
      'a dry run is answered meanwhile, and names the sweep that runs'
    );

    await sweep(['begin']);
    t.equal(lease().claimedAt, taken.claimedAt, 'the same session begins again on its own lease');
    const before = lease().renewedAt;
    await new Promise(resolve => setTimeout(resolve, 5));
    world.by = {duplicate: 1};
    t.match(await sweep(['next', '--answered']), {status: 'dispatch'});
    t.ok(lease().renewedAt > before, 'each step renews it');

    world.by = {};
    t.match(await sweep(['next', '--answered']), {status: 'done'});
    t.notOk(lease(), 'released when done');
  } finally {
    await done();
  }
});

test('a step that fails gives the lease back, or keeps its token for the next', async t => {
  const {server, world, sweep, done} = await setUp();
  const lease = () => server.leases.get('sweep:account');
  try {
    world.by = {duplicate: 2};
    world.embedFails = true;
    await t.rejects(sweep(['begin']), /^500 on POST \/maintenance\/embed-pending/);
    t.notOk(lease(), 'begin has it in no file yet');
    world.embedFails = false;
    const {state} = await sweep(['begin']);
    t.ok(lease(), 'the same session begins again');

    // It lapsed, so the next step takes a new one, whose token only that step has.
    server.leases.clear();
    const summary = server.routes['GET /suggestions/summary'];
    server.routes['GET /suggestions/summary'] = {status: 500, body: {code: 'internalError'}};
    await t.rejects(sweep(['next', '--answered']), /^500 on GET \/suggestions\/summary/);
    t.equal(JSON.parse(readFileSync(state, 'utf8')).leaseToken, lease().token);
    server.routes['GET /suggestions/summary'] = summary;
    world.by = {};
    t.match(await sweep(['next', '--answered']), {status: 'done'});
    t.notOk(lease());

    t.match(await sweep(['begin']), {status: 'done'}, 'with nothing to do');
    t.notOk(lease(), 'released at once');
  } finally {
    await done();
  }
});

test('a folder with no summary is work for the backfill, named by the note it composes', async t => {
  const {world, sweep, done} = await setUp();
  const folder = id => ({
    recordId: id,
    filePath: `p/${id}/_about.md`,
    folder: `p/${id}.md`,
    pieces: 3,
    summary: false,
    stale: false
  });
  try {
    world.folders = [folder('fa')];
    let plan = await sweep(['begin']);
    t.match(plan, {
      status: 'dispatch',
      dispatch: [{kind: 'enrichBackfill', count: 1, agents: [{limit: 100}]}]
    });

    world.unenriched = 100;
    world.backfill = Array.from({length: 100}, (_, i) => ({
      recordId: `r${i}`,
      filePath: `n/${i}.md`
    }));
    plan = await sweep(['begin']);
    const [{count, agents}] = plan.dispatch;
    t.deepEqual([count, agents.map(agent => agent.records)], [101, [50, 50, 1]]);
    t.equal(readFileSync(agents[2].recordsFile, 'utf8'), 'p/fa.md\n');
  } finally {
    await done();
  }
});

test('a stale summary that names no note is closed by the driver, and reported with what it says', async t => {
  const {server, world, sweep, done} = await setUp();
  const row = (id, payload) => ({id, payload, created: '2000-01-01T00:00:00Z'});
  const said = {reason: 'the deploy note looks old'};
  const listed = rows => {
    world.pending = {agentEnrichmentStale: rows};
    world.by = {agentEnrichmentStale: rows.length};
  };
  const rejected = [];
  let refuses = false;
  server.routes['POST /suggestions/resolve-batch'] = ({json: {items}}) => {
    if (refuses) return {status: 500, body: {code: 'internalError', error: 'out'}};
    rejected.push(...items);
    return {body: {results: items.map(({id}) => ({id, status: 'rejected'}))}};
  };
  try {
    listed([
      row('s1', said),
      row('s2', {recordId: 'r2', filePath: 'a.md'}),
      row('s3', {recordId: 'r3'})
    ]);
    const {dispatch} = await sweep(['begin']);
    t.deepEqual(rejected, [{id: 's1', decision: 'reject'}]);
    t.equal(dispatch[0].count, 2, 'the rest are the work');
    t.equal(readFileSync(dispatch[0].agents[0].recordsFile, 'utf8'), 'a.md\nr3\n');
    listed([]);
    const nameless = [{id: 's1', payload: said}];
    t.match(await sweep(['next', '--answered']), {status: 'done', residue: {}, nameless});

    listed([row('s4', said)]);
    t.match(
      await sweep(['begin']),
      {status: 'done', nameless: [{id: 's4', payload: said}], residue: {}},
      'alone, it starts no agent'
    );
    refuses = true;
    t.match(
      await sweep(['begin']),
      {status: 'done', nameless: [], residue: {enrichStale: 1}},
      'one that could not be closed is left, and no agent goes to it'
    );
  } finally {
    await done();
  }
});

test('the stale folders are read a few at a time', async t => {
  const {server, world, sweep, done} = await setUp();
  let atOnce = 0;
  let most = 0;
  server.routes['GET /sections/*'] = async () => {
    most = Math.max(most, ++atOnce);
    await new Promise(resolve => setTimeout(resolve, 10));
    --atOnce;
    return {body: {frontmatter: {}}};
  };
  try {
    world.folders = Array.from({length: 30}, (_, i) => ({
      recordId: `f${i}`,
      filePath: `p/f${i}/_about.md`,
      folder: `p/f${i}.md`,
      pieces: 4,
      stale: true
    }));
    t.equal((await sweep(['begin', '--dry-run'])).counts.enrichStale, 30);
    t.ok(most <= 6, `${most} at once`);
  } finally {
    await done();
  }
});

test("a sweep leaves each bucket's live reserve to live work: begin starts nothing, next ends with the residue", async t => {
  const {env, server, world, sweep, done} = await setUp();
  const bucket = available => ({available, capacity: 180, perDay: 60});
  const posts = () =>
    server.requests.filter(
      ({method, url}) => method === 'POST' && !/^\/notes\/query|\?dryRun=1$/.test(url)
    );
  try {
    world.by = {newTag: 150, edgeType: 2};
    world.allowance = {liveReserve: 0.25, requests: bucket(45), writes: bucket(46)};
    const dry = await sweep(['begin', '--dry-run']);
    t.deepEqual(
      dry.allowance.low,
      ['requests'],
      'a bucket at its reserve is low, one above it not'
    );

    const stopped = await sweep(['begin']);
    t.match(stopped, {status: 'done', reason: 'allowance', residue: {newTag: 150, edgeType: 2}});
    t.deepEqual(stopped.allowance.low, ['requests']);
    t.equal(posts().length, 0, 'no lease and no one-shot');
    t.notOk(existsSync(sweepDir(env)), 'no state');

    world.allowance = {liveReserve: 0.25, requests: bucket(46), writes: null};
    t.match(await sweep(['begin']), {status: 'dispatch'}, 'a bucket not read yet is never low');

    world.by = {newTag: 100, edgeType: 2};
    world.allowance = {liveReserve: 0.25, requests: bucket(120), writes: bucket(30)};
    const plan = await sweep(['next', '--answered']);
    t.match(plan, {status: 'done', reason: 'allowance', residue: {newTag: 100, edgeType: 2}});
    t.deepEqual(plan.allowance.low, ['writes']);
    t.deepEqual(plan.rounds.at(-1).after, {...plan.rounds.at(-1).before, newTag: 100});
    t.deepEqual(plan.embedAtClose, {embedded: 0}, 'the passes before it are embedded');
    t.match(plan.lint, {ok: true});
    t.notOk(server.leases.get('sweep:account'), 'the lease is given back');
  } finally {
    await done();
  }
});

test('a closing embed that fails is said, and the sweep still reads its lint and ends', async t => {
  const {server, world, sweep, done} = await setUp();
  try {
    world.by = {duplicate: 2};
    await sweep(['begin']);
    world.by = {};
    world.embedFails = true;
    const plan = await sweep(['next', '--answered']);
    t.match(plan, {status: 'done', lint: {ok: true}});
    t.matchString(plan.embedAtClose.error, /500 on POST \/maintenance\/embed-pending/);
    t.notOk(server.leases.get('sweep:account'), 'the lease is given back');
  } finally {
    await done();
  }
});

const candidate = (id, folderPath) => ({id, payload: {folderPath}, created: 'x'});

test('a candidate folder the data model keeps is declined by the driver, and reported by name', async t => {
  const {server, world, sweep, done} = await setUp();
  const resolved = [];
  server.routes['POST /suggestions/resolve-batch'] = ({json}) => {
    resolved.push(json.items);
    return world.refuses
      ? {status: 500, body: {code: 'internal'}}
      : {body: {rejected: json.items.length, results: json.items.map(({id}) => ({id}))}};
  };
  const [design, learnings] = ['projects/p/design', 'projects/q/learnings'];
  const kept = [candidate('c1', design), candidate('c2', learnings)];
  try {
    world.by = {compactionCandidate: 3};
    world.pending = {compactionCandidate: [...kept, candidate('c3', 'projects/p/logs')]};
    let plan = await sweep(['begin']);
    t.deepEqual(plan.dispatch[0].candidates, [{folderPath: 'projects/p/logs', id: 'c3'}]);
    t.deepEqual(resolved, [['c1', 'c2'].map(id => ({id, decision: 'reject'}))]);
    world.by = {};
    plan = await sweep(['next', '--answered']);
    t.match(plan, {status: 'done', declined: [design, learnings], residue: {}});

    world.by = {compactionCandidate: 2};
    world.pending = {compactionCandidate: kept};
    plan = await sweep(['begin']);
    t.match(plan, {status: 'done', reason: 'converged', declined: [design, learnings]});
    t.deepEqual([plan.residue, plan.floors], [{}, {}], 'none is left, so none is dispatched');

    world.refuses = true;
    plan = await sweep(['begin']);
    t.match(plan, {status: 'done', declined: []});
    t.deepEqual(plan.residue, {compactionCandidate: 2}, 'a refused answer leaves them, untouched');
  } finally {
    await done();
  }
});

test('compaction lists its candidate folders for the main session, each with its id, with no agents', async t => {
  const {world, sweep, done} = await setUp();
  try {
    world.by = {compactionCandidate: 1};
    world.pending = {compactionCandidate: [candidate('c1', 'projects/p/logs')]};
    const plan = await sweep(['begin']);
    t.match(plan.dispatch, [{kind: 'compactionCandidate', pass: 'compact', agents: []}]);
    t.deepEqual(plan.dispatch[0].candidates, [{folderPath: 'projects/p/logs', id: 'c1'}]);
    t.equal(plan.estimateSeconds, null);
  } finally {
    await done();
  }
});

test('a pending set the last pass released back whole is floored at once, its items skipped', async t => {
  const {env, world, sweep, done} = await setUp();
  try {
    world.by = {duplicate: 2};
    let plan = await sweep(['begin']);
    const holder = plan.dispatch[0].agents[0].holder;
    const report = reportPathFor(holder, env);
    mkdirSync(dirname(report), {recursive: true});
    writeFileSync(
      report,
      JSON.stringify({resolvedAt: new Date().toISOString(), reopened: ['d1', 'd2']})
    );
    world.by = {duplicate: 1};
    world.pending = {duplicate: [{id: 'd1', payload: {a: 1}, created: 'x'}]};
    world.failing = true;
    plan = await sweep(['next', '--answered']);
    t.equal(plan.status, 'done');
    t.deepEqual(plan.skipped, {duplicate: [{id: 'd1', payload: {a: 1}, created: 'x'}]});
    t.deepEqual(plan.floors, {duplicate: 1});
    t.match(plan.lint, {ok: false, failing: {broken_links: {count: 1}}});
    const state = JSON.parse(readFileSync(join(sweepDir(env), 'state.json'), 'utf8'));
    t.deepEqual(
      state.skipped.duplicate.map(i => i.id),
      ['d1']
    );
  } finally {
    await done();
  }
});

test('a pass that put back fewer than still wait has none of them listed to compare', async t => {
  const {env, server, world, sweep, done} = await setUp();
  try {
    world.by = {duplicate: 5};
    let plan = await sweep(['begin']);
    const report = reportPathFor(plan.dispatch[0].agents[0].holder, env);
    mkdirSync(dirname(report), {recursive: true});
    writeFileSync(
      report,
      JSON.stringify({resolvedAt: new Date().toISOString(), reopened: ['d1', 'd2']})
    );
    world.by = {duplicate: 3};
    world.pending = {duplicate: ['d1', 'd2', 'd3'].map(id => ({id, payload: {}, created: 'x'}))};
    const from = server.requests.length;
    plan = await sweep(['next', '--answered']);
    t.match(plan, {status: 'dispatch', dispatch: [{kind: 'duplicate'}]});
    t.notOk(plan.skipped, 'one is left that no agent put back');
    t.deepEqual(
      server.requests.slice(from).filter(({path}) => path === '/suggestions'),
      [],
      'the count alone says so'
    );
  } finally {
    await done();
  }
});

test('a note an enrichment agent skipped goes to no later pass, and the done report lists it', async t => {
  const {env, world, sweep, done} = await setUp();
  const stale = id => ({
    id: `s${id}`,
    payload: {recordId: `r${id}`, filePath: `s/${id}.md`},
    created: '2000-01-01T00:00:00Z'
  });
  const note = id => ({recordId: `b${id}`, filePath: `n/${id}.md`});
  const skips = (entry, skipped) => {
    const report = reportPathFor(entry.agents[0].holder, env);
    mkdirSync(dirname(report), {recursive: true});
    writeFileSync(
      report,
      JSON.stringify({kind: 'enrich', resolvedAt: new Date().toISOString(), skipped})
    );
  };
  try {
    world.by = {agentEnrichmentStale: 3};
    world.pending = {agentEnrichmentStale: [stale(0), stale(1), stale(2)]};
    world.unenriched = 3;
    world.backfill = [note(0), note(1), note(2)];
    world.oversized = 2;
    world.oversizedIds = ['r8', 'r9'];
    let plan = await sweep(['begin']);
    const byKind = Object.fromEntries(plan.dispatch.map(e => [e.kind, e]));
    skips(byKind.enrichStale, [{recordId: 'r1', filePath: 's/1.md'}]);
    skips(byKind.enrichBackfill, [{recordId: 'b1', filePath: 'n/1.md'}]);
    skips(byKind.enrichOversized, [{recordId: 'r9', filePath: 'o/9.md'}]);

    // The first of each written, the skipped one and a failed one left.
    world.by = {agentEnrichmentStale: 2};
    world.pending = {agentEnrichmentStale: [stale(1), stale(2)]};
    world.unenriched = 2;
    world.backfill = [note(1), note(2)];
    world.oversized = 1;
    world.oversizedIds = ['r9'];
    plan = await sweep(['next', '--answered']);
    t.match(plan, {status: 'dispatch', stage: 1});
    const again = Object.fromEntries(plan.dispatch.map(e => [e.kind, e]));
    t.deepEqual(
      Object.keys(again),
      ['enrichBackfill', 'enrichStale'],
      'oversized has nothing left'
    );
    t.equal(readFileSync(again.enrichStale.agents[0].recordsFile, 'utf8'), 's/2.md\n');
    t.equal(
      readFileSync(again.enrichBackfill.agents[0].recordsFile, 'utf8'),
      'n/2.md\n',
      'a backfill with a skip goes out as a list, the skipped note left out'
    );

    plan = await sweep(['next', '--answered']);
    t.equal(plan.status, 'done');
    t.deepEqual(plan.skipped, {
      enrichStale: [{recordId: 'r1', filePath: 's/1.md'}],
      enrichBackfill: [{recordId: 'b1', filePath: 'n/1.md'}],
      enrichOversized: [{recordId: 'r9', filePath: 'o/9.md'}]
    });
    t.deepEqual(plan.floors, {enrichBackfill: 2, enrichStale: 2, enrichOversized: 1});
  } finally {
    await done();
  }
});

test("the done report holds each harness pass's own report, so a reply that drops it loses no decision", async t => {
  const {dir, env, world, sweep, done} = await setUp();
  const leaves = (agent, report) => {
    const file = reportPathFor(agent.holder, env);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, JSON.stringify({resolvedAt: new Date().toISOString(), ...report}));
  };
  try {
    makeRepo(dir, 'git@github.com:example/demo.git');
    world.by = {newTag: 1};
    let plan = await sweep(['begin']);
    const [tagger] = plan.dispatch[0].agents;
    const added = [{tag: 'wrap', linked: 1, autoAccepted: 1}];
    leaves(tagger, {kind: 'newTag', accepted: 1, taxonomyAdded: added});

    world.by = {tagSuggestion: 150, inefficiencyDetected: 1};
    plan = await sweep(['next']);
    const [first, second] = plan.dispatch.find(e => e.kind === 'tagSuggestion').agents;
    leaves(first, {kind: 'tagSuggestion', accepted: 3});

    const asked = readFileSync(plan.state, 'utf8');
    plan = await sweep(['next']);
    t.match(plan, {status: 'waiting', unreported: [second.holder]});
    t.matchString(plan.then, /run next with --answered/);
    t.equal(readFileSync(plan.state, 'utf8'), asked, 'a lead that ran ahead changes nothing');

    world.by = {inefficiencyDetected: 1};
    plan = await sweep(['next', '--answered']);
    t.match(plan, {status: 'dispatch', dispatch: [{kind: 'report'}]});
    t.matchString(
      plan.dispatch[0].agents[0].prompt,
      /the queue of project demo,/,
      "the checkout's own, where the follow-up goes"
    );

    world.by = {};
    plan = await sweep(['next']);
    t.equal(plan.status, 'done', 'the reports pass leaves no file to wait for');
    t.deepEqual(
      Object.keys(plan.passReports),
      ['newTag', 'tagSuggestion'],
      'the reports pass runs no harness, so its agent names its own'
    );
    t.deepEqual(
      plan.passReports.newTag.map(r => [r.holder, r.taxonomyAdded]),
      [[tagger.holder, added]],
      'the tag a pass added, whatever its agent replied'
    );
    t.deepEqual(
      plan.passReports.tagSuggestion.map(r => [r.holder, r.accepted ?? null, r.missing === true]),
      [
        [first.holder, 3, false],
        [second.holder, null, true]
      ],
      'a holder that left no report is named'
    );
  } finally {
    await done();
  }
});

test('the done report says what the sweep cost, where the session keeps a transcript', async t => {
  const {env, world, sweep, done} = await setUp();
  try {
    world.by = {duplicate: 1};
    await sweep(['begin']);
    world.by = {};
    t.notOk('usage' in (await sweep(['next', '--answered'])), 'no transcript, no figure');

    const project = join(env.CLAUDE_CONFIG_DIR, 'projects', '-app');
    mkdirSync(project, {recursive: true});
    world.by = {duplicate: 1};
    await sweep(['begin']);
    const usage = {input_tokens: 5, output_tokens: 2};
    writeFileSync(
      join(project, `${SESSION}.jsonl`),
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date(Date.now() + 1000).toISOString(),
        message: {id: 'm1', model: 'large', usage}
      }) + '\n'
    );
    world.by = {};
    const report = await sweep(['next', '--answered']);
    t.equal(report.status, 'done');
    t.match(report.usage, [{who: 'session', model: 'large', calls: 1, input: 5, output: 2}]);
  } finally {
    await done();
  }
});

test('the script runs as a process: a usage error exits 2, no key exits 1', async t => {
  const {env, done} = await setUp();
  const script = fileURLToPath(
    new URL('../plugins/program-clerk/scripts/sweep/sweep.mjs', import.meta.url)
  );
  const runScript = (args, extra) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [script, ...args], {
        env: {...process.env, ...env, ...extra},
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
      let stderr = '';
      child.stderr.on('data', chunk => (stderr += chunk));
      child.on('error', reject);
      child.on('close', code => resolve({code, stderr}));
    });
  try {
    let r = await runScript(['start'], {});
    t.equal(r.code, 2);
    t.matchString(r.stderr, /^unknown command: start\r?\nusage:/);
    r = await runScript(['begin', '--dry-run'], {PROGRAM_CLERK_KEY: ''});
    t.equal(r.code, 1);
    t.matchString(r.stderr, /^no key/);
  } finally {
    await done();
  }
});

test('begin counts the work once, after the cleanups, which can close or file some', async t => {
  const {world, server, sweep, done} = await setUp();
  try {
    world.by = {tagSuggestion: 3};
    server.routes['POST /maintenance/gc-tags'] = () => {
      world.by = {tagSuggestion: 0};
      return {body: {tags: ['old'], suggestionsRejected: 3}};
    };
    let plan = await sweep(['begin']);
    t.match(plan, {status: 'done', reason: 'converged', residue: {}}, 'no agent for closed items');
    const counted = () => server.requests.filter(r => r.path === '/suggestions/summary').length;
    t.equal(counted(), 1);

    server.routes['POST /maintenance/gc-tags'] = {body: {tags: []}};
    server.routes['POST /maintenance/cleanup-lint'] = () => {
      world.by = {edgeType: 2};
      return {body: {removed: 1}};
    };
    plan = await sweep(['begin']);
    t.match(plan, {status: 'dispatch', stage: 3});
    t.match(plan.dispatch[0], {kind: 'edgeType', count: 2}, 'work a cleanup filed');
    t.equal(counted(), 2);
  } finally {
    await done();
  }
});

test('begin archives the expired notes a few at a time; a dry run, and one that ends at once, lint once', async t => {
  const {server, world, sweep, done} = await setUp();
  const lints = () => server.requests.filter(({path}) => path === '/system/lint').length;
  let atOnce = 0;
  let most = 0;
  server.routes['POST /maintenance/find-retention-candidates'] = {body: {}};
  server.routes['PATCH /sections/*'] = async ({url}) => {
    most = Math.max(most, ++atOnce);
    await new Promise(resolve => setTimeout(resolve, 5));
    --atOnce;
    return url.pathname.includes('/r3/') ? {status: 500, body: {code: 'x'}} : {body: {}};
  };
  try {
    world.pending.archiveCandidate = Array.from({length: 20}, (_, i) => ({
      id: `a${i}`,
      payload: {recordId: `r${i}`, filePath: `q/${i}.md`, type: 'query', ageDays: 200, rule: 'x'}
    }));
    await sweep(['begin', '--dry-run']);
    t.equal(lints(), 1);
    const {oneShots, status} = await sweep(['begin']);
    t.deepEqual([status, lints()], ['done', 2]);
    t.equal(most, 6);
    const {archived, errors} = oneShots.archiveExpired;
    t.deepEqual(
      archived.map(({filePath}) => filePath),
      Array.from({length: 20}, (_, i) => `q/${i}.md`).filter(path => path !== 'q/3.md')
    );
    t.deepEqual(
      errors.map(({filePath}) => filePath),
      ['q/3.md']
    );
  } finally {
    await done();
  }
});

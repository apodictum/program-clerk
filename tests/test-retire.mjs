import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {
  ARCHIVE_DAYS,
  DECISION_DAYS,
  STALE_DAYS,
  activeDaysOf,
  apply,
  archiveStack,
  citedOf,
  decisionNumber,
  gather,
  linesOf,
  planOf,
  retireAll,
  retirementLines,
  run,
  stackOf
} from '../plugins/program-clerk/scripts/lib/retire.mjs';
import {fakeServer, makeRepo, removeAll, scratch} from './helpers.mjs';

const TODAY = '2026-12-05';
const dayOf = (from, n) => new Date(Date.parse(from) + n * 86400000).toISOString().slice(0, 10);
// One session a day on each of `n` days, the last of them yesterday.
const sessionsFor = n =>
  Array.from({length: n}, (_, i) => ({kind: 'end', ended: `${dayOf(TODAY, i - n)}T12:00:00Z`}));

test("a use renews a bullet lesson when the mark's words open the bullet", t => {
  const note = 'projects/p/learnings/python.md';
  const sessions = sessionsFor(STALE_DAYS + 10);
  const old = dayOf(TODAY, -(STALE_DAYS + 30));
  const lessons = [
    {note, heading: `- An old lesson about offsets and widths (${old}).`, dated: old},
    {note, heading: `- Another old lesson, never used (${old}).`, dated: old}
  ];
  const marks = [
    {kind: 'start', day: old},
    {kind: 'used', note, heading: '- An old lesson about offsets', day: dayOf(TODAY, -2)}
  ];
  const plan = planOf({
    project: 'p',
    today: TODAY,
    lessons,
    decisions: [],
    marks,
    sessions,
    cited: new Set()
  });
  t.deepEqual(
    plan.lessons.stale.map(l => l.heading),
    [`- Another old lesson, never used (${old}).`]
  );
});

test('a use before a split renews the lesson in the piece it went to', t => {
  const old = dayOf(TODAY, -(STALE_DAYS + 30));
  const plan = note =>
    planOf({
      project: 'p',
      today: TODAY,
      lessons: [{note: 'projects/p/learnings/tools.md', heading: '## A trap', dated: old}],
      decisions: [],
      marks: [
        {kind: 'start', day: old},
        {kind: 'used', note, heading: '## A trap', day: dayOf(TODAY, -2)}
      ],
      sessions: sessionsFor(STALE_DAYS + 10),
      cited: new Set()
    }).lessons.stale.length;
  t.equal(plan('projects/p/learnings.md'), 0);
  t.equal(plan('projects/p/learnings/old-topic.md'), 0, 'or a regroup');
  t.equal(plan('projects/p/stack.md'), 1, 'a mark on another kind of note names no lesson');
});

test("month files: their lines, the active days, the decisions cited, and a decision note's number", t => {
  const lines = linesOf([
    '{"kind":"end","ended":"2026-12-01T05:00:00Z"}\n{"kind":"log","at":"2026-12-01T06:00:00Z"}\nnot json\n[1]\n',
    '{"kind":"end","ended":"2026-11-30T23:00:00Z"}\n'
  ]);
  t.equal(lines.length, 3, 'a line that is no object is left out');
  t.deepEqual(activeDaysOf(lines), ['2026-11-30', '2026-12-01']);
  t.deepEqual([...citedOf(['see D745 and D12', 'nothing', 'D7x'])], ['D745', 'D12']);
  t.deepEqual(
    [...citedOf(['per D0745, not D000'])],
    ['D745', 'D0'],
    "a citation as the file's name has it"
  );
  t.equal(decisionNumber('projects/p/decisions/d0745-a-cut.md'), 'D745');
  t.equal(decisionNumber('projects/p/decisions/_about.md'), null);
});

test('a lesson goes stale past its window of active days, then comes due; a use starts it again', t => {
  const sessions = sessionsFor(STALE_DAYS + ARCHIVE_DAYS + 10);
  const note = 'projects/p/learnings/tools.md';
  const old = dayOf(TODAY, -(STALE_DAYS + ARCHIVE_DAYS + 20));
  const lessons = [
    {note, heading: `## Old (${old})`, dated: old},
    {note, heading: '## Recent (2026-12-01)', dated: '2026-12-01'},
    {note, heading: '## Used lately', dated: null},
    {note, heading: '## Stale and unused', dated: null},
    {note, heading: '## Stale, then used', dated: null},
    {note, heading: '## Stale, used that day', dated: null}
  ];
  const staleDay = dayOf(TODAY, -(ARCHIVE_DAYS + 5));
  const marks = [
    {kind: 'start', day: old},
    {kind: 'used', note, heading: '## Used lately', day: dayOf(TODAY, -3)},
    {kind: 'stale', note, heading: '## Stale and unused', day: staleDay},
    {kind: 'stale', note, heading: '## Stale, then used', day: staleDay},
    {kind: 'used', note, heading: '## Stale, then used', day: dayOf(TODAY, -2)},
    {kind: 'stale', note, heading: '## Stale, used that day', day: staleDay},
    {kind: 'used', note, heading: '## Stale, used that day', day: staleDay}
  ];
  const plan = planOf({
    project: 'p',
    today: TODAY,
    lessons,
    decisions: [],
    marks,
    sessions,
    cited: new Set()
  });
  t.notOk(plan.first);
  t.deepEqual(
    plan.lessons.stale.map(l => l.heading),
    [`## Old (${old})`],
    'only the lesson past its window with no stale mark yet'
  );
  t.deepEqual(plan.lessons.due, [{note, heading: '## Stale and unused', staleSince: staleDay}]);
});

test("the first pass starts an undated lesson's clock that day, spread, so none goes stale at once", t => {
  const sessions = sessionsFor(400);
  const lessons = Array.from({length: 50}, (_, i) => ({
    note: 'projects/p/learnings.md',
    heading: `## Lesson ${i}`,
    dated: null
  }));
  const plan = planOf({
    project: 'p',
    today: TODAY,
    lessons,
    decisions: [],
    marks: [],
    sessions,
    cited: new Set()
  });
  t.ok(plan.first);
  t.deepEqual(plan.lessons.stale, [], 'the clock starts today, however many days came before');
});

test('the first pass archives existing decisions past 30 days that no current view cites or links to', t => {
  const old = dayOf(TODAY, -(DECISION_DAYS + 1));
  const young = dayOf(TODAY, -(DECISION_DAYS - 1));
  const dir = 'projects/p/decisions';
  const decisions = [
    {path: `${dir}/d1-old.md`, created: `${old}T00:00:00Z`, inbound: []},
    {path: `${dir}/d2-cited.md`, created: `${old}T00:00:00Z`, inbound: null},
    {path: `${dir}/d3-linked.md`, created: `${old}T00:00:00Z`, inbound: ['projects/p/queue/x.md']},
    {path: `${dir}/d4-young.md`, created: `${young}T00:00:00Z`, inbound: null}
  ];
  const plan = planOf({
    project: 'p',
    today: TODAY,
    lessons: [],
    decisions,
    marks: [],
    sessions: [],
    cited: new Set(['D2'])
  });
  t.deepEqual(plan.decisions.archive, [
    {path: `${dir}/d1-old.md`, to: 'projects/p/archive/decisions/d1-old.md'}
  ]);
  t.deepEqual(plan.decisions.kept, [
    {path: `${dir}/d2-cited.md`, by: 'cited'},
    {path: `${dir}/d3-linked.md`, by: 'linked'}
  ]);
});

test('the one-time move takes what came before retirement, or out of a split, and waits for the young', t => {
  const dir = 'projects/p/decisions';
  const ago = n => `${dayOf(TODAY, -n)}T00:00:00Z`;
  const plan = (decisions, {start = 90, split = null} = {}) =>
    planOf({
      project: 'p',
      today: TODAY,
      lessons: [],
      decisions: decisions.map(([name, days]) => ({
        path: `${dir}/${name}.md`,
        created: ago(days),
        inbound: []
      })),
      marks: [{kind: 'start', day: dayOf(TODAY, -start)}],
      sessions: [],
      cited: new Set(),
      split: split === null ? null : dayOf(TODAY, -split)
    }).decisions;
  const named = ({archive, waiting}) => [
    archive.map(({path}) => path.slice(dir.length + 1)),
    waiting
  ];
  t.deepEqual(
    named(
      plan([
        ['before', 95],
        ['after', 60]
      ])
    ),
    [['before.md'], 0]
  );
  t.deepEqual(
    named(
      plan(
        [
          ['piece', 40],
          ['later', 35]
        ],
        {split: 40}
      )
    ),
    [['piece.md'], 0],
    'a split dates its pieces that day, whenever each decision was made'
  );
  t.deepEqual(named(plan([['piece', 10]], {split: 10})), [[], 1], 'a piece in its first 30 days');
  t.deepEqual(
    named(
      plan(
        [
          ['old', 40],
          ['new', 5]
        ],
        {start: 0}
      )
    ),
    [['old.md'], 1],
    'the first pass'
  );
});

test('the decision with the highest number stays, since the next one takes the number after it', t => {
  const old = `${dayOf(TODAY, -(DECISION_DAYS + 9))}T00:00:00Z`;
  const archived = names =>
    planOf({
      project: 'p',
      today: TODAY,
      lessons: [],
      decisions: names.map(name => ({
        path: `projects/p/decisions/${name}.md`,
        created: old,
        inbound: []
      })),
      marks: [],
      sessions: [],
      cited: new Set()
    }).decisions;
  const {archive, kept} = archived(['d9-nine', 'd10-ten', 'd2-two', 'a-note-with-no-number']);
  t.deepEqual(
    archive.map(({path}) => path),
    ['d9-nine', 'd2-two', 'a-note-with-no-number'].map(name => `projects/p/decisions/${name}.md`)
  );
  t.deepEqual(kept, [{path: 'projects/p/decisions/d10-ten.md', by: 'last'}], 'by number, not name');
  t.equal(archived(['one', 'two']).archive.length, 2, 'where none has a number, all go');
});

// Decisions of 40 days, or of `ages`' days, by their names; `changes` as [type, later, earlier].
const planWith = async ({names, changes, ages = {}, cited = '', marks = []}) => {
  const pathOf = name => `projects/p/decisions/${name}.md`;
  const items = names.map(name => ({
    recordId: name,
    filePath: pathOf(name),
    created: `${dayOf(TODAY, -(ages[name] ?? DECISION_DAYS + 10))}T00:00:00Z`
  }));
  const month = 'projects/p/data/notes/marks/2026-11.jsonl';
  const api = async (_, path) => {
    const {pathname, searchParams} = new URL(path, 'http://h');
    if (pathname === '/sections') {
      const isOurs = searchParams.get('filePrefix') === 'projects/p/decisions/';
      return isOurs ? {items, total: items.length} : {items: [], total: 0};
    }
    if (pathname === '/data') {
      return {items: month.startsWith(searchParams.get('prefix')) ? [{path: month}] : []};
    }
    const edges = changes.map(([type, from, to]) => ({
      type,
      from: {filePath: pathOf(from)},
      to: {filePath: pathOf(to)}
    }));
    if (pathname === '/edges') {
      const at = Number(searchParams.get('offset'));
      return {items: edges.slice(at, at + 1), total: edges.length};
    }
    const id = pathname.split('/')[2];
    const links = edges.filter(({to}) => to.filePath === pathOf(id));
    return {items: links.map(({from}) => ({fromRecord: from}))};
  };
  const text = async path =>
    path === `/data/${month}` ? marks.map(mark => JSON.stringify(mark) + '\n').join('') : '';
  const {decisions} = planOf(await gather({api, text, project: 'p', today: TODAY, agents: cited}));
  const nameOf = ({path}) => path.slice(path.lastIndexOf('/') + 1, -'.md'.length);
  return {
    gone: decisions.archive.map(nameOf),
    kept: decisions.kept.map(kept => [nameOf(kept), kept.by]),
    due: decisions.due.map(nameOf)
  };
};

test('a decision that revises a live one stays with it, along a chain', async t => {
  const names = ['d1-first', 'd2-second', 'd3-third', 'd4-alone', 'd5-last'];
  const pair = await planWith({names, changes: [['revises', 'd2-second', 'd1-first']]});
  t.deepEqual(pair.gone, ['d3-third', 'd4-alone'], 'neither of the pair');
  const chain = await planWith({
    names,
    changes: [
      ['revises', 'd3-third', 'd2-second'],
      ['revises', 'd2-second', 'd1-first']
    ]
  });
  t.deepEqual(chain.gone, ['d4-alone']);
  t.deepEqual(chain.kept, [
    ['d1-first', 'linked'],
    ['d2-second', 'changes'],
    ['d3-third', 'changes'],
    ['d5-last', 'last']
  ]);
  const gone = await planWith({names, changes: [['revises', 'd2-second', 'd0-archived']]});
  t.ok(
    gone.gone.includes('d2-second'),
    'one that changes a decision no longer live goes by its age'
  );
});

test('a superseded decision goes to the archive, and the one that replaced it stays', async t => {
  const names = ['d1-first', 'd2-second', 'd3-third', 'd4-last'];
  const supersedes = [['supersedes', 'd2-second', 'd1-first']];
  const pair = await planWith({names, changes: supersedes});
  t.deepEqual(pair.gone, ['d1-first', 'd3-third'], 'the earlier alone of the pair');
  const chain = await planWith({
    names,
    changes: [...supersedes, ['supersedes', 'd3-third', 'd2-second']]
  });
  t.deepEqual(chain.gone, ['d1-first', 'd2-second'], 'of a chain, all but the ruling in force');
  const cited = await planWith({names, changes: supersedes, cited: 'By D1.'});
  t.deepEqual(
    cited.gone,
    ['d3-third'],
    'one that a current view cites stays, and so does the later'
  );
  const backwards = await planWith({names, changes: [['supersedes', 'd1-first', 'd2-second']]});
  t.deepEqual(backwards.gone, ['d3-third'], 'an earlier decision supersedes no later one');
  const byDesign = await planWith({names, changes: [['supersedes', '../design/x', 'd2-second']]});
  t.deepEqual(byDesign.gone, ['d1-first', 'd3-third'], 'nor does a note that is no decision');
  const unnumbered = {names: ['old', 'new', 'd4-last'], changes: [['supersedes', 'new', 'old']]};
  t.deepEqual(
    (await planWith({...unnumbered, ages: {old: DECISION_DAYS + 20}})).gone,
    ['old'],
    'with no numbers, the day it was made says which is later'
  );
  t.deepEqual((await planWith(unnumbered)).gone, [], 'and on one day, neither goes');
});

test('past the one-time move, a superseded decision goes at once, and none is due that changes a live one', async t => {
  const names = ['d1-first', 'd2-second', 'd3-third', 'd4-last'];
  const day = dayOf(TODAY, -DECISION_DAYS);
  const shipped = name => ({kind: 'implemented', note: `projects/p/decisions/${name}.md`, day});
  const marks = [{kind: 'backfill', day}, shipped('d2-second'), shipped('d3-third')];
  const ages = {'d1-first': 1};
  const later = await planWith({
    names,
    ages,
    marks,
    changes: [['supersedes', 'd2-second', 'd1-first']]
  });
  t.deepEqual(later, {gone: ['d1-first'], kept: [], due: ['d3-third']});
  const revised = await planWith({
    names,
    ages,
    marks,
    changes: [['revises', 'd2-second', 'd1-first']]
  });
  t.deepEqual(revised, {gone: [], kept: [], due: ['d3-third']});
});

test('after the first pass, a decision comes due 30 days after it was marked implemented', t => {
  const dir = 'projects/p/decisions';
  const old = `${dayOf(TODAY, -400)}T00:00:00Z`;
  const decisions = [
    {path: `${dir}/d5-shipped-long-ago.md`, created: old, inbound: null},
    {path: `${dir}/d6-shipped-lately.md`, created: old, inbound: null},
    {path: `${dir}/d7-never-marked.md`, created: old, inbound: null}
  ];
  const shipped = dayOf(TODAY, -DECISION_DAYS);
  const marks = [
    {kind: 'start', day: dayOf(TODAY, -100)},
    {kind: 'backfill', day: dayOf(TODAY, -100)},
    {kind: 'implemented', note: `${dir}/d5-shipped-long-ago.md`, day: shipped},
    {kind: 'implemented', note: `${dir}/d6-shipped-lately.md`, day: dayOf(TODAY, -1)}
  ];
  const plan = planOf({
    project: 'p',
    today: TODAY,
    lessons: [],
    decisions,
    marks,
    sessions: [],
    cited: new Set()
  });
  t.deepEqual(plan.decisions.due, [{path: `${dir}/d5-shipped-long-ago.md`, implemented: shipped}]);
  t.deepEqual(
    plan.decisions.archive,
    [],
    'after the one-time move, an unmarked decision waits for its mark'
  );
});

test('the plan counts the wraps since the start and those that marked a lesson used', t => {
  const sessions = [
    {kind: 'log', at: '2026-12-01T10:00:00Z', holder: 'h/1'},
    {kind: 'log', at: '2026-12-02T10:00:00Z', holder: 'h/2'},
    {kind: 'log', at: '2026-11-01T10:00:00Z', holder: 'h/0'}
  ];
  const marks = [
    {kind: 'start', day: '2026-11-15'},
    {kind: 'used', note: 'n', heading: '## H', day: '2026-12-01', holder: 'h/1'}
  ];
  const plan = planOf({
    project: 'p',
    today: TODAY,
    lessons: [],
    decisions: [],
    marks,
    sessions,
    cited: new Set()
  });
  t.deepEqual(plan.use, {wraps: 2, marking: 1});
});

test('gather asks for a few things at a time, however many notes the project has', async t => {
  const old = `${dayOf(TODAY, -60)}T00:00:00Z`;
  const many = (folder, nameOf) =>
    Array.from({length: 90}, (_, i) => ({
      recordId: `r${i}`,
      filePath: `projects/p/${folder}/${nameOf(i)}.md`,
      created: old
    }));
  const rows = {
    learnings: many('learnings', i => `subject-${i}`),
    decisions: many('decisions', i => `d${i + 1}-x`),
    stack: many('stack', i => `part-${i}`),
    plans: many('plans', i => `plan-${i}`)
  };
  const months = Array.from({length: 90}, (_, i) => ({
    path: `projects/p/data/sessions/${1950 + i}-01.jsonl`
  }));
  let open = 0;
  let most = 0;
  const answering = async answer => {
    most = Math.max(most, ++open);
    await new Promise(resolve => setTimeout(resolve, 1));
    --open;
    return answer;
  };
  const api = (_, path) => {
    const {pathname, searchParams} = new URL(path, 'http://h');
    if (pathname === '/data') {
      const items = months.filter(m => m.path.startsWith(searchParams.get('prefix')));
      return answering({items});
    }
    if (pathname !== '/sections') return answering({items: []});
    const [, , folder] = searchParams.get('filePrefix').split('/');
    const from = Number(searchParams.get('offset'));
    return answering({items: rows[folder].slice(from, from + 100), total: rows[folder].length});
  };
  const found = await gather({api, text: () => answering('## One\n'), project: 'p', today: TODAY});
  t.equal(found.lessons.length, 90);
  t.equal(found.decisions.filter(({inbound}) => inbound).length, 90, "each decision's links read");
  t.ok(most > 1 && most <= 12, `at most ${most} at once`);
});

test('gather asks for its parts together, and for what cites a decision only where it counts', async t => {
  const asked = [];
  const waves = [];
  let wave = null;
  // Requests that no answer came between are one wave.
  const answering = (path, answer) => {
    asked.push(path);
    if (wave === null) {
      wave = [];
      waves.push(wave);
      setTimeout(() => (wave = null), 5);
    }
    wave.push(path);
    return new Promise(resolve => setTimeout(() => resolve(answer), 10));
  };
  const api = (_, path) => {
    const {pathname, searchParams} = new URL(path, 'http://h');
    if (pathname === '/data')
      return answering(path, {items: [{path: `${searchParams.get('prefix')}2026-12.jsonl`}]});
    const folder = searchParams.get('filePrefix');
    return answering(path, {items: [{filePath: `${folder}one.md`, created: TODAY}], total: 1});
  };
  const text = path => answering(path, '## One\n');
  const about = {api, text, project: 'p', today: TODAY, links: false};
  const whole = await gather(about);
  t.ok(asked.includes('/notes/projects/p/feedback.md'));
  t.equal(waves.length, 4, waves.map(paths => paths.join(' ')).join('\n'));
  asked.length = 0;
  const {cited, ...counted} = await gather({...about, cites: false});
  t.deepEqual([...cited], []);
  t.notOk(asked.some(path => /feedback|plans/.test(path)));
  t.deepEqual({...counted, cited: whole.cited}, whole, 'the rest is the same');
});

test('gather reads the notes, the months, and the links; apply writes the marks and moves', async t => {
  const old = `${dayOf(TODAY, -60)}T00:00:00Z`;
  const server = await fakeServer({
    'GET /sections': ({url}) => {
      const prefix = url.searchParams.get('filePrefix');
      const rows =
        {
          'projects/p/learnings/': [
            {filePath: 'projects/p/learnings/_about.md'},
            {filePath: 'projects/p/learnings/_lead.md', title: 'p — Learnings (lead)'},
            {filePath: 'projects/p/learnings/tools.md', title: 'Tools'},
            {filePath: 'projects/p/learnings/one.md', title: 'One lesson'}
          ],
          'projects/p/plans/': [{filePath: 'projects/p/plans/plan.md'}],
          'projects/p/decisions/': [
            {recordId: 'r0', filePath: 'projects/p/decisions/_about.md', created: old},
            {recordId: 'rl', filePath: 'projects/p/decisions/_lead.md', created: old},
            {recordId: 'r1', filePath: 'projects/p/decisions/d1-a.md', created: old},
            {recordId: 'r2', filePath: 'projects/p/decisions/d2-b.md', created: old},
            {recordId: 'r3', filePath: 'projects/p/decisions/d3-c.md', created: old}
          ]
        }[prefix] ?? [];
      return {body: {items: rows, total: rows.length}};
    },
    'GET /notes/projects/p/learnings/tools.md': {body: '## Old lesson (2025-01-01)\n'},
    'GET /notes/projects/p/learnings/one.md': {body: 'It cost a day.\n'},
    'GET /notes/projects/p/learnings/_lead.md': {body: 'What this holds.\n'},
    'GET /notes/projects/p/feedback.md': {body: 'Per D2.'},
    'GET /notes/projects/p/plans/plan.md': {body: 'nothing cited'},
    'GET /data': ({url}) => {
      const path = 'projects/p/data/sessions/2026-12.jsonl';
      const items = path.startsWith(url.searchParams.get('prefix')) ? [{path}] : [];
      return {body: {count: items.length, items}};
    },
    'GET /data/projects/p/data/sessions/2026-12.jsonl': {
      body: '{"kind":"end","ended":"2026-12-01T00:00:00Z"}\n'
    },
    'GET /edges': {body: {items: [], total: 0}},
    'GET /sections/r1/backlinks': {
      body: {items: [{fromRecord: {filePath: 'projects/p/archive/x.md'}}]}
    },
    'GET /sections/r3/backlinks': {
      body: {items: [{fromRecord: {filePath: 'projects/p/plans/plan.md'}}]}
    },
    'POST /data/projects/p/data/notes/marks/2026-12.jsonl': {body: {}},
    'POST /notes/move': ({json}) =>
      json.from.endsWith('d1-a.md') ? {body: {}} : {status: 409, body: {}}
  });
  try {
    const api = async (method, path, body) => {
      const answer = await fetch(server.base + path, {
        method,
        body:
          body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
      });
      const text = await answer.text();
      if (answer.status >= 300) throw new Error(`${answer.status} on ${method} ${path}: ${text}`);
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    };
    const text = async path => {
      const answer = await fetch(server.base + path);
      return answer.status === 404 ? '' : answer.text();
    };
    const read = await gather({api, text, project: 'p', today: TODAY, agents: ''});
    t.deepEqual(
      read.lessons.map(l => l.heading),
      ['## Old lesson (2025-01-01)', '## One lesson'],
      'the _about.md is no piece, and the _lead.md no lesson'
    );
    t.equal(read.split, old.slice(0, 10), "the day of the decisions' _about.md");
    t.equal(read.sessions.length, 1, 'a month with no file reads as none');
    t.deepEqual(
      read.decisions.map(d => [d.path.slice(-7), d.inbound]),
      [
        ['d1-a.md', []],
        ['d2-b.md', null],
        ['d3-c.md', ['projects/p/plans/plan.md']]
      ],
      "neither the folder's _about.md nor its _lead.md is a decision; a link from the archive is no live link, and a cited decision is not asked"
    );
    const plan = planOf(read);
    t.deepEqual(
      plan.decisions.archive.map(d => d.path),
      ['projects/p/decisions/d1-a.md']
    );
    plan.decisions.archive.push({
      path: 'projects/p/decisions/d9-z.md',
      to: 'projects/p/archive/decisions/d9-z.md'
    });
    const now = new Date(`${TODAY}T12:00:00Z`);
    const held = await apply({api, plan, holder: 'h/s', now});
    t.deepEqual([held.moved, held.held], [[], 2], 'without decisions, the moves are held');
    const later = {...plan, first: false};
    const report = await apply({api, plan: later, holder: 'h/s', now, decisions: true});
    t.deepEqual(
      report.moved.map(m => m.from),
      ['projects/p/decisions/d1-a.md']
    );
    t.equal(report.failed.length, 1, 'a failed move is reported, and the rest go on');
    const posted = () =>
      server.requests
        .filter(r => r.method === 'POST' && r.path.endsWith('/marks/2026-12.jsonl'))
        .map(r => linesOf([r.body]).map(m => m.kind));
    t.deepEqual(
      posted(),
      [['start']],
      'moves that failed are left to the next pass, so no backfill'
    );
    const few = await apply({api, plan: later, holder: 'h/s', now, decisions: true, room: 1});
    t.deepEqual(
      [few.moved.length, few.failed.length, few.held],
      [1, 0, 1],
      'no more than the room'
    );
    t.deepEqual(posted(), [['start']], 'nor with some held');
    later.decisions.archive.pop();
    for (const less of [{waiting: 1}, {total: 0, archive: []}]) {
      const decisions = {...later.decisions, ...less};
      await apply({api, plan: {...later, decisions}, holder: 'h/s', now, decisions: true});
    }
    t.deepEqual(posted(), [['start']], 'nor while a young one waits, or before any is a note');
    const whole = await apply({api, plan: later, holder: 'h/s', now, decisions: true});
    t.deepEqual([whole.moved.length, whole.marks], [1, 1]);
    t.deepEqual(posted(), [['start'], ['backfill']], 'the backfill once every one has moved');
    t.ok(
      server.requests.findLastIndex(r => r.path === '/notes/move') <
        server.requests.findLastIndex(r => r.path.endsWith('/marks/2026-12.jsonl')),
      'after the last move'
    );
  } finally {
    await server.close();
  }
});

test('the command line plans a project and prints its counts; a usage error is a TypeError', async t => {
  const server = await fakeServer({
    'GET /notes/projects/': {body: {files: ['p/']}},
    'GET /sections': {body: {items: [], total: 0}},
    'GET /notes/projects/p/learnings.md': {body: '## One lesson\n'},
    'GET /data': {body: {count: 0, items: []}}
  });
  const dir = scratch();
  const env = {
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    XDG_STATE_HOME: join(dir, 'state'),
    XDG_CACHE_HOME: join(dir, 'cache')
  };
  try {
    const lines = [];
    const out = join(dir, 'plan.json');
    await run(['plan', 'p', '--out', out], {
      env,
      out: line => lines.push(line),
      now: () => new Date(`${TODAY}T12:00:00`)
    });
    t.matchString(
      lines.at(-1),
      /^p: first pass, 0 active days; lessons 1, stale 0, due 0; decisions 0/
    );
    t.equal(JSON.parse(readFileSync(out, 'utf8')).lessons.total, 1);
    await t.rejects(run(['plan'], {env}), TypeError);
  } finally {
    await server.close();
    removeAll(dir);
  }
});

test('the whole retirement waits while a bucket is at its live reserve, taking no lease', async t => {
  const bucket = available => ({available, capacity: 18000, perDay: 6000});
  const server = await fakeServer({
    'GET /system/status': {
      body: {ok: true, allowance: {liveReserve: 0.25, requests: bucket(9000), writes: bucket(4500)}}
    }
  });
  const dir = scratch();
  const env = {
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    XDG_STATE_HOME: join(dir, 'state'),
    XDG_CACHE_HOME: join(dir, 'cache')
  };
  try {
    const lines = [];
    await run(['all'], {env, out: line => lines.push(line)});
    t.deepEqual(lines, [
      'allowance: writes 4,500 of 18,000 left, at or under the 25% this account keeps for live work; the retirement waits for it to refill'
    ]);
    t.deepEqual(
      server.requests.map(r => r.path),
      ['/system/status'],
      'nothing read or written past the status'
    );
  } finally {
    await server.close();
    removeAll(dir);
  }
});

test('the whole retirement asks for a few things at a time, however many projects there are', async t => {
  const names = Array.from({length: 8}, (_, i) => `p${i}/`);
  const rowsIn = folder =>
    Array.from({length: 40}, (_, i) => ({
      recordId: `r${i}`,
      filePath: `${folder}n${i}.md`,
      created: `${TODAY}T00:00:00Z`
    }));
  let open = 0;
  let most = 0;
  const answering = async answer => {
    most = Math.max(most, ++open);
    await new Promise(resolve => setTimeout(resolve, 1));
    --open;
    return answer;
  };
  const api = (_, path) => {
    const {pathname, searchParams} = new URL(path, 'http://h');
    if (pathname === '/notes/projects/') return answering({files: names});
    if (pathname === '/data') {
      const folder = searchParams.get('prefix');
      return answering({
        items: Array.from({length: 40}, (_, i) => ({path: `${folder}${1980 + i}-01.jsonl`}))
      });
    }
    if (pathname !== '/sections') return answering({items: []});
    const items = Number(searchParams.get('offset')) ? [] : rowsIn(searchParams.get('filePrefix'));
    return answering({items, total: 40});
  };
  const rows = await retireAll({
    api,
    text: path => answering(path.endsWith('.jsonl') ? '' : '## One\n'),
    holder: 'h/s',
    today: TODAY
  });
  t.deepEqual(
    rows.map(({project, error}) => [project, error]),
    names.map(name => [name.slice(0, -1), undefined])
  );
  t.ok(most > 1 && most <= 12, `at most ${most} at once`);
});

test("every project's pass runs under the sweep's lease, skipping a project with no lessons or decisions", async t => {
  const server = await fakeServer({
    'GET /notes/projects/': {body: {files: ['a/', 'b/', 'readme.md']}},
    'GET /sections': {body: {items: [], total: 0}},
    'GET /notes/projects/a/learnings.md': {body: '## A lesson (2026-11-01)\n'},
    'GET /data': {body: {count: 0, items: []}},
    'POST /data/projects/a/data/notes/marks/2026-12.jsonl': {body: {}},
    'POST /leases/release': ({json}) => {
      server.leases.delete(json.resource);
      return {body: {status: 'released'}};
    }
  });
  try {
    const api = async (method, path, body) => {
      const answer = await fetch(server.base + path, {
        method,
        body:
          body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
      });
      const text = await answer.text();
      if (answer.status >= 300) throw new Error(`${answer.status} on ${method} ${path}: ${text}`);
      return JSON.parse(text);
    };
    const text = async path => {
      const answer = await fetch(server.base + path);
      return answer.status === 404 ? '' : answer.text();
    };
    const rows = await retireAll({
      api,
      text,
      holder: 'h/s',
      today: TODAY,
      now: () => new Date(`${TODAY}T12:00:00`)
    });
    t.deepEqual(
      rows.map(row => [row.project, row.lessons, row.marks]),
      [['a', 1, 1]],
      'b has nothing to retire and gets no mark'
    );
    t.equal(server.holderOf('sweep:account'), '', 'the lease given back');
    await api('POST', '/leases/claim', {
      resource: 'sweep:account',
      holder: 'other',
      ttlSeconds: 3600
    });
    await t.rejects(
      retireAll({api, text, holder: 'h/s', today: TODAY}),
      /another sweep runs in this account/
    );
  } finally {
    await server.close();
  }
});

test("the whole retirement moves the older decisions of its checkout's own project alone", async t => {
  const old = `${dayOf(TODAY, -60)}T00:00:00Z`;
  const decisionsOf = p =>
    ['d1-old', 'd2-in-agents', 'd3-in-claude', 'd4-linked', 'd0-replaced'].map((name, i) => ({
      recordId: `${p}${i + 1}`,
      filePath: `projects/${p}/decisions/${name}.md`,
      created: old
    }));
  const moves = [];
  const asked = [];
  const none = {body: {items: []}};
  const server = await fakeServer({
    'GET /system/status': {body: {ok: true}},
    'GET /projects/find': {body: {identity: 'github.com/example/repo', name: 'own', known: true}},
    'GET /notes/projects/': {body: {files: ['other/', 'own/']}},
    'GET /sections': ({url}) => {
      const p = /^projects\/(\w+)\/decisions\/$/.exec(url.searchParams.get('filePrefix'))?.[1];
      const items = p ? decisionsOf(p) : [];
      return {body: {items, total: items.length}};
    },
    'GET /data': {body: {count: 0, items: []}},
    'GET /edges': ({url}) => {
      asked.push(url.search);
      const items = ['own', 'other'].map(p => ({
        type: 'supersedes',
        from: {filePath: `projects/${p}/decisions/d3-in-claude.md`},
        to: {filePath: `projects/${p}/decisions/d0-replaced.md`}
      }));
      return {body: {items, total: items.length}};
    },
    'GET /sections/own1/backlinks': none,
    'GET /sections/own4/backlinks': {
      body: {items: [{fromRecord: {filePath: 'projects/own/queue/x.md'}}]}
    },
    'POST /data/projects/own/data/notes/marks/2026-12.jsonl': {body: {}},
    'POST /data/projects/other/data/notes/marks/2026-12.jsonl': {body: {}},
    'POST /notes/move': ({json}) => {
      moves.push(json);
      return {body: {}};
    },
    'POST /leases/release': ({json}) => {
      server.leases.delete(json.resource);
      return {body: {status: 'released'}};
    }
  });
  const dir = scratch();
  const repo = makeRepo(join(dir, 'repo'));
  writeFileSync(join(repo, 'AGENTS.md'), 'By D2.\n');
  writeFileSync(join(repo, 'CLAUDE.md'), '@AGENTS.md\n\nBy D3.\n');
  const env = {
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    XDG_STATE_HOME: join(dir, 'state'),
    XDG_CACHE_HOME: join(dir, 'cache')
  };
  const pass = async cwd => {
    const lines = [];
    await run(['all'], {
      env,
      cwd,
      out: line => lines.push(line),
      now: () => new Date(`${TODAY}T12:00:00`)
    });
    return lines;
  };
  try {
    const outside = await pass(dir);
    t.deepEqual([moves, asked], [[], []], 'outside a checkout, none, and no link read');
    t.matchString(
      outside.at(-1),
      /moved 0; up to 8 older decisions in other projects wait, .*: other 4, own 4$/
    );
    const lines = await pass(repo);
    t.deepEqual(
      moves,
      [
        {
          from: 'projects/own/decisions/d1-old.md',
          to: 'projects/own/archive/decisions/d1-old.md'
        },
        {
          from: 'projects/own/decisions/d0-replaced.md',
          to: 'projects/own/archive/decisions/d0-replaced.md'
        }
      ],
      'the one that neither instruction file cites and no live note links to, and the superseded one'
    );
    t.deepEqual(asked, ['?type=supersedes,revises&limit=100&offset=0'], 'the links read once');
    t.matchString(
      lines.at(-1),
      /moved 2; up to 4 older decisions in other projects wait, .*: other 4$/
    );
  } finally {
    await server.close();
    removeAll(dir);
  }
});

test('the whole retirement names the projects with something to say, then a total', t => {
  const row = (project, more = {}) => ({
    ...{project, first: false, activeDays: 40, lessons: 3, stale: 0, due: 0, decisions: 2},
    ...{decisionsDue: 0, moved: 0, failed: [], left: 0, elsewhere: 1},
    ...{use: {wraps: 4, marking: 2}, stack: 0, stackLog: false, marks: 0},
    ...more
  });
  const lines = retirementLines([
    row('quiet'),
    row('stale', {stale: 1, marks: 1}),
    row('due', {due: 1, elsewhere: 7}),
    row('first', {first: true, marks: 1}),
    row('log', {stack: 6, stackLog: true}),
    row('unmarked', {use: {wraps: 5, marking: 2}}),
    row('shipped', {decisionsDue: 3}),
    row('own', {
      ...{isOwn: true, decisions: 9, decisionsDue: 1, moved: 4, left: 2, elsewhere: 0},
      failed: [{from: 'projects/own/decisions/d1.md', error: '409 on POST /notes/move'}]
    }),
    {project: 'broken', error: '500 on GET /notes/projects/broken/'}
  ]);
  t.deepEqual(
    lines.map(line => line.split(':')[0]),
    ['stale', 'due', 'first', 'log', 'unmarked', 'shipped', 'own', 'broken', 'projects']
  );
  t.ok(
    lines[5].includes('; decisions 2, up to 3 due; wraps'),
    'the links that hold one are unread'
  );
  t.ok(
    lines[6].includes(
      "decisions 9, 1 due, 4 moved to projects/own/archive/decisions/, 2 left for the next pass by the account's live reserve, 1 not moved, the first for 409 on POST /notes/move;"
    ),
    lines[6]
  );
  t.ok(lines[0].includes('; decisions 2; wraps'), 'a project of another checkout: its count alone');
  t.equal(
    lines.at(-1),
    "projects: 8 passed, 1 not read; of those passed, 7 named above and 1 with nothing to say; lessons 24; decisions 23, moved 4; up to 13 older decisions in other projects wait, each for a sweep run from its own project's checkout: due 7, quiet 1, stale 1, first 1, log 1, 2 more"
  );
  t.deepEqual(retirementLines([]), [
    'projects: 0 passed, 0 not read; of those passed, 0 named above and 0 with nothing to say; lessons 0; decisions 0, moved 0'
  ]);
});

test('a stack with five or more dated entries reads as a log; dates cited as provenance do not', t => {
  const log = Array.from(
    {length: 6},
    (_, i) => `**Updated 2026-08-0${i + 1}.** Suite at ${i} tests.`
  );
  t.deepEqual(stackOf({notes: ['s.md'], text: ['## p stack', ...log].join('\n')}), {
    notes: 1,
    bytes: Buffer.byteLength(['## p stack', ...log].join('\n')),
    dated: 6,
    log: true
  });
  const view = [
    '- **Embedding process** (D44, 2026-09-14, `d97d488`): a forked child.',
    '- **Baselines** (D73, 2026-09-27, `08d86c4`): chunk hashes.',
    '## Releases (2026-11-01)'
  ].join('\n');
  t.match(stackOf({notes: ['s.md'], text: view}), {dated: 1, log: false});
  t.match(stackOf(), {notes: 0, log: false});
});

test('a stack kept as a log moves whole to the archive, each file keeping its record, then the view is written', async t => {
  const moves = [];
  const server = await fakeServer({
    'GET /sections': ({url}) => {
      const rows =
        url.searchParams.get('filePrefix') === 'projects/p/stack/'
          ? ['_about.md', '_lead.md', 'tiers.md'].map(name => ({
              filePath: `projects/p/stack/${name}`
            }))
          : [];
      return {body: {items: rows, total: rows.length}};
    },
    'POST /notes/move': ({json}) => {
      moves.push(json);
      return {body: {}};
    },
    'PUT /notes/projects/p/stack.md': {body: {}}
  });
  try {
    const api = async (method, path, body) => {
      const answer = await fetch(server.base + path, {method, body: body && JSON.stringify(body)});
      const text = await answer.text();
      if (answer.status >= 300) throw new Error(`${answer.status} on ${method} ${path}: ${text}`);
      return JSON.parse(text);
    };
    const text = async () => '';
    const view = {title: 'p — Stack', summary: 'What p uses now.', body: '- Node 26.\n'};
    const done = await archiveStack({api, text, project: 'p', day: TODAY, view});
    t.deepEqual(
      moves.map(m => m.to),
      ['_about.md', '_lead.md', 'tiers.md'].map(name => `projects/p/archive/stack-${TODAY}/${name}`)
    );
    t.equal(done.written, 'projects/p/stack.md');
    const put = server.requests.find(r => r.method === 'PUT');
    t.deepEqual(put.json, {
      frontmatter: {title: 'p — Stack', type: 'project', agent: {summary: 'What p uses now.'}},
      body: '- Node 26.\n'
    });
  } finally {
    await server.close();
  }
});

test('a project quiet for months still finds its start and every mark, however old', async t => {
  const marksFolder = 'projects/q/data/notes/marks';
  const months = {
    [`${marksFolder}/2025-01.jsonl`]:
      '{"kind":"start","day":"2025-01-10"}\n{"kind":"used","note":"projects/q/learnings.md","heading":"## A lesson","day":"2025-01-11"}\n'
  };
  const server = await fakeServer({
    'GET /sections': {body: {items: [], total: 0}},
    'GET /notes/projects/q/learnings.md': {body: '## A lesson\n'},
    'GET /data': ({url}) => {
      const prefix = url.searchParams.get('prefix');
      const items = Object.keys(months)
        .filter(path => path.startsWith(prefix))
        .map(path => ({path}));
      return {body: {count: items.length, items}};
    },
    [`GET /data/${marksFolder}/2025-01.jsonl`]: {body: months[`${marksFolder}/2025-01.jsonl`]}
  });
  try {
    const api = async (method, path) => {
      const answer = await fetch(server.base + path, {method});
      const text = await answer.text();
      if (answer.status >= 300) throw new Error(`${answer.status} on ${method} ${path}: ${text}`);
      return JSON.parse(text);
    };
    const text = async path => {
      const answer = await fetch(server.base + path);
      return answer.status === 404 ? '' : answer.text();
    };
    const read = await gather({api, text, project: 'q', today: TODAY, links: false});
    t.deepEqual(
      read.marks.map(m => m.kind),
      ['start', 'used'],
      'eleven empty months since hide nothing'
    );
    t.notOk(planOf(read).first, 'so the pass is no first pass, and no clock starts over');
  } finally {
    await server.close();
  }
});

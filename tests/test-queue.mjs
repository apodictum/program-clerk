import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import test from 'tape-six';
import {
  archiveItem,
  SOURCE_HELP,
  SOURCE_RE,
  fileItem,
  findItem,
  itemsFrom,
  listAll,
  listItems,
  moveItem,
  owedFrom,
  queueOf,
  readTrackers,
  slugOf,
  trackerLine,
  withOpenBlockers
} from '../plugins/program-clerk/scripts/lib/queue.mjs';
import {threadsToFile} from '../plugins/program-clerk/scripts/lib/digest.mjs';
import {FORGE_KINDS} from '../plugins/program-clerk/scripts/lib/forges/index.mjs';
import {run} from '../plugins/program-clerk/scripts/lib/queue-cli.mjs';
import {removeSpent} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {workFolder} from '../plugins/program-clerk/scripts/lib/sandbox.mjs';
import {fakeServer, hookEnv, makeRepo, removeAll, scratch, tempAt} from './helpers.mjs';

// The repositories a declaration names on the forge of `kind`.
const refsOf = (view, kind) => view.trackers.filter(e => e.kind === kind).map(e => e.ref);

test('a title as a file name: ASCII kebab-case, and a title with no ASCII letters named by its hash', t => {
  t.equal(slugOf('Fix the search, then ship!'), 'fix-the-search-then-ship');
  t.equal(slugOf('Ünïcödé café'), 'unicode-cafe', 'accented Latin keeps its letters');
  t.equal(slugOf('Fix 検索 in the API'), 'fix-in-the-api', 'the Latin part names it');
  const ru = slugOf('Исправить поиск по заметкам');
  const ja = slugOf('メモの検索を直す');
  t.matchString(ru, /^item-[0-9a-f]{8}$/);
  t.matchString(ja, /^item-[0-9a-f]{8}$/);
  t.notEqual(ru, ja, 'two such titles, two names');
  t.equal(slugOf('メモの検索を直す'), ja, 'one title, one name');
});

const note = (slug, frontmatter) => ({
  path: `projects/p/queue/${slug}.md`,
  title: slug,
  frontmatter
});

/** An API holding the notes of `projects/p/queue/`, recording each write. */
const fakeApi = (notes, {queue = true} = {}) => {
  const writes = [];
  const api = async (path, {method = 'GET', body} = {}) => {
    if (method === 'POST' && path === '/notes/query') {
      const items = notes.filter(n => n.path.startsWith(`${body.folder}/`));
      return {status: 200, text: JSON.stringify({items: items.slice(body.offset)})};
    }
    if (method === 'POST' && path === '/resolve') {
      const filePath = queue ? 'projects/p/queue/_about.md' : null;
      return {status: 200, text: JSON.stringify({items: [{filePath}]})};
    }
    if (method === 'PUT') {
      writes.push({path, body});
      return {status: 200, text: '{}'};
    }
    return {status: 404, text: '{}'};
  };
  return {api, writes};
};

test('no declaration: the queue is the primary tracker', t => {
  const view = readTrackers('p', undefined);
  t.equal(view.declared, false);
  t.equal(view.primary.role, 'primary');
  t.deepEqual(view.problems, []);
  t.deepEqual(refsOf(view, 'github'), []);
});

test('a declaration read, its problems named, its GitHub repositories listed', t => {
  const view = readTrackers('p', [
    {kind: 'github', ref: 'o/r', intake: 'triage'},
    {kind: 'bitbucket', ref: 'x'},
    {kind: 'linear', role: 'mirror', ref: 'ENG'}
  ]);
  t.deepEqual(refsOf(view, 'github'), ['o/r']);
  t.equal(view.trackers.find(x => x.kind === 'github').intake, 'triage');
  t.deepEqual(
    [/kind must be one of/, /mirror is called secondary now/, /no tracker is primary/].map(
      (re, k) => re.test(view.problems[k])
    ),
    [true, true, true],
    'its problems named'
  );
  t.equal(view.primary.kind, readTrackers('p', undefined).primary.kind, 'the queue stands in');
  const create = (...raw) => readTrackers('p', raw).trackers.map(e => e.create);
  const github = {kind: 'github', ref: 'o/r'};
  t.deepEqual(create({kind: 'vault'}, github), ['here', 'none'], 'where new work goes follows');
  t.deepEqual(
    create({kind: 'vault', role: 'primary'}, {...github, role: 'primary'}),
    ['here', 'none'],
    'for a second primary too'
  );
  t.deepEqual(create({kind: 'vault', create: 'none'}, github), ['none', 'none'], 'but for a word');
  t.deepEqual(readTrackers('p', 'x').problems.slice(0, 1), ['trackers must be a list']);
});

test('the queue in one query: its items, and its declaration from the folder note', async t => {
  const {api} = fakeApi([
    note('_about', {trackers: [{kind: 'github', ref: 'o/r', role: 'secondary'}]}),
    note('b', {title: 'Later.', section: 'backlog', priority: 1}),
    note('a', {title: 'Now.', section: 'active'}),
    note('c', {title: 'Sooner.', section: 'backlog', priority: 3})
  ]);
  const {notes, trackers} = await queueOf(api, 'p');
  t.deepEqual(
    itemsFrom(notes).map(i => i.title),
    ['Now.', 'Sooner.', 'Later.'],
    'by section, then priority'
  );
  t.deepEqual(refsOf(trackers, 'github'), ['o/r']);
});

test("a described tool's entry names its note, and the queue brings its description", async t => {
  const zzz = {
    path: 'tools/zzz.md',
    title: 'zzz',
    frontmatter: {
      title: 'ZZZ',
      type: 'meta',
      what: 'tickets',
      has: ['tickets', 'comments'],
      lacks: ['discussions'],
      links: {ticket: 'https://zzz.example/t/{id}', short: 'ZZZ-{id}', none: ''},
      read: {mcp: 'https://zzz.example/mcp', tools: ['get_ticket']}
    }
  };
  const {api} = fakeApi([
    note('_about', {
      trackers: [
        {kind: 'vault', role: 'primary'},
        {kind: 'tool', ref: 'zzz'},
        {kind: 'tool', ref: 'gone'}
      ]
    }),
    zzz
  ]);
  const {trackers} = await queueOf(api, 'p');
  const [found, missing] = trackers.trackers.filter(entry => entry.kind === 'tool');
  t.deepEqual(found.about, {
    name: 'zzz',
    title: 'ZZZ',
    what: 'tickets',
    has: ['tickets', 'comments'],
    lacks: ['discussions'],
    links: {ticket: 'https://zzz.example/t/{id}', short: 'ZZZ-{id}'},
    read: {mcp: 'https://zzz.example/mcp', tools: ['get_ticket'], cli: null}
  });
  t.equal(missing.about, null, 'a note that is missing');
  t.deepEqual(trackers.problems, []);
  const bad = readTrackers('p', [{kind: 'tool', ref: 'Z Z'}]);
  t.equal(bad.trackers.filter(entry => entry.kind === 'tool').length, 0);
  t.matchString(bad.problems[0], /tools\/<name>\.md: a lowercase name with hyphens/);
});

test('a github entry names an Enterprise host, which its link takes', t => {
  const view = readTrackers('p', [
    {kind: 'vault', role: 'primary'},
    {kind: 'github', ref: 'team/app', host: 'GitHub.Example.com'}
  ]);
  const entry = view.trackers.find(e => e.kind === 'github');
  t.equal(entry.host, 'github.example.com');
  t.equal(entry.url, 'https://github.example.com/team/app/issues');
  const bad = readTrackers('p', [{kind: 'github', ref: 'team/app', host: 'not a host'}]);
  t.matchString(bad.problems[0], /host must be a host name/);
});

test('a gitlab entry names a project through its groups, on gitlab.com or a host it names', t => {
  const view = readTrackers('p', [
    {kind: 'vault', role: 'primary'},
    {kind: 'gitlab', ref: 'group/sub/shop'},
    {kind: 'gitlab', ref: 'team/app', host: 'GitLab.Example.com'}
  ]);
  t.deepEqual(view.problems, []);
  t.deepEqual(
    view.trackers.filter(e => e.kind === 'gitlab').map(e => e.url),
    ['https://gitlab.com/group/sub/shop/-/issues', 'https://gitlab.example.com/team/app/-/issues']
  );
  t.deepEqual(refsOf(view, 'gitlab'), ['group/sub/shop', 'team/app']);
  t.deepEqual(refsOf(view, 'github'), []);
});

test('a forgejo entry is on Codeberg, or on a host it names', t => {
  const view = readTrackers('p', [
    {kind: 'vault', role: 'primary'},
    {kind: 'forgejo', ref: 'o/r'},
    {kind: 'forgejo', ref: 'team/app', host: 'git.example.com'}
  ]);
  t.deepEqual(view.problems, []);
  t.deepEqual(
    view.trackers.filter(e => e.kind === 'forgejo').map(e => e.url),
    ['https://codeberg.org/o/r/issues', 'https://git.example.com/team/app/issues']
  );
  t.deepEqual(refsOf(view, 'forgejo'), ['o/r', 'team/app']);
});

test('a gitea entry is on gitea.com, or on a host it names', t => {
  const view = readTrackers('p', [
    {kind: 'vault', role: 'primary'},
    {kind: 'gitea', ref: 'o/r'},
    {kind: 'gitea', ref: 'team/app', host: 'git.example.com'}
  ]);
  t.deepEqual(view.problems, []);
  t.deepEqual(
    view.trackers.filter(e => e.kind === 'gitea').map(e => e.url),
    ['https://gitea.com/o/r/issues', 'https://git.example.com/team/app/issues']
  );
  t.deepEqual(refsOf(view, 'gitea'), ['o/r', 'team/app']);
});

test('what the queue owes: tickets mirrored, the Inbox, and the Backlog filed since', t => {
  const owed = owedFrom(
    [
      note('m', {
        title: 'Mirror.',
        section: 'backlog',
        source: 'github o/r#1',
        filed: '2026-10-01'
      }),
      note('i', {title: 'Inbox.', section: 'inbox'}),
      note('n', {title: 'New.', section: 'backlog', filed: '2026-11-02'}),
      note('o', {title: 'Old.', section: 'backlog', filed: '2026-10-30'}),
      note('s', {
        title: 'Loop stalls recorded through today',
        section: 'backlog',
        filed: '2026-11-03'
      })
    ],
    '2026-11-01T12:00:00Z'
  );
  t.deepEqual(
    owed.map(o => [o.kind, o.title]),
    [
      ['upstream', 'Mirror.'],
      ['triage', 'Inbox.'],
      ['place', 'New.']
    ]
  );
  t.deepEqual(owedFrom([note('n', {section: 'backlog', filed: '2026-11-02'})], null), []);
});

test('filing: a new item gets the next sequence and a slug, the same source replaces its item', async t => {
  const {api, writes} = fakeApi([note('one', {title: 'One.', section: 'active', sequence_key: 4})]);
  const made = await fileItem(api, 'p', {
    title: 'GitHub: o/r #7 Fix.',
    section: 'inbox',
    source: 'github o/r#7',
    body: 'issue.new #7'
  });
  t.deepEqual(made, {path: 'projects/p/queue/github-o-r-7-fix.md', replaced: false});
  t.equal(writes[0].path, '/notes/projects/p/queue/github-o-r-7-fix.md');
  t.match(writes[0].body.frontmatter, {
    title: 'GitHub: o/r #7 Fix.',
    type: 'queue-item',
    section: 'inbox',
    sequence_key: 5,
    source: 'github o/r#7'
  });
  t.equal(writes[0].body.body, 'issue.new #7\n');

  const again = fakeApi([
    note('old', {
      title: 'Old title.',
      section: 'active',
      sequence_key: 2,
      source: 'github o/r#7',
      filed: '2026-10-01'
    })
  ]);
  const replaced = await fileItem(again.api, 'p', {
    title: 'GitHub: o/r #7 Renamed.',
    section: 'active',
    source: 'github o/r#7',
    body: 'issue.new #7'
  });
  t.deepEqual(replaced, {path: 'projects/p/queue/old.md', replaced: true});
  t.match(again.writes[0].body.frontmatter, {sequence_key: 2, filed: '2026-10-01'});
});

test('each new thread that /pickup finds on a forge is filed, once', async t => {
  const github = {
    repo: 'o/r',
    events: [
      {kind: 'discussion.new', number: 8},
      {kind: 'advisory.new', id: 'GHSA-abcd-1234-efgh'}
    ]
  };
  const gitlab = {repo: 'group/sub/shop', events: [{kind: 'pr.new', number: 7, sigil: '!'}]};
  const own = {github, gitlab};
  for (const kind of FORGE_KINDS) {
    const {repo, events} = own[kind] ?? {repo: 'o/r', events: []};
    const found = [
      {kind: 'issue.new', number: 6},
      ...(kind === 'gitlab' ? [] : [{kind: 'pr.new', number: 7}]),
      ...events
    ];
    const threads = threadsToFile(
      found.map(e => ({repo, title: 'New.', ...e})),
      [],
      'inbox',
      kind
    );
    t.equal(threads.length, found.length, `${kind}: every thread`);
    for (const thread of threads) {
      const {api, writes} = fakeApi([note('held', {title: 'Held.', source: thread.source})]);
      const {replaced} = await fileItem(api, 'p', thread).catch(error => ({
        replaced: error.message
      }));
      t.equal(replaced, true, `${thread.source}: again, it replaces its item`);
      t.equal(writes[0]?.body.frontmatter.source, thread.source);
    }
  }
});

test('a source names one ticket, in a form its tracker has', t => {
  const forms = [...SOURCE_HELP.matchAll(/'([^']+)'/g)].map(([, form]) => form);
  const named = new Set(forms.map(form => form.split(' ')[0]));
  t.deepEqual([...named].sort(), [...FORGE_KINDS, 'jira', 'linear'].sort());
  for (const form of forms) t.ok(SOURCE_RE.test(form.replace('GHSA-xxxx', 'GHSA-1a2b')), form);
  for (const source of [
    'gitlab shop#6',
    'gitlab group/shop',
    'gitlab group/shop#0',
    'gitlab group//shop#6',
    'github o/r!7',
    'github group/sub/shop#6',
    'forgejo o/r!7',
    'gitea o/r discussion#7',
    'bitbucket o/r#6',
    'gitlab group/shop#6 and more'
  ])
    t.notOk(SOURCE_RE.test(source), source);
});

test('filing again keeps what the item held, unless the caller names another', async t => {
  const held = {
    title: 'One.',
    section: 'watching',
    sequence_key: 4,
    priority: 2,
    source: 'github o/r#7',
    blocked_by: ['Two.']
  };
  const filed = async (item, kept = held) => {
    const {api, writes} = fakeApi([note('one', kept)]);
    await fileItem(api, 'p', {title: 'One.', body: 'again', ...item});
    return writes[0].body.frontmatter;
  };
  t.match(await filed({}), held, 'nothing named, nothing lost');
  t.match(await filed({source: null}), held, 'a null source names none');
  t.match(
    await filed({section: 'active', priority: 1, source: 'github o/r#8', blockedBy: ['Three.']}),
    {section: 'active', priority: 1, source: 'github o/r#8', blocked_by: ['Three.']}
  );
  const bare = await filed({}, {title: 'One.', sequence_key: 4, blocked_by: null});
  t.equal(bare.section, 'backlog', 'an item written by hand with no section');
  t.notOk('blocked_by' in bare, 'and with an empty blocker');
});

test('the script files again with the section, the priority, and the blocker the item had', async t => {
  const dir = scratch();
  const held = {title: 'A.', section: 'watching', sequence_key: 1, priority: 2, blocked_by: ['B.']};
  const server = await fakeServer({
    'POST /notes/query': ({json}) => ({
      body: {items: json.folder === 'projects/p/queue' ? [note('a', held)] : []}
    }),
    'POST /resolve': {body: {items: [{filePath: 'projects/p/queue/_about.md'}]}},
    'GET /notes/projects/': {body: {files: ['p/']}},
    'PUT /notes/projects/p/queue/a.md': {body: {}}
  });
  const env = {
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    XDG_CACHE_HOME: join(dir, 'cache'),
    XDG_STATE_HOME: join(dir, 'state')
  };
  try {
    await run(['file', 'p', '--title', 'A.', '--body', 'Why.'], {env, cwd: dir, out: () => {}});
    const put = server.requests.find(r => r.method === 'PUT');
    t.match(put.json.frontmatter, held);
  } finally {
    await server.close();
    removeAll(dir);
  }
});

test('filing passes on what the server says of an item past its size bound', async t => {
  const {api} = fakeApi([]);
  const path = 'projects/p/queue/big.md';
  const oversized = [{path, bytes: 29_990, bound: 20_480, remedy: 'trim it'}];
  const answering = async (route, o) =>
    route === `/notes/${path}` ? {status: 200, text: JSON.stringify({oversized})} : api(route, o);
  t.deepEqual(await fileItem(answering, 'p', {title: 'Big.', body: 'b'}), {
    path,
    replaced: false,
    oversized
  });
});

test('filing starts a queue where there is none, and refuses what is not an item', async t => {
  const {api, writes} = fakeApi([], {queue: false});
  await fileItem(api, 'p', {title: 'First.', body: 'b'});
  t.deepEqual(
    writes.map(w => w.path),
    [
      '/notes/projects/p/queue-archive/_about.md',
      '/notes/projects/p/queue/_about.md',
      '/notes/projects/p/queue/first.md'
    ]
  );
  await t.rejects(fileItem(api, 'p', {title: 'x', body: 'b', section: 'later'}), RangeError);
  await t.rejects(fileItem(api, 'p', {title: 'x', body: ' '}), TypeError);
  await t.rejects(fileItem(api, 'p', {title: 'x', body: 'b', source: 'github o/r'}), RangeError);
});

/**
 * An API that keeps what it is sent, as the server does: a PUT merges its frontmatter over the stored one.
 * `stored` maps a path to its `{frontmatter, body}`, `pageMax` caps a page, and `fails` answers a call in
 * its place, or undefined.
 */
const keepingApi = (stored, {pageMax = 500, fails = () => undefined} = {}) => {
  const json = value => ({status: 200, text: JSON.stringify(value)});
  const writes = {
    '/notes/edit': ({path, text}) => (stored.get(path).body += `\n${text}`),
    '/notes/move': ({from, to}) => {
      stored.set(to, stored.get(from));
      stored.delete(from);
    }
  };
  return async (path, {method = 'GET', body} = {}) => {
    const failed = fails(path, method);
    if (failed !== undefined) return failed;
    if (path === '/notes/query') {
      const all = [...stored]
        .filter(([at]) => at.startsWith(`${body.folder}/`))
        .map(([at, {frontmatter}]) => ({path: at, recordId: at, title: null, frontmatter}));
      const placeOf = ({frontmatter}) => frontmatter[body.sort] ?? Infinity;
      if (body.order === 'desc') all.sort((a, b) => placeOf(b) - placeOf(a));
      const items = all.slice(body.offset, body.offset + Math.min(pageMax, body.limit));
      return json({items, total: all.length});
    }
    if (path === '/resolve') {
      const placeOf = link => link.replace('queue.md', 'queue/_about.md');
      const items = body.wikilinks.map(placeOf);
      return json({items: items.map(at => ({filePath: stored.has(at) ? at : null}))});
    }
    if (path in writes) {
      writes[path](body);
      return json({});
    }
    if (method === 'PATCH') {
      const {frontmatter} = stored.get(path.slice('/sections/'.length, -'/fm'.length));
      for (const {op, path: key, value} of body.ops)
        if (op === 'remove') delete frontmatter[key.slice(1)];
        else frontmatter[key.slice(1)] = value;
      return json({});
    }
    const at = path.slice('/notes/'.length);
    if (method === 'PUT') {
      const frontmatter = {...stored.get(at)?.frontmatter, ...body.frontmatter};
      stored.set(at, {frontmatter, body: body.body});
      return json({});
    }
    return stored.has(at) ? {status: 200, text: stored.get(at).body} : {status: 404, text: '{}'};
  };
};

test('an archive that failed on the way writes nothing twice when it is run again', async t => {
  const FROM = 'projects/p/queue/a.md';
  const TO = 'projects/p/queue-archive/a.md';
  const trail = 'In 1.2.\n\nAnd in 1.3.';
  for (const step of ['/notes/edit', '/fm', '/notes/move'])
    for (const answer of [{status: 409, text: '{"code":"conflict"}'}, null]) {
      const stored = new Map([
        [FROM, {frontmatter: {title: 'A.', section: 'backlog', sequence_key: 1}, body: 'Why.\n'}]
      ]);
      let failing = true;
      const api = keepingApi(stored, {
        fails: path => (failing && path.endsWith(step) ? answer : undefined)
      });
      const archive = () => archiveItem(api, 'p', 'A.', {reason: 'shipped', trail});
      const label = `${step}, ${answer?.status ?? 'no answer'}`;
      await t.rejects(archive(), label);
      failing = false;
      t.deepEqual(await archive(), {path: TO, from: FROM}, label);
      const {body, frontmatter} = stored.get(TO);
      t.equal(body.split('**Shipped**').length, 2, `${label}: one trail`);
      t.match(frontmatter, {status: 'archived', close_reason: 'shipped'});
      t.notOk('section' in frontmatter || stored.has(FROM));
    }
});

test('an item that is closed already is named as closed, with its place', async t => {
  const TO = 'projects/p/queue-archive/a.md';
  const frontmatter = {title: 'A.', status: 'archived', closed_at: '2026-12-01', sequence_key: 1};
  const older = {...frontmatter, closed_at: '2026-11-01'};
  const api = keepingApi(
    new Map([
      [TO.replace('a.md', 'a-2.md'), {frontmatter: older, body: ''}],
      [TO, {frontmatter, body: ''}]
    ])
  );
  await t.rejects(
    archiveItem(api, 'p', 'A.', {reason: 'shipped'}),
    /^0 open items of p match "A\.": it is closed since 2026-12-01, at projects\/p\/queue-archive\/a\.md$/
  );
  await t.rejects(
    archiveItem(api, 'p', 'B.', {reason: 'shipped'}),
    /0 open items of p match "B\."$/
  );
});

test('filing again with a priority of 0 and no blocker takes both off the stored item', async t => {
  const at = 'projects/p/queue/one.md';
  const stored = new Map([
    ['projects/p/queue/_about.md', {frontmatter: {}, body: ''}],
    [
      at,
      {frontmatter: {title: 'One.', sequence_key: 1, priority: 2, blocked_by: ['Two.']}, body: ''}
    ]
  ]);
  const api = keepingApi(stored);
  await fileItem(api, 'p', {title: 'One.', body: 'again', priority: 0, blockedBy: []});
  const {frontmatter, body} = stored.get(at);
  t.notOk('priority' in frontmatter || 'blocked_by' in frontmatter);
  t.equal(body, 'again\n');
});

test("a queue's first filing that failed between its folder notes writes both when run again", async t => {
  for (const folder of ['queue', 'queue-archive']) {
    const stored = new Map();
    let failing = true;
    const api = keepingApi(stored, {
      fails: path =>
        failing && path === `/notes/projects/p/${folder}/_about.md` ? null : undefined
    });
    const file = () => fileItem(api, 'p', {title: 'First.', body: 'b'});
    await t.rejects(file());
    failing = false;
    await file();
    t.deepEqual(
      [...stored.keys()].toSorted(),
      ['queue-archive/_about.md', 'queue/_about.md', 'queue/first.md'].map(n => `projects/p/${n}`),
      folder
    );
  }
});

test('a folder is read whole, whatever a page holds', async t => {
  const item = i => ({
    frontmatter: {title: `N${i}.`, section: 'backlog', sequence_key: i},
    body: ''
  });
  const stored = new Map(
    Array.from({length: 45}, (_, i) => [`projects/p/queue/n${i}.md`, item(i)])
  );
  t.equal((await listItems(keepingApi(stored, {pageMax: 20}), 'p')).length, 45);
});

/** An API over a few projects' queue notes, with the item writes the commands make. */
const queueApi = () => {
  const notes = [
    {
      path: 'projects/p/queue/_about.md',
      title: 'p — Queue',
      frontmatter: {
        type: 'meta',
        trackers: [
          {kind: 'vault', role: 'primary'},
          {kind: 'github', ref: 'o/r', intake: 'triage'}
        ]
      }
    },
    {...note('a', {title: 'A.', section: 'backlog', sequence_key: 1}), recordId: 'ra'},
    {...note('b', {title: 'B.', section: 'active', sequence_key: 2, priority: 1}), recordId: 'rb'},
    {
      path: 'projects/q/queue/c.md',
      title: 'c',
      recordId: 'rc',
      frontmatter: {title: 'C.', section: 'inbox', sequence_key: 1}
    },
    {
      path: 'projects/p/queue-archive/old.md',
      title: 'old',
      frontmatter: {title: 'Old.', status: 'archived', sequence_key: 7}
    }
  ];
  const calls = [];
  const api = async (path, {method = 'GET', body} = {}) => {
    calls.push({method, path, body});
    if (method === 'GET' && path === '/notes/projects/') {
      return {status: 200, text: JSON.stringify({files: ['_about.md', 'p/', 'q/', 'r/']})};
    }
    if (method === 'POST' && path === '/resolve') {
      const items = body.wikilinks.map(w => ({
        filePath:
          w === 'projects/r/queue.md'
            ? 'projects/r/queue.md'
            : w.replace('queue.md', 'queue/_about.md')
      }));
      return {status: 200, text: JSON.stringify({items})};
    }
    if (method === 'POST' && path === '/notes/query') {
      const items = notes.filter(
        n =>
          n.path.startsWith(`${body.folder}/`) &&
          Object.entries(body.match ?? {}).every(([k, v]) => n.frontmatter[k] === v)
      );
      return {status: 200, text: JSON.stringify({items: items.slice(body.offset)})};
    }
    if (method === 'GET' && !notes.some(n => path === `/notes/${n.path}`))
      return {status: 404, text: '{}'};
    return {status: 200, text: '{}'};
  };
  return {api, calls};
};

test('listing: one project in order, a section alone, and every project with a queue folder', async t => {
  const {api} = queueApi();
  t.deepEqual(
    (await listItems(api, 'p')).map(i => i.title),
    ['B.', 'A.']
  );
  t.deepEqual(
    (await listItems(api, 'p', {section: 'backlog'})).map(i => i.title),
    ['A.']
  );
  const all = await listAll(api);
  t.deepEqual(
    all.map(i => `${i.project} ${i.title}`),
    ['q C.', 'p B.', 'p A.'],
    'r has one queue note, which is not a folder, so it is left out'
  );
  t.deepEqual(
    (await listAll(api, {section: 'active'})).map(i => i.title),
    ['B.']
  );
  t.deepEqual(
    (await listAll(api, {priority: 0, limit: 1})).map(i => i.title),
    ['C.']
  );
});

test('a section is named in any letter case, and a name that is none is refused', async t => {
  const {api, calls} = queueApi();
  t.deepEqual(
    (await listItems(api, 'p', {section: 'Backlog'})).map(i => i.title),
    ['A.']
  );
  t.deepEqual(
    (await listAll(api, {section: 'ACTIVE'})).map(i => i.title),
    ['B.']
  );
  t.deepEqual(await moveItem(api, 'p', 'A.', {section: 'Watching'}), {
    path: 'projects/p/queue/a.md',
    section: 'watching'
  });
  t.deepEqual(calls.at(-1).body.ops, [{op: 'set', path: '/section', value: 'watching'}]);
  await fileItem(api, 'p', {title: 'New.', body: 'b', section: 'Inbox'});
  t.equal(calls.at(-1).body.frontmatter.section, 'inbox', 'written as the notes have it');

  calls.length = 0;
  const section = 'backlgo';
  await t.rejects(listItems(api, 'p', {section}), RangeError, 'never an empty list');
  await t.rejects(listAll(api, {section}), RangeError);
  await t.rejects(fileItem(api, 'p', {title: 'x', body: 'b', section}), RangeError);
  await t.rejects(moveItem(api, 'p', 'A.', {section}), /backlog, watching; got: backlgo/);
  await t.rejects(moveItem(api, 'p', 'A.', {}), /names its section, its priority, or its blocker/);
  t.deepEqual(calls, [], 'refused before any call');
});

test('moving sets the section and the priority; archiving trails, closes, and moves the note', async t => {
  const {api, calls} = queueApi();
  t.deepEqual(await moveItem(api, 'p', 'A.', {section: 'active', priority: 2}), {
    path: 'projects/p/queue/a.md',
    section: 'active'
  });
  t.deepEqual(calls.at(-1), {
    method: 'PATCH',
    path: '/sections/ra/fm',
    body: {
      ops: [
        {op: 'set', path: '/section', value: 'active'},
        {op: 'set', path: '/priority', value: 2}
      ]
    }
  });
  await moveItem(api, 'p', 'b', {section: 'backlog', priority: 0});
  t.deepEqual(calls.at(-1).body.ops[1], {op: 'remove', path: '/priority'});
  t.deepEqual(
    await moveItem(api, 'p', 'A.', {priority: 3}),
    {path: 'projects/p/queue/a.md', section: 'backlog'},
    'a priority alone keeps the section'
  );
  t.deepEqual(calls.at(-1).body.ops, [{op: 'set', path: '/priority', value: 3}]);
  await t.rejects(moveItem(api, 'p', 'A.', {section: 'later'}), RangeError);
  await t.rejects(moveItem(api, 'p', 'Nothing.', {section: 'active'}), /0 open items of p match/);

  calls.length = 0;
  const day = new Date().toISOString().slice(0, 10);
  t.deepEqual(await archiveItem(api, 'p', 'A.', {reason: 'shipped', trail: 'abc1234.'}), {
    path: 'projects/p/queue-archive/a.md',
    from: 'projects/p/queue/a.md'
  });
  const writes = calls.filter(c => c.method !== 'GET' && c.path !== '/notes/query');
  t.deepEqual(writes[0], {
    method: 'POST',
    path: '/notes/edit',
    body: {path: 'projects/p/queue/a.md', op: 'append', text: `**Shipped** ${day}. abc1234.\n`}
  });
  t.deepEqual(writes[1].body.ops, [
    {op: 'set', path: '/status', value: 'archived'},
    {op: 'set', path: '/closed_at', value: day},
    {op: 'set', path: '/close_reason', value: 'shipped'},
    {op: 'remove', path: '/section'},
    {op: 'set', path: '/sequence_key', value: 8}
  ]);
  t.deepEqual(writes[2], {
    method: 'POST',
    path: '/notes/move',
    body: {from: 'projects/p/queue/a.md', to: 'projects/p/queue-archive/a.md'}
  });
  await t.rejects(archiveItem(api, 'p', 'A.', {reason: 'done'}), RangeError);
});

test("an item with no title goes by its file's name, and one titled by a number by that", async t => {
  for (const [title, name] of [
    [undefined, 'by-hand'],
    [null, 'by-hand'],
    [2026, '2026']
  ]) {
    const item = {
      path: 'projects/p/queue/by-hand.md',
      recordId: 'r',
      title: null,
      frontmatter: {type: 'queue-item', section: 'backlog', title}
    };
    const writes = [];
    const api = async (path, {method = 'GET', body} = {}) => {
      if (method !== 'GET' && path !== '/notes/query') writes.push(path);
      const items = body?.folder === 'projects/p/queue' ? [item] : [];
      if (path.startsWith('/notes/projects/p/queue-archive/')) return {status: 404, text: ''};
      return {status: 200, text: JSON.stringify(path === '/notes/query' ? {items} : {})};
    };
    t.equal((await listItems(api, 'p'))[0].title, name);
    t.deepEqual(await findItem(api, 'p', name), {path: item.path, title: name});
    const {path} = await archiveItem(api, 'p', 'by-hand', {reason: 'shipped'});
    t.equal(path, `projects/p/queue-archive/${name}.md`);
    t.deepEqual(writes, ['/notes/edit', '/sections/r/fm', '/notes/move']);
  }
});

test('an item is not marked archived when its new place is not known', async t => {
  const writes = [];
  const api = async (path, {body} = {}) => {
    if (path !== '/notes/query') writes.push(path);
    return body.folder === 'projects/p/queue'
      ? {status: 200, text: JSON.stringify({items: [note('a', {title: 'A.', section: 'backlog'})]})}
      : {status: 500, text: 'down'};
  };
  await t.rejects(
    archiveItem(api, 'p', 'a', {reason: 'shipped'}),
    /query projects\/p\/queue-archive/
  );
  t.deepEqual(writes, []);
});

test('the tracker line names the queue, the primary, and each secondary with its intake', t => {
  t.equal(trackerLine(readTrackers('p', undefined)), 'queue');
  t.equal(
    trackerLine(
      readTrackers('p', [
        {kind: 'vault', role: 'primary'},
        {kind: 'github', ref: 'o/r', intake: 'triage'},
        {kind: 'linear', ref: 'ENG'}
      ])
    ),
    'queue (primary); secondary: github o/r (triage), linear ENG'
  );
  t.equal(trackerLine(readTrackers('p', [{kind: 'jira', ref: 'VS', role: 'primary'}])), 'jira VS');
});

test('the script: each command through the API with the key, its output, and no key refused', async t => {
  const dir = scratch();
  const server = await fakeServer({
    'GET /notes/projects/': {body: {files: ['p/']}},
    'POST /notes/query': ({json}) => ({
      body: {
        items:
          json.folder === 'projects/p/queue' && !json.match
            ? [
                {...note('a', {title: 'A.', section: 'backlog', sequence_key: 1}), recordId: 'ra'},
                {
                  path: 'projects/p/queue/_about.md',
                  title: 'about',
                  frontmatter: {type: 'meta', trackers: [{kind: 'linear', ref: 'ENG'}]}
                }
              ]
            : []
      }
    }),
    'POST /resolve': {body: {items: [{filePath: 'projects/p/queue/_about.md'}]}},
    'PUT /notes/projects/p/queue/new-one.md': {body: {}},
    'PATCH /sections/ra/fm': {body: {}}
  });
  const env = {
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    XDG_CACHE_HOME: join(dir, 'cache'),
    XDG_STATE_HOME: join(dir, 'state')
  };
  try {
    const lines = [];
    const queue = argv => run(argv, {env, cwd: dir, out: line => lines.push(line)});
    await queue(['list', 'p']);
    t.deepEqual(lines, ['backlog\t0\tA.', '1 items']);
    lines.length = 0;
    const {'GET /leases': leases} = server.routes;
    server.routes['GET /leases'] = {status: 500, body: {code: 'broken'}};
    await t.rejects(
      queue(['list', 'p']),
      /^Who holds the items could not be read: 500 on GET \/leases\?/
    );
    server.routes['GET /leases'] = leases;
    t.deepEqual(lines, [], 'no list that shows a taken item as free');
    const folder = join(dir, 'tmp.q7RkZ2mN4x');
    mkdirSync(folder);
    const body = join(folder, 'body.txt');
    writeFileSync(body, 'Why it waits.\n');
    await queue(['file', 'p', '--title', 'New one.', '--body-file', body]);
    t.notOk(
      existsSync(folder),
      'the body served: it and its empty folder go, under the temp folder'
    );
    t.deepEqual(JSON.parse(lines[0]), {path: 'projects/p/queue/new-one.md', replaced: false});
    const put = server.requests.find(r => r.method === 'PUT');
    t.match(put.json, {
      frontmatter: {title: 'New one.', section: 'backlog'},
      body: 'Why it waits.\n'
    });
    t.equal(put.auth, 'Bearer test-key');
    lines.length = 0;
    await queue(['move', 'p', 'a', '--section', 'active']);
    t.deepEqual(JSON.parse(lines[0]), {path: 'projects/p/queue/a.md', section: 'active'});
    lines.length = 0;
    await queue(['move', 'p', 'a', '--priority', '2']);
    t.deepEqual(server.requests.at(-1).json, {ops: [{op: 'set', path: '/priority', value: 2}]});
    lines.length = 0;
    await queue(['trackers', 'p']);
    t.deepEqual(lines, [
      'queue (primary); secondary: linear ENG',
      'problem: no tracker is primary; the queue is'
    ]);
    await queue(['list', 'p', '--section', 'Backlog']);
    t.deepEqual(server.requests.findLast(r => r.path === '/notes/query')?.json.match, {
      section: 'backlog'
    });
    await t.rejects(queue(['list', 'p', '--section', 'backlgo']), /a section is one of/);
    await t.rejects(queue(['all', '--section', 'backlgo']), /a section is one of/);
    await t.rejects(queue(['list']), /usage/);
    await t.rejects(
      queue(['move', 'p', 'a', '--section', 'active', '--priority', 'high']),
      /whole number/
    );
    await t.rejects(run(['list', 'p'], {env: {...env, PROGRAM_CLERK_KEY: ''}}), /no key/);
  } finally {
    await server.close();
    removeAll(dir);
  }
});

test('an item is named by a title that starts as an option does, in each command that takes one', async t => {
  const dir = scratch();
  const title = "--report mixes the playbook's whole output";
  const server = await fakeServer({
    'GET /notes/projects/': {body: {files: ['p/']}},
    'POST /notes/query': ({json}) => ({
      body: {
        items:
          json.folder === 'projects/p/queue' && !json.match
            ? [{...note('a', {title, section: 'backlog', sequence_key: 1}), recordId: 'ra'}]
            : []
      }
    }),
    'PATCH /sections/ra/fm': {body: {}}
  });
  const env = {
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    XDG_CACHE_HOME: join(dir, 'cache'),
    XDG_STATE_HOME: join(dir, 'state')
  };
  const lines = [];
  const queue = argv => run(argv, {env, cwd: dir, out: line => lines.push(line)});
  try {
    await queue(['move', 'p', title, '--section', 'watching']);
    t.deepEqual(JSON.parse(lines[0]), {path: 'projects/p/queue/a.md', section: 'watching'});
    for (const [command, ...options] of [
      ['move', '--section', 'active'],
      ['archive', '--reason', 'shipped'],
      ['take'],
      ['release']
    ]) {
      await t.rejects(
        queue([command, 'p', '--other text', ...options]),
        /^0 open items of p match "--other text"$/,
        command
      );
      await t.rejects(
        queue([command, 'p', ...options, '--json']),
        /^name the item, by its title or its file's name\nusage:/,
        `${command} with no item`
      );
    }
  } finally {
    await server.close();
    removeAll(dir);
  }
});

test('an item filed from another project names it, and keeps the name', async t => {
  const dir = scratch();
  const items = [];
  const server = await fakeServer({
    'GET /notes/projects/': {body: {files: ['shop/', 'blog/']}},
    'POST /notes/query': ({json}) => ({
      body: {items: json.folder === 'projects/blog/queue' && !json.offset ? items : []}
    }),
    'POST /resolve': ({json}) => ({
      body: {items: json.wikilinks.map(link => ({filePath: link.replace('.md', '/_about.md')}))}
    }),
    'PUT /notes/*': ({url, json}) => {
      const path = url.pathname.slice('/notes/'.length);
      const at = items.findIndex(item => item.path === path);
      items.splice(at < 0 ? items.length : at, 1, {path, recordId: path, ...json});
      return {body: {}};
    }
  });
  const env = hookEnv(dir, server.base);
  const [shop, blog, unknown] = ['shop', 'blog', 'unknown'].map(name => makeRepo(join(dir, name)));
  server.projects.set('github.com/example/shop', 'shop');
  server.projects.set('github.com/example/blog', 'blog');
  const lines = [];
  const queue = (cwd, argv) => run(argv, {env, cwd, out: line => lines.push(line)});
  const file = (cwd, title) => queue(cwd, ['file', 'blog', '--title', title, '--body', 'Why.']);
  const fromOf = title => items.find(i => i.frontmatter.title === title).frontmatter.filed_from;
  try {
    await file(shop, 'From shop.');
    t.equal(fromOf('From shop.'), 'shop');
    await file(blog, 'Own.');
    t.equal(fromOf('Own.'), undefined, 'none in the project itself');
    await file(unknown, 'From a checkout on no record.');
    t.equal(fromOf('From a checkout on no record.'), undefined);
    await file(dir, 'From no checkout.');
    t.equal(fromOf('From no checkout.'), undefined);
    await file(blog, 'From shop.');
    t.equal(fromOf('From shop.'), 'shop', 'kept when the item is written again');
    lines.length = 0;
    await queue(blog, ['list', 'blog']);
    t.equal(lines[0], 'backlog\t0\tFrom shop.\tfrom shop');
    lines.length = 0;
    await queue(blog, ['all']);
    t.ok(lines.includes('blog\tbacklog\t0\tFrom shop.\tfrom shop'), lines.join('\n'));
  } finally {
    await server.close();
    removeAll(dir);
  }
});

test('a blocker named by its path holds while that item is open, whoever closes it', async t => {
  const [open, closed, gone] = ['q/queue/open', 'p/queue/closed', 'q/queue/gone'].map(
    name => `projects/${name}.md`
  );
  const asked = [];
  const api = async (path, {method, body}) => {
    asked.push(`${method} ${path} ${body.wikilinks.length}`);
    const now = {[open]: open, [closed]: 'projects/p/queue-archive/closed.md'};
    const items = body.wikilinks.map(link => ({filePath: now[link] ?? null}));
    return {status: 200, text: JSON.stringify({items})};
  };
  const items = [[], [closed, open], [closed], [gone], ['Written by hand.']].map(blocked_by => ({
    title: 'T.',
    blocked_by
  }));
  t.deepEqual(
    (await withOpenBlockers(api, items)).map(i => i.blocked_by),
    [[], [open], [], [], ['Written by hand.']],
    'one that is no path holds until someone takes it off'
  );
  t.deepEqual(asked, ['POST /resolve 3'], 'one read, each path in it once');
  asked.length = 0;
  const free = [{title: 'T.', blocked_by: []}];
  t.equal(await withOpenBlockers(api, free), free);
  t.deepEqual(asked, [], 'and none where nothing is blocked');
  t.deepEqual(
    itemsFrom([note('a', {title: 'A.', section: 'backlog', blocked_by: 'One.'})])[0].blocked_by,
    ['One.'],
    'a list, however it was written'
  );
});

test("the script names a blocker by its item's path, and lists an item with what blocks it", async t => {
  const dir = scratch();
  const [roof, shed, well] = ['shop/queue/roof', 'shop/queue/shed', 'farm/queue/well'].map(
    name => `projects/${name}.md`
  );
  const items = [
    {path: roof, recordId: 'roof', frontmatter: {title: 'Mend the roof.', section: 'backlog'}},
    {path: shed, recordId: 'shed', frontmatter: {title: 'Paint the shed.', section: 'watching'}},
    {path: well, recordId: 'well', frontmatter: {title: 'Dig a well.', section: 'backlog'}}
  ];
  const server = await fakeServer({
    'GET /notes/projects/': {body: {files: ['shop/', 'farm/']}},
    'POST /notes/query': ({json}) => ({
      body: {items: items.filter(i => i.path.startsWith(`${json.folder}/`)).slice(json.offset)}
    }),
    'POST /resolve': ({json}) => ({
      body: {
        items: json.wikilinks.map(link => ({
          filePath: items.find(i => i.path === link)?.path ?? link.replace('.md', '/_about.md')
        }))
      }
    }),
    // As the server patches: `set` takes a scalar alone, and `add` a member a list doesn't have yet.
    'PATCH /sections/shed/fm': ({json}) => {
      const {frontmatter} = items[1];
      if (json.ops.some(({op, value}) => op === 'set' && typeof value === 'object'))
        return {status: 400, body: {code: 'badRequest'}};
      for (const {op, path, value} of json.ops) {
        const key = path.slice(1);
        if (op === 'set') frontmatter[key] = value;
        else frontmatter[key] = [...new Set([...(frontmatter[key] ?? []), value])];
      }
      return {body: {}};
    },
    'PUT /notes/projects/shop/queue/hang-a-gutter.md': ({json}) => {
      items.push({path: 'projects/shop/queue/hang-a-gutter.md', recordId: 'gutter', ...json});
      return {body: {}};
    }
  });
  const env = hookEnv(dir, server.base);
  const lines = [];
  const queue = argv => run(argv, {env, cwd: dir, out: line => lines.push(line)});
  try {
    await queue(['move', 'shop', 'shed', '--section', 'backlog', '--blocked-by', 'Mend the roof.']);
    t.deepEqual(items[1].frontmatter.blocked_by, [roof], 'by its title, in the same project');
    t.equal(items[1].frontmatter.section, 'backlog', 'moved in the same write');
    await queue(['move', 'shop', 'shed', '--blocked-by', well]);
    t.deepEqual(
      items[1].frontmatter.blocked_by,
      [roof, well],
      "by its path, in another project's, beside the one it had"
    );
    const gutter = ['file', 'shop', '--title', 'Hang a gutter.', '--body', 'Why.'];
    await queue([...gutter, '--blocked-by', 'roof']);
    t.deepEqual(items.at(-1).frontmatter.blocked_by, [roof], "by its file's name");
    const written = server.requests.filter(r => r.method === 'PATCH' || r.method === 'PUT').length;
    for (const ref of ['Mend the rof.', 'projects/farm/queue/wel.md']) {
      await t.rejects(
        queue([...gutter, '--blocked-by', ref]),
        /^0 open items of (?:shop|farm) match/
      );
      await t.rejects(queue(['move', 'shop', 'shed', '--blocked-by', ref]), /^0 open items of/);
    }
    t.equal(
      server.requests.filter(r => r.method === 'PATCH' || r.method === 'PUT').length,
      written,
      'a blocker no open item answers to is refused before any write'
    );
    lines.length = 0;
    await queue(['list', 'shop']);
    t.deepEqual(lines, [
      'backlog\t0\tMend the roof.',
      `backlog\t0\tPaint the shed.\tblocked by ${roof}, ${well}`,
      `backlog\t0\tHang a gutter.\tblocked by ${roof}`,
      '3 items'
    ]);
    items.splice(0, 1);
    lines.length = 0;
    await queue(['list', 'shop']);
    t.equal(lines[1], 'backlog\t0\tHang a gutter.', 'free once its blocker is closed');
  } finally {
    await server.close();
    removeAll(dir);
  }
});

test('a spent input goes, with the folder made for it once empty, only under the temp folder', t => {
  const root = scratch();
  const outside = scratch();
  const undo = tempAt(outside);
  try {
    const one = join(root, 'tmp.q7RkZ2mN4x');
    mkdirSync(one);
    writeFileSync(join(one, 'f.json'), '{}');
    t.ok(removeSpent(join(one, 'f.json'), {temp: root}));
    t.notOk(existsSync(one), 'the folder, empty, goes too');
    const two = join(root, 'tmp.Ab3dE6');
    mkdirSync(two);
    writeFileSync(join(two, 'f.json'), '{}');
    writeFileSync(join(two, 'other.txt'), 'x');
    t.ok(removeSpent(join(two, 'f.json'), {temp: root}));
    t.ok(existsSync(join(two, 'other.txt')), 'a folder with more in it stays');
    const ours = workFolder({OPENCODE_SESSION_ID: 'ses_a'});
    t.equal(dirname(ours), join(tmpdir(), 'opencode'), 'where that agent writes unasked');
    writeFileSync(join(ours, 'f.json'), '{}');
    t.ok(removeSpent(join(ours, 'f.json')));
    t.notOk(existsSync(ours), "and one of the plugin's own");
    for (const name of ['scratchpad', 'tmp.one', 'my.tmp.Ab3dE6']) {
      const own = join(root, name);
      mkdirSync(own);
      writeFileSync(join(own, 'f.json'), '{}');
      t.ok(removeSpent(join(own, 'f.json'), {temp: root}));
      t.deepEqual(readdirSync(own), [], `${name}, which \`mktemp -d\` did not name, stays, empty`);
    }
    const temp = join(root, 'tmp.Gh5jK8');
    mkdirSync(temp);
    writeFileSync(join(temp, 'f.json'), '{}');
    t.ok(removeSpent(join(temp, 'f.json'), {temp}));
    t.ok(existsSync(temp), 'nor does the temp folder itself go, whatever its name');
    writeFileSync(join(root, 'loose.json'), '{}');
    t.ok(removeSpent(join(root, 'loose.json'), {temp: root}));
    t.ok(existsSync(root), 'the temp folder itself stays');
    writeFileSync(join(outside, 'kept.md'), 'mine');
    t.notOk(
      removeSpent(join(outside, 'kept.md'), {temp: root}),
      'a file outside it is no input to remove'
    );
    t.ok(existsSync(join(outside, 'kept.md')));
    t.notOk(removeSpent(join(root, 'none.json'), {temp: root}), 'nor one not there');
    t.notOk(removeSpent(undefined), 'nor none named');
  } finally {
    undo();
    removeAll(root);
    removeAll(outside);
  }
});

test("/ingest triages the checkout's Inbox after the raw notes, and elsewhere names the Inboxes", t => {
  const skill = readFileSync(
    new URL('../plugins/program-clerk/skills/ingest/SKILL.md', import.meta.url),
    'utf8'
  ).replace(/\s+/g, ' ');
  t.notOk(/drafts waiting" and stop/.test(skill), 'no ready notes still leaves the Inbox to do');
  t.matchString(skill, /scripts\/handoff\.mjs" who/, "the checkout's project, from who");
  t.matchString(skill, /queue\.mjs" list <project> --section inbox/);
  t.matchString(skill, /skills\/queue\/SKILL\.md` § The Inbox/, "the queue skill's own steps");
  t.matchString(skill, /queue\.mjs" all --section inbox/, 'outside a checkout, every Inbox');
  const release = skill.indexOf('## 4. Release every batch');
  t.ok(release > -1 && release < skill.indexOf("## 5. Triage the project's Inbox"), 'after them');
});

test('every queue is read a few at a time, a section by the server alone', async t => {
  const names = Array.from({length: 15}, (_, i) => `p${String(i).padStart(2, '0')}`);
  const asked = [];
  let atOnce = 0;
  let most = 0;
  const api = async (path, {body} = {}) => {
    const json = value => ({status: 200, text: JSON.stringify(value)});
    if (path === '/notes/projects/') return json({files: names.map(name => `${name}/`)});
    if (path === '/resolve')
      return json({
        items: body.wikilinks.map(link => ({filePath: link.replace('queue.md', 'queue/_about.md')}))
      });
    asked.push(body.match);
    most = Math.max(most, ++atOnce);
    await new Promise(resolve => setTimeout(resolve, 5));
    --atOnce;
    const [, name] = body.folder.split('/');
    const frontmatter = {type: 'queue-item', title: name, section: 'active', sequence_key: 1};
    return json({items: [{path: `${body.folder}/a.md`, title: name, frontmatter}], total: 1});
  };
  t.deepEqual(
    (await listAll(api, {section: 'active'})).map(({title}) => title),
    names
  );
  t.equal(most, 6);
  t.deepEqual(
    asked,
    names.map(() => ({section: 'active'}))
  );
});

test('closing an item reads the open queue once, and of the closed ones the highest place and a name', async t => {
  const {api, calls} = queueApi();
  const closing = async taken => {
    calls.length = 0;
    const reads = [];
    const counted = async (path, options = {}) => {
      const {method = 'GET', body} = options;
      if (path === '/notes/query') reads.push([body.folder, body.limit, body.order]);
      if (method === 'GET' && path.startsWith('/notes/projects/p/queue-archive/')) {
        reads.push(path);
        return {status: taken.includes(path.split('/').at(-1)) ? 200 : 404, text: ''};
      }
      return api(path, options);
    };
    const {path, from} = await archiveItem(counted, 'p', 'A.', {reason: 'shipped'});
    return {path, from, reads};
  };
  const folder = 'projects/p/queue-archive';
  t.deepEqual(await closing([]), {
    path: `${folder}/a.md`,
    from: 'projects/p/queue/a.md',
    reads: [['projects/p/queue', 500, undefined], [folder, 1, 'desc'], `/notes/${folder}/a.md`]
  });
  const again = await closing(['a.md', 'a-2.md']);
  t.equal(again.path, `${folder}/a-3.md`, 'the first name that no closed item has');
});

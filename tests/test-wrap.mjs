import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {markStarted} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {logOf, run} from '../plugins/program-clerk/scripts/lib/wrap.mjs';
import {fakeServer, host, makeRepo, removeAll, runScript, scratch} from './helpers.mjs';

const SESSION = '0123abcd-4567-89ef-0123-456789abcdef';
const LOG =
  'title: Built the thing\nsummary: The thing is built. One question is open.\n---\nDid it.\n\n## Open\n\n- Is it right?\n';
const noVersions = async () => ({versions: [], latest: null});
// Late in the person's day, which in UTC may be the next one; the log is named by theirs.
const NOW = new Date(2026, 10, 17, 23, 30, 5);
const DAY = '2026-11-17';

const setUp = async (routes = {}) => {
  const dir = scratch();
  const top = makeRepo(join(dir, 'proj'));
  const file = join(dir, 'log.txt');
  writeFileSync(file, LOG);
  const server = await fakeServer({
    'GET /notes/projects/': {body: {files: ['other/']}},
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
  const wrap = (argv, extra = {}) =>
    run(argv, {
      env: {...env, ...extra},
      cwd: top,
      out: line => lines.push(line),
      now: () => NOW,
      versionsOf: noVersions
    });
  const done = async () => {
    await server.close();
    removeAll(dir);
  };
  // What a wrap writes: its find and record have their own tests.
  const writes = {
    routes: server.routes,
    get requests() {
      return server.requests.filter(r => !r.path.startsWith('/projects/'));
    }
  };
  return {dir, top, env, file, server: writes, api: server, wrap, lines, done};
};

const ok = {status: 200, body: {}};

test('the file: a title, a summary, and the body after the rule; a part missing is refused', t => {
  t.deepEqual(logOf('title: T\r\nsummary: S\r\n---\r\nB\r\n'), {
    title: 'T',
    summary: 'S',
    body: 'B\n',
    marks: []
  });
  t.throws(() => logOf('title: T\nsummary: S\nB\n'), /--- line/);
  t.throws(() => logOf('title: T\n---\nB\n'), /no summary/);
  t.throws(() => logOf('title: T\nsummary: S\n---\n\n'), /no body/);
});

test('the header marks a lesson used and a decision implemented; a mark not in its form is refused', t => {
  const {marks} = logOf(
    [
      'title: T',
      'summary: S',
      'used: projects/proj/learnings/tools.md ## A trap with the runner',
      'implemented: projects/proj/decisions/d12-the-cut.md 01a273f',
      '---',
      'used: a body line is no mark',
      ''
    ].join('\n')
  );
  t.deepEqual(marks, [
    {kind: 'used', note: 'projects/proj/learnings/tools.md', heading: '## A trap with the runner'},
    {kind: 'implemented', note: 'projects/proj/decisions/d12-the-cut.md', commit: '01a273f'}
  ]);
  t.throws(
    () => logOf('title: T\nsummary: S\nused: projects/proj/learnings.md\n---\nB\n'),
    /used line needs a note and its heading/
  );
  t.throws(
    () => logOf('title: T\nsummary: S\nimplemented: projects/proj/decisions/d1.md soon\n---\nB\n'),
    /implemented line needs a note and its commit/
  );
  t.throws(
    () => logOf('title: T\nsummary: S\nused: topics/x.md ## H\n---\nB\n'),
    /used line needs a note and its heading/,
    "a note outside a project's folder"
  );
  t.deepEqual(
    logOf(
      'title: T\nsummary: S\nused: projects/p/learnings/py.md - Three offsets meet when\n---\nB\n'
    ).marks,
    [{kind: 'used', note: 'projects/p/learnings/py.md', heading: '- Three offsets meet when'}],
    'a bullet lesson by its opening words'
  );
  t.throws(
    () => logOf('title: T\nsummary: S\nused: projects/p/learnings/py.md - Three\n---\nB\n'),
    /used line needs a note and its heading/,
    'an opening under 20 characters names no lesson for sure'
  );
});

test("a wrap appends each mark to its note's project's month of marks before the log", async t => {
  const month = NOW.toISOString().slice(0, 7);
  const own = `projects/proj/data/notes/marks/${month}.jsonl`;
  const other = `projects/other/data/notes/marks/${month}.jsonl`;
  const bodyPath = `projects/proj/data/sessions/logs/${DAY}-0123abcd-s.markdown`;
  const {file, server, wrap, lines, done} = await setUp({
    [`POST /data/${own}`]: ok,
    [`POST /data/${other}`]: ok,
    [`PUT /data/${bodyPath}`]: ok,
    [`POST /data/projects/proj/data/sessions/${month}.jsonl`]: ok,
    'PUT /notes/projects/proj/state.md': ok,
    'GET /notes/projects/proj/learnings/tools.md': {body: '## A trap with the runner\n'},
    'GET /notes/projects/other/learnings.md': {body: '## Another lesson\n'}
  });
  try {
    writeFileSync(
      file,
      [
        'title: Built the thing',
        'summary: The thing is built.',
        'used: projects/proj/learnings/tools.md ## A trap with the runner',
        'used: projects/other/learnings.md ## Another lesson',
        'implemented: projects/proj/decisions/d12-the-cut.md 01a273f',
        '---',
        'Did it.',
        ''
      ].join('\n')
    );
    await wrap([file, '--slug', 's']);
    const writes = server.requests.filter(r => r.method !== 'GET');
    t.deepEqual(
      writes.map(r => `${r.method} ${r.path}`).slice(0, 3),
      [`POST /data/${own}`, `POST /data/${other}`, `PUT /data/${bodyPath}`],
      'the marks before the log'
    );
    const posts = writes.slice(0, 2);
    const ownLines = posts[0].body
      .split(/\r?\n/)
      .filter(Boolean)
      .map(l => JSON.parse(l));
    t.deepEqual(
      ownLines.map(({kind, note}) => [kind, note]),
      [
        ['used', 'projects/proj/learnings/tools.md'],
        ['implemented', 'projects/proj/decisions/d12-the-cut.md']
      ]
    );
    t.match(ownLines[1], {commit: '01a273f', day: DAY, holder: `${host}/0123abcd`});
    t.ok(posts[0].body.endsWith('}\n'), 'a line a mark, ending in a newline');
    t.ok(lines.includes(`marks: ${own} (2)`) && lines.includes(`marks: ${other} (1)`));
  } finally {
    await done();
  }
});

test('a used line that names no lesson is refused before any write, each named; an unread note stops none', async t => {
  let tests = {status: 403, body: {code: 'notIncluded'}};
  const {file, server, wrap, done} = await setUp({
    'POST /data/*': ok,
    'PUT /data/*': ok,
    'PUT /notes/projects/proj/state.md': ok,
    'GET /notes/projects/proj/learnings/tools.md': {
      body: '---\ntitle: Tools\n---\n- The runner stops at the first failure.\n- Another one.\n'
    },
    'GET /notes/projects/proj/learnings/one.md': {
      body: '---\ntitle: "The cut: by bytes"\n---\nIt cost a day.\n'
    },
    'GET /notes/projects/proj/learnings/folded.md': {
      body: '---\ntitle: >-\n  A folded one\n---\nIt cost a day.\n'
    },
    'GET /notes/projects/proj/learnings/tests.md': () => tests
  });
  const wrapWith = async (...used) => {
    writeFileSync(
      file,
      LOG.replace('---', [...used.map(u => `used: projects/proj/${u}`), '---'].join('\n'))
    );
    await wrap([file]);
  };
  const writes = () => server.requests.filter(r => r.method !== 'GET').length;
  try {
    const error = await wrapWith(
      'learnings/tools.md - The runner stops at the first',
      'learnings/tools.md - The runner goes on after a',
      'learnings/gone.md ## A lesson'
    ).catch(err => err);
    t.matchString(error?.message, /name no lesson, so nothing was written/);
    t.deepEqual(error.message.split(/\r?\n/).slice(1), [
      '  projects/proj/learnings/tools.md - The runner goes on after a',
      '  projects/proj/learnings/gone.md ## A lesson'
    ]);
    t.equal(writes(), 0);
    await wrapWith(
      'learnings/one.md ## The cut: by bytes',
      'learnings/folded.md ## A folded one',
      'learnings/tests.md ## A lesson nobody can check now'
    );
    t.ok(writes() > 0);
    tests = {body: '## Another\n'};
    await t.rejects(wrapWith('learnings/tests.md ## A lesson nobody can check now'));
  } finally {
    await done();
  }
});

test('a wrap writes the body, then its line, then the baseline, the line built here', async t => {
  const day = DAY;
  const bodyPath = `projects/proj/data/sessions/logs/${day}-0123abcd-the-slug.markdown`;
  const month = `projects/proj/data/sessions/${NOW.toISOString().slice(0, 7)}.jsonl`;
  const {file, server, wrap, lines, done} = await setUp({
    [`PUT /data/${bodyPath}`]: ok,
    [`POST /data/${month}`]: ok,
    'PUT /notes/projects/proj/state.md': ok
  });
  try {
    await wrap([file, '--slug', 'the slug']);
    t.deepEqual(
      server.requests.map(r => `${r.method} ${r.path}`),
      [`PUT /data/${bodyPath}`, `POST /data/${month}`, 'PUT /notes/projects/proj/state.md']
    );
    t.equal(server.requests[0].body, 'Did it.\n\n## Open\n\n- Is it right?\n');
    t.equal(server.requests[0].auth, 'Bearer test-key');
    const line = JSON.parse(server.requests[1].body);
    t.deepEqual(Object.keys(line), ['kind', 'at', 'holder', 'title', 'summary', 'body']);
    t.match(line, {
      kind: 'log',
      holder: `${host}/0123abcd`,
      title: `proj: Built the thing (${day})`,
      summary: 'The thing is built. One question is open.',
      body: bodyPath
    });
    t.equal(line.at, NOW.toISOString().slice(0, 19) + 'Z', 'the time in UTC');
    t.ok(server.requests[1].body.endsWith('}\n'), 'one line, ending in a newline');
    t.equal(server.requests[2].json.frontmatter.type, 'state');
    t.deepEqual(lines, [`log: ${bodyPath}`, `line: ${month}`, 'baseline: projects/proj/state.md']);
  } finally {
    await done();
  }
});

test("the log's line says when its session started, its first start, whatever starts again", async t => {
  const month = `projects/proj/data/sessions/${NOW.toISOString().slice(0, 7)}.jsonl`;
  const {env, file, server, wrap, done} = await setUp({
    'PUT /data/*': ok,
    [`POST /data/${month}`]: ok,
    'PUT /notes/projects/proj/state.md': ok
  });
  try {
    markStarted(SESSION, env, new Date('2026-11-17T09:00:07.123Z'));
    markStarted(SESSION, env, new Date('2026-11-17T12:00:00Z'));
    await wrap([file]);
    const line = JSON.parse(server.requests.find(r => r.path === `/data/${month}`).body);
    t.equal(line.started, '2026-11-17T09:00:07Z', 'a compaction or a resume moves it not');
  } finally {
    await done();
  }
});

test('a wrap removes its file once the log and its line landed, and the folder made for it when empty', async t => {
  const {dir, server, wrap, done} = await setUp();
  try {
    await t.rejects(wrap([join(dir, 'none.txt')]), /ENOENT/);
    const folder = join(dir, 'tmp.q7RkZ2mN4x');
    mkdirSync(folder);
    const file = join(folder, 'log.txt');
    writeFileSync(file, LOG);
    await t.rejects(wrap([file]), /the log's body: 404/);
    t.ok(existsSync(file), 'kept for the run again');
    for (const r of server.requests) server.routes[`${r.method} ${r.path}`] = ok;
    const month = server.requests[0].path.replace(
      /logs\/.*$/,
      `${NOW.toISOString().slice(0, 7)}.jsonl`
    );
    server.routes[`POST ${month}`] = ok;
    server.routes['PUT /notes/projects/proj/state.md'] = {status: 400, body: {}};
    await t.rejects(wrap([file]), /the baseline: 400/);
    t.notOk(existsSync(folder), 'gone once the line landed, the baseline aside');

    mkdirSync(folder);
    writeFileSync(file, LOG);
    writeFileSync(join(folder, 'other.txt'), 'x');
    server.routes['PUT /notes/projects/proj/state.md'] = ok;
    await wrap([file]);
    t.deepEqual(readdirSync(folder), ['other.txt'], 'a folder with more in it stays');

    const own = join(dir, 'scratchpad');
    mkdirSync(own);
    writeFileSync(join(own, 'log.txt'), LOG);
    await wrap([join(own, 'log.txt')]);
    t.deepEqual(readdirSync(own), [], 'a folder that was there before stays, empty');
  } finally {
    await done();
  }
});

test('a file outside the temp folder, which a person may keep, stays after its wrap', async t => {
  const s = await setUp({
    'PUT /data/*': ok,
    'POST /data/*': ok,
    'PUT /notes/projects/proj/state.md': ok
  });
  try {
    const temp = join(s.dir, 'temp');
    mkdirSync(temp);
    const env = {...process.env, ...s.env, TMPDIR: temp, TEMP: temp, TMP: temp};
    const inside = join(temp, 'log.txt');
    writeFileSync(inside, LOG);
    for (const file of [s.file, inside]) {
      const r = await runScript('wrap.mjs', [file], {cwd: s.top, env});
      t.equal(r.code, 0, r.stderr);
    }
    t.deepEqual([existsSync(s.file), existsSync(inside)], [true, false]);
  } finally {
    await s.done();
  }
});

test("an Antigravity conversation's wrap is named by its id, as a Claude Code session's is", async t => {
  const bodyPath = `projects/proj/data/sessions/logs/${DAY}-0123abcd-the-slug.markdown`;
  const month = `projects/proj/data/sessions/${NOW.toISOString().slice(0, 7)}.jsonl`;
  const {file, server, wrap, done} = await setUp({
    [`PUT /data/${bodyPath}`]: ok,
    [`POST /data/${month}`]: ok,
    'PUT /notes/projects/proj/state.md': ok
  });
  try {
    await wrap([file, '--slug', 'the slug'], {
      CLAUDE_CODE_SESSION_ID: undefined,
      ANTIGRAVITY_CONVERSATION_ID: SESSION
    });
    t.equal(server.requests[0]?.path, `/data/${bodyPath}`);
    t.equal(JSON.parse(server.requests[1]?.body ?? '{}').holder, `${host}/0123abcd`);
  } finally {
    await done();
  }
});

test('a failed step stops the next; another project gets the log and no baseline', async t => {
  const {file, server, wrap, lines, done} = await setUp({
    'POST /data/projects/proj/data/sessions/logs': ok
  });
  try {
    await t.rejects(wrap([file]), /the log's body: 404/);
    t.equal(server.requests.length, 1, 'no line after a body that did not land');
    t.deepEqual(lines, []);

    server.routes[`PUT ${server.requests[0].path}`] = ok;
    await t.rejects(wrap([file]), /the log's line: 404/);
    t.equal(server.requests.length, 3, 'no baseline after a line that did not land');

    const other = server.requests[0].path.replace('/proj/', '/other/');
    server.routes[`PUT ${other}`] = ok;
    const month = server.requests[2].path.replace('/proj/', '/other/');
    server.routes[`POST ${month}`] = ok;
    lines.length = 0;
    await wrap([file, '--project', 'other']);
    t.deepEqual(lines.at(-1), 'baseline: not written, since no checkout of other is here');
    t.notOk(server.requests.some(r => r.path.endsWith('/state.md')));
  } finally {
    await done();
  }
});

test("npm's registry down: the baseline's line, then one saying npm's latest was not read", async t => {
  const {top, env, lines, done} = await setUp({'PUT /notes/projects/proj/state.md': ok});
  try {
    writeFileSync(join(top, 'package.json'), '{"name": "zz-pkg"}');
    await run(['baseline'], {
      env,
      cwd: top,
      out: line => lines.push(line),
      versionsOf: async name => {
        throw new Error(`npm's registry did not answer for ${name}`);
      }
    });
    t.deepEqual(lines, [
      'baseline: projects/proj/state.md',
      "npm: cannot get the latest data (npm's registry did not answer for zz-pkg), and the baseline holds no record of it"
    ]);
  } finally {
    await done();
  }
});

test('no key, no session id, or no project: refused before any call', async t => {
  const {file, server, wrap, done} = await setUp();
  try {
    await t.rejects(wrap([file], {PROGRAM_CLERK_KEY: ''}), /no key/);
    await t.rejects(wrap([file], {CLAUDE_CODE_SESSION_ID: ''}), /no session id/);
    await t.rejects(wrap([file, '--project', 'Bad Name']), /no project/);
    await t.rejects(wrap([file, '--project', '']), /--project needs a value/);
    await t.rejects(wrap(['baseline', '--project', 'other']), /unknown option: --project/);
    t.equal(server.requests.length, 0);
  } finally {
    await done();
  }
});

test('the scripts run as processes: their output, and exit 1 with the reason on a failure', async t => {
  const {top, env, file, server, done} = await setUp({'PUT /notes/projects/proj/state.md': ok});
  const all = {...process.env, ...env};
  try {
    let r = await runScript('wrap.mjs', ['baseline'], {cwd: top, env: all});
    t.deepEqual([r.code, r.stdout, r.stderr], [0, 'baseline: projects/proj/state.md\n', '']);
    r = await runScript('wrap.mjs', [file], {cwd: top, env: all});
    t.equal(r.code, 1);
    t.matchString(r.stderr, /^the log's body: 404/);
    server.routes['POST /notes/query'] = {body: {items: []}};
    r = await runScript('queue.mjs', ['list', 'proj'], {cwd: top, env: all});
    t.deepEqual([r.code, r.stdout], [0, '0 items\n']);
    r = await runScript('queue.mjs', ['list'], {cwd: top, env: all});
    t.equal(r.code, 1);
    t.matchString(r.stderr, /^usage:/);
  } finally {
    await done();
  }
});

test('no skill asks resume_bundle for whole notes, which pass the tool-result limit on a long-lived project', t => {
  const skills = new URL('../plugins/program-clerk/skills/', import.meta.url);
  const asking = readdirSync(skills, {recursive: true})
    .filter(name => name.endsWith('.md'))
    .filter(name =>
      readFileSync(new URL(name.replaceAll('\\', '/'), skills), 'utf8').includes('projectBodies')
    );
  t.deepEqual(asking, []);
});

test("a skill's narrow write to a note says what it sends for the note's summary", t => {
  const skills = new URL('../plugins/program-clerk/skills/', import.meta.url);
  // A queue item takes no summary, and a handoff's patch edits a repository's files, not notes.
  const exempt = new Set(['queue/SKILL.md', 'handoff/references/send.md']);
  const narrow = /`(?:append|replace|replace_section|insert_item|remove_item)`/;
  const patch = /`agent(?::[^`]*)?`|agent: \{/;
  const missing = readdirSync(skills, {recursive: true})
    .map(name => name.replaceAll('\\', '/'))
    .filter(name => name.endsWith('.md') && !exempt.has(name))
    .flatMap(name =>
      readFileSync(new URL(name, skills), 'utf8')
        .split(/\r?\n\s*\r?\n|\r?\n(?=\s*(?:[-*]|\d+\.)\s)/)
        .filter(block => narrow.test(block) && !patch.test(block))
        .map(block => `${name}: ${block.trim().split(/\r?\n/)[0]}`)
    );
  t.deepEqual(missing, []);
});

test("a skill's proposal of a whole note carries its summary, which no agent can add after", t => {
  const skills = new URL('../plugins/program-clerk/skills/', import.meta.url);
  const proposal = /`propose_rule`/;
  const whole = /whole note|_admin\//;
  const summary = /agent: \{[^}]*summary/;
  const missing = readdirSync(skills, {recursive: true})
    .map(name => name.replaceAll('\\', '/'))
    .filter(name => name.endsWith('.md'))
    .flatMap(name =>
      readFileSync(new URL(name, skills), 'utf8')
        .split(/\r?\n\s*\r?\n|\r?\n(?=\s*(?:[-*]|\d+\.)\s)/)
        .filter(block => proposal.test(block) && whole.test(block) && !summary.test(block))
        .map(block => `${name}: ${block.trim().split(/\r?\n/)[0]}`)
    );
  t.deepEqual(missing, []);
});

test('a skill that proposes a rule replaces an open proposal, never files a second one', t => {
  const skills = new URL('../plugins/program-clerk/skills/', import.meta.url);
  const textOf = skill =>
    readdirSync(new URL(`${skill}/`, skills), {recursive: true})
      .map(name => name.replaceAll('\\', '/'))
      .filter(name => name.endsWith('.md'))
      .map(name => readFileSync(new URL(`${skill}/${name}`, skills), 'utf8'))
      .join('\n');
  const proposing = readdirSync(skills)
    .map(skill => [skill, textOf(skill)])
    .filter(([, text]) => text.includes('`propose_rule`'));
  t.ok(proposing.length > 0, 'some skill proposes a rule');
  const missing = proposing.flatMap(([skill, text]) =>
    ['`rule_proposals`', '`replaces`']
      .filter(word => !text.includes(word))
      .map(word => `${skill}: ${word}`)
  );
  t.deepEqual(missing, []);
});

test("the data model gives the title and type of each note /wrap's first step writes", t => {
  const skills = new URL('../plugins/program-clerk/skills/wrap/', import.meta.url);
  const skill = readFileSync(new URL('SKILL.md', skills), 'utf8');
  const model = readFileSync(new URL('references/data-model.md', skills), 'utf8');
  const step = skill.split(/^## /m).find(part => part.startsWith('1. '));
  t.ok(step.includes('`write_file`'), 'step 1 says how a note not there yet is made');
  // The server makes feedback.md when a person accepts its first rule.
  const notes = new Set(
    [...step.matchAll(/`(?:projects\/<project>\/)?([a-z]+)\.md`/g)]
      .map(([, note]) => note)
      .filter(note => note !== 'feedback')
  );
  t.ok(notes.size > 0);
  for (const note of notes) {
    const section = model.split(/^## /m).find(part => part.toLowerCase().startsWith(note)) ?? '';
    t.ok(/^Titled "<project> — [^"]+", of `type: project`\./m.test(section), note);
  }
});

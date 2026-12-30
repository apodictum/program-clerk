import test from 'tape-six';
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync} from 'node:fs';
import {delimiter, join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {
  DEAD,
  contextOf,
  fakeServer,
  git,
  hookEnv,
  host,
  makeRepo,
  removeAll,
  runHook,
  scratch
} from './helpers.mjs';
import {
  SESSION_END_BUDGET_MS,
  pendingEndDir
} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {markOf, remoteOf} from '../plugins/program-clerk/scripts/lib/checkout.mjs';
import {keepEnd} from '../plugins/program-clerk/scripts/lib/end-line.mjs';
import {ADVICE, noticeLines} from '../plugins/program-clerk/scripts/lib/notices.mjs';
import {startedIn, wroteIn} from '../plugins/program-clerk/scripts/lib/transcript.mjs';

test("the rules hook asks for the checkout's project, and fails open", async t => {
  const home = scratch();
  const main = makeRepo(join(home, 'main-name'));
  const linked = join(home, 'other-name');
  git(main, 'worktree', 'add', '-q', '--detach', linked);

  let r = await runHook('rules.mjs', {cwd: main}, hookEnv(home, null));
  t.deepEqual([r.code, r.stdout], [0, ''], 'no key is silent');
  r = await runHook('rules.mjs', {cwd: main}, hookEnv(home, DEAD));
  t.deepEqual([r.code, r.stdout], [0, ''], 'an unreachable server is silent');

  const server = await fakeServer({
    'GET /projects/main-name/rules': {body: {text: '[pc] the rules\n- one'}},
    'GET /projects/named/rules': {body: {text: '[pc] named rules'}}
  });
  const env = hookEnv(home, server.base);
  r = await runHook('rules.mjs', {cwd: home}, env);
  t.deepEqual([r.code, r.stdout], [0, ''], 'outside a checkout, nothing');
  r = await runHook('rules.mjs', {cwd: main}, env);
  t.equal(r.stdout, '[pc] the rules\n- one\n', "the cwd project's rules");
  t.equal(server.requests.at(-1).auth, 'Bearer test-key');
  r = await runHook('rules.mjs', {cwd: linked}, env);
  t.equal(r.stdout, '[pc] the rules\n- one\n', "a linked worktree is its main checkout's project");
  mkdirSync(join(linked, '.program-clerk'));
  writeFileSync(join(linked, '.program-clerk', 'project'), 'named\n');
  r = await runHook('rules.mjs', {cwd: linked}, env);
  t.equal(r.stdout, '[pc] named rules\n', 'the naming file names the project');
  writeFileSync(join(linked, '.program-clerk', 'project'), 'named  \nA note for people.\n');
  r = await runHook('rules.mjs', {cwd: linked}, env);
  t.equal(r.stdout, '[pc] named rules\n', 'by its first line, less the spaces around it');
  const cased = makeRepo(join(home, 'Main_Name'), null);
  r = await runHook('rules.mjs', {cwd: cased}, env);
  t.equal(r.stdout, '[pc] the rules\n- one\n', "a name the server doesn't take gives one it does");
  await server.close();
  removeAll(home);
});

const weekOld = file => {
  const then = new Date(Date.now() - 8 * 864e5);
  utimesSync(file, then, then);
};

test('notices: each once a session, with its window in UTC', async t => {
  const now = Date.parse('2026-11-16T12:00:00Z');
  t.deepEqual(
    noticeLines(
      [
        {id: 'a', text: 'Deploy.', startsAt: '2026-11-16T13:00:00.000Z', minutes: 5},
        {id: 'b', text: 'Done.', startsAt: '2026-11-16T11:00:00Z', minutes: 1},
        {id: 'c', text: 'Note.', startsAt: '2026-11-16T11:00:00Z', minutes: null},
        {id: 'd', text: 'Seen.', minutes: null}
      ],
      new Set(['d']),
      now
    ),
    [
      ['a', '[pc] notice: Deploy. (starts 2026-11-16 13:00Z, for about 5 minutes)'],
      ['b', '[pc] notice: Done. (started 2026-11-16 11:00Z, for about 1 minute)'],
      ['c', '[pc] notice: Note.']
    ]
  );

  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer({
    'GET /system/notices': {body: {notices: [{id: 'n1', text: 'Restart.', minutes: null}]}},
    'POST /notes/query': {body: {items: []}}
  });
  const env = hookEnv(home, server.base);
  const call = {session_id: 'abc123', cwd: repo, tool_name: 'Read'};
  let r = await runHook('after-tool.mjs', call, env);
  t.equal(contextOf(r.stdout), `[pc] notice: Restart.\n${ADVICE}`, 'said after a tool call');
  r = await runHook('after-tool.mjs', call, env);
  t.equal(contextOf(r.stdout), '', 'not again in the same minute');
  removeAll(join(home, 'cache', 'program-clerk', 'notices', 'abc123.checked'));
  r = await runHook('after-tool.mjs', call, env);
  t.equal(contextOf(r.stdout), '', 'nor once seen');
  const notices = join(home, 'cache', 'program-clerk', 'notices');
  weekOld(join(notices, 'abc123'));
  removeAll(join(notices, 'abc123.checked'));
  r = await runHook('after-tool.mjs', call, env);
  t.equal(contextOf(r.stdout), '', 'nor in a session open for more than a week');
  r = await runHook('after-tool.mjs', {...call, session_id: 'def456'}, env);
  t.matchString(contextOf(r.stdout), /Restart\./, 'another session hears it');
  await server.close();
  removeAll(home);
});

const tool = (name, input, timestamp = '2026-09-30T01:05:00.000Z') =>
  JSON.stringify({
    timestamp,
    message: {role: 'assistant', content: [{type: 'tool_use', name, input}]}
  });

test('the session record: what the session wrote, from its transcript', t => {
  const home = scratch();
  const file = join(home, 'session.jsonl');
  const rows = [
    JSON.stringify({type: 'summary', sessionId: 'deadbeef'}),
    JSON.stringify({timestamp: '2026-09-30T01:00:00.000Z', message: {role: 'user', content: 'hi'}}),
    tool('mcp__program-clerk__append', {path: 'projects/demo/queue.md', text: 'x'}),
    tool('mcp__plugin_program-clerk_program-clerk__replace', {
      path: 'logs/old.md',
      from: 'a',
      to: 'b'
    }),
    tool('Bash', {command: 'node scripts/x-put.mjs topics/x.md --fm fm.json --body body.md'}),
    tool('mcp__program-clerk__write_file', {path: 'topics/new-name.md', body: 'x'}),
    tool('mcp__program-clerk__supersede', {
      oldPath: 'topics/old.md',
      newPath: 'archive/2026/old.md'
    }),
    tool('mcp__program-clerk__move_item', {
      fromPath: 'projects/demo/queue.md',
      toPath: 'projects/demo/queue-archive.md'
    }),
    tool('Bash', {
      command: 'pc-curl /data/projects/demo/data/x.markdown -X PUT --data-binary @b.md'
    }),
    tool('Bash', {command: 'pc-curl /notes/topics/pc.md -X PUT --data-binary @body.md'}),
    tool('mcp__program-clerk__read_file', {path: 'topics/read-only.md'}),
    tool('mcp__other__append', {path: 'topics/elsewhere.md'}),
    tool('mcp__program-clerk__split', {path: 'projects/demo/learnings.md'}),
    tool('mcp__program-clerk__join', {path: 'projects/demo/plan.md'}),
    tool('mcp__program-clerk__restore', {path: 'topics/back.md', sha: 'abc1234'}),
    'not json'
  ];
  const wrote = [
    'archive/2026/old.md',
    'logs/old.md',
    'projects/demo/learnings.md',
    'projects/demo/plan.md',
    'projects/demo/queue-archive.md',
    'projects/demo/queue.md',
    'topics/back.md',
    'topics/new-name.md',
    'topics/old.md',
    'topics/pc.md',
    'topics/x.md'
  ];
  writeFileSync(file, rows.join('\r\n'));
  t.equal(startedIn(file, Infinity), '2026-09-30T01:00:00Z');
  t.deepEqual(wroteIn(file, Infinity), wrote);

  // Rows longer than what is read at once, and characters of several bytes where the reads end.
  const long = JSON.stringify({message: {role: 'user', content: '\u{1f4d3}é'.repeat(150_000)}});
  writeFileSync(file, rows.flatMap(row => [long, row]).join('\n'));
  t.equal(startedIn(file, Infinity), '2026-09-30T01:00:00Z', 'past long rows');
  t.deepEqual(wroteIn(file, Infinity), wrote, 'and between them');
  const last = tool('mcp__program-clerk__append', {path: 'topics/last.md', text: '\u{1f4d3}'});
  writeFileSync(file, `${long}\n${last}`);
  t.deepEqual(wroteIn(file, Infinity), ['topics/last.md'], 'a last row with no line end');

  t.deepEqual([startedIn(file, 0), wroteIn(file, 0)], ['', []], 'no time left, nothing read');
  const none = join(home, 'none.jsonl');
  t.deepEqual([startedIn(none, Infinity), wroteIn(none, Infinity)], ['', []], 'no transcript');
  removeAll(home);
});

test("the session record hook appends the end line to the project's month file", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'vs-demo'));
  const transcript = join(home, 'session.jsonl');
  writeFileSync(
    transcript,
    [
      JSON.stringify({
        timestamp: '2026-09-30T01:00:00.000Z',
        message: {role: 'user', content: 'hi'}
      }),
      tool('mcp__program-clerk__append', {path: 'projects/vs-demo/queue.md', text: 'x'})
    ].join('\n') + '\n'
  );
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'during the session');
  const end = (cwd, session_id, extra = {}) => ({
    session_id,
    cwd,
    transcript_path: transcript,
    reason: 'prompt_input_exit',
    ...extra
  });

  let r = await runHook('session-record.mjs', end(repo, 'deadbeef-0000'), hookEnv(home, null));
  t.deepEqual([r.code, r.stdout], [0, ''], 'no key is silent');
  const thisMonth = new Date().toISOString().slice(0, 7);
  const server = await fakeServer({
    [`POST /data/projects/vs-demo/data/sessions/${thisMonth}.jsonl`]: {body: {}},
    [`POST /data/projects/site.example.com/data/sessions/${thisMonth}.jsonl`]: {body: {}}
  });
  const env = hookEnv(home, server.base);
  r = await runHook('session-record.mjs', end(home, 'deadbeef-0000'), env);
  t.equal(server.requests.length, 0, 'outside a checkout, nothing');
  r = await runHook('session-record.mjs', end(repo, 'deadbeef-0000', {agent_id: 'sub'}), env);
  t.equal(server.requests.length, 0, 'a sub-agent records nothing');

  server.projects.set('github.com/example/vs-demo', 'vs-demo');
  await runHook('rules.mjs', {cwd: repo}, env);
  server.requests.length = 0;
  // The hook appends the line, or, when a slow runner's git took its whole budget, keeps it on the
  // machine for the next start, as it promises: either way one line, read where it went.
  const pending = join(home, 'state', 'program-clerk', 'pending-end');
  const keptNow = () => (existsSync(pending) ? readdirSync(pending) : []);
  const endOf = async (cwd, id) => {
    const sent = server.requests.length;
    const before = new Set(keptNow());
    await runHook('session-record.mjs', end(cwd, id), env);
    const request =
      server.requests
        .slice(sent)
        .find(r => r.method === 'POST' && /\/data\/sessions\/[^/]+\.jsonl$/.test(r.path)) ?? null;
    const added = keptNow().filter(name => !before.has(name));
    if (request) {
      const project = /^\/data\/projects\/([^/]+)\//.exec(request.path)?.[1];
      return {project, request, line: JSON.parse(request.body), kept: added.length};
    }
    const kept = JSON.parse(readFileSync(join(pending, added[0]), 'utf8'));
    return {project: kept.project, request: null, line: kept.line, kept: added.length};
  };
  const month = new Date().toISOString().slice(0, 7);
  const first = await endOf(repo, 'deadbeef-0000');
  t.equal(first.project, 'vs-demo', 'the start kept the project');
  t.equal(first.request ? first.kept : 1, first.request ? 0 : first.kept, 'one line, sent or kept');
  if (first.request) {
    t.equal(first.request.method, 'POST');
    t.equal(
      first.request.path,
      `/data/projects/vs-demo/data/sessions/${month}.jsonl`,
      'into the month file'
    );
    t.ok(first.request.body.endsWith('}\n'), 'one line, ending with its newline');
  }
  const line = first.line;
  t.deepEqual(
    {
      kind: line.kind,
      holder: line.holder,
      started: line.started,
      reason: line.reason,
      wrote: line.wrote
    },
    {
      kind: 'end',
      holder: `${host}/deadbeef`,
      started: '2026-09-30T01:00:00Z',
      reason: 'prompt_input_exit',
      wrote: ['projects/vs-demo/queue.md']
    }
  );
  t.matchString(line.ended, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  // A git read the budget cut short leaves its field out, unknown.
  if (first.request || 'commits' in line) {
    t.equal(line.commits.length, 2, 'both commits since its start');
  }
  t.notOk('log' in line, 'no log named: the wrap pairs its line by holder');

  const dotted = makeRepo(join(home, 'site.example.com'));
  t.equal(
    (await endOf(dotted, 'deadbeef-0001')).project,
    'site.example.com',
    'a dotted name is a project'
  );
  const linked = join(home, 'other-name');
  git(repo, 'worktree', 'add', '-q', '--detach', linked);
  const worktree = await endOf(linked, 'deadbeef-0002');
  t.equal(
    worktree.project,
    'vs-demo',
    "a linked worktree records under its main checkout's project"
  );
  t.notOk('changed' in worktree.line, 'no mark kept at the start, no answer');
  await server.close();
  removeAll(home);
});

test('an end line the server did not take waits on the machine for the next start', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'vs-demo'));
  const month = new Date().toISOString().slice(0, 7);
  const monthPath = m => `/data/projects/vs-demo/data/sessions/${m}.jsonl`;
  const pending = join(home, 'state', 'program-clerk', 'pending-end');
  const left = () => (existsSync(pending) ? readdirSync(pending) : []);
  const DOWN = {status: 503, body: {code: 'tenantUnavailable'}};
  const store = {texts: {}, down: false, status: 200, keptDuringPost: []};
  const routesOf = m => ({
    [`GET ${monthPath(m)}`]: () => {
      if (store.down) return DOWN;
      if (!store.texts[m]) return {status: 404, body: {code: 'notFound'}};
      return {body: store.texts[m]};
    },
    [`POST ${monthPath(m)}`]: ({body}) => {
      if (store.down) return DOWN;
      store.keptDuringPost.push(left().length);
      store.texts[m] = (store.texts[m] ?? '') + body;
      return {status: store.status, body: {}};
    }
  });
  const server = await fakeServer({...routesOf(month), ...routesOf('2026-10')});
  const env = hookEnv(home, server.base);
  server.projects.set(remoteOf(repo), 'vs-demo');
  const end = session_id =>
    runHook('session-record.mjs', {session_id, cwd: repo, reason: 'prompt_input_exit'}, env);
  const start = (session_id, startEnv = env) =>
    runHook('session-mark.mjs', {session_id, cwd: repo, source: 'startup'}, startEnv);
  const holders = (m = month) =>
    (store.texts[m] ?? '')
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => JSON.parse(line).holder);
  const posts = () => server.requests.filter(r => r.method === 'POST').length;

  await end('aaaa0000');
  t.deepEqual(store.keptDuringPost, [1], 'on the machine while the append is in flight');
  t.deepEqual(left(), [], 'and gone once the server has it');

  store.down = true;
  await end('bbbb0000');
  t.equal(left().length, 1, 'an end the server never took stays');
  await start('cccc0000');
  t.equal(left().length, 1, 'a start that cannot read the month file keeps it');
  store.down = false;
  await start('cccc0000');
  t.deepEqual(holders(), [`${host}/aaaa0000`, `${host}/bbbb0000`], 'the next start sends it');
  t.deepEqual(left(), [], 'and keeps nothing');

  store.status = 504;
  await end('dddd0000');
  t.equal(left().length, 1, 'an end saved but answered badly stays too');
  store.status = 200;
  const before = posts();
  await start('eeee0000');
  t.equal(posts(), before, 'the next start finds it in the month file and sends nothing');
  t.deepEqual(left(), [], 'and keeps nothing');

  store.down = true;
  await end('ffff0000');
  store.down = false;
  await start('abab0000', hookEnv(home, server.base, {PROGRAM_CLERK_KEY: 'other-key'}));
  t.equal(left().length, 1, "another key's start leaves it for the key that wrote it");
  await start('abab0000');
  t.equal(holders().at(-1), `${host}/ffff0000`, 'which sends it');
  t.deepEqual(left(), [], 'and keeps nothing');

  const conn = {base: server.base, key: 'test-key'};
  const line = {kind: 'end', ended: '2026-10-31T23:59:59Z', holder: `${host}/0c7o0000`};
  keepEnd(conn, {name: 'vs-demo', identity: 'vs-demo', known: true}, line, env);
  await start('acac0000');
  t.deepEqual(holders('2026-10'), [line.holder], "a month's last end goes to its own month");
  t.deepEqual(left(), [], 'and keeps nothing');
  await server.close();
  removeAll(home);
});

test("the end hooks give up a server that never answers inside Claude Code's exit bound", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'vs-demo'));
  const month = new Date().toISOString().slice(0, 7);
  let release;
  const held = new Promise(resolve => (release = resolve));
  const silent = () => held.then(() => ({body: {}}));
  const server = await fakeServer({
    'GET /leases': silent,
    [`POST /data/projects/vs-demo/data/sessions/${month}.jsonl`]: silent
  });
  // The real budget: what these tests check.
  const env = hookEnv(home, server.base, {
    PROGRAM_CLERK_END_BUDGET_MS: String(SESSION_END_BUDGET_MS)
  });
  const payload = {session_id: '510e0000', cwd: repo, reason: 'prompt_input_exit'};
  for (const hook of ['session-record.mjs', 'lease-release.mjs']) {
    const began = Date.now();
    const r = await runHook(hook, payload, env);
    const took = Date.now() - began;
    t.equal(r.code, 0, `${hook} exits 0`);
    t.ok(took < 2000, `${hook} stops before one attempt's 2 s would end: ${took} ms`);
  }
  const state = join(home, 'state', 'program-clerk');
  t.equal(readdirSync(join(state, 'pending-end')).length, 1, 'the end line waits for a start');
  t.equal(readdirSync(join(state, 'pending-release')).length, 1, 'and so does the release');
  release();
  await server.close();
  removeAll(home);
});

// A FIFO that nothing writes to stands in for a transcript too long to read; Windows has none.
test(
  'an end cut while its transcript is read waits on the machine for the next start',
  {skip: process.platform === 'win32'},
  async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'vs-demo'));
    const transcript = join(home, 'session.jsonl');
    execFileSync('mkfifo', [transcript]);
    const server = await fakeServer({});
    const env = hookEnv(home, server.base);
    server.projects.set(remoteOf(repo), 'vs-demo');
    await runHook('rules.mjs', {cwd: repo}, env);
    const hook = new URL(
      '../plugins/program-clerk/scripts/hooks/session-record.mjs',
      import.meta.url
    );
    const child = spawn(process.execPath, [fileURLToPath(hook)], {
      env,
      stdio: ['pipe', 'ignore', 'ignore']
    });
    const closed = new Promise(resolve => child.on('close', (code, signal) => resolve(signal)));
    child.stdin.end(
      JSON.stringify({
        session_id: 'abcd0000',
        cwd: repo,
        transcript_path: transcript,
        reason: 'other'
      })
    );
    const dir = pendingEndDir(env);
    const kept = () => (existsSync(dir) ? readdirSync(dir) : []);
    try {
      // As long as a loaded machine takes to start the hook; a hook that keeps no line runs it out.
      for (let i = 0; i < 100 && kept().length === 0; ++i) await sleep(100);
      child.kill('SIGKILL');
      t.equal(await closed, 'SIGKILL', 'cut while it reads');
      t.equal(kept().length, 1, 'the line waits for a start');
      const {project, line} = JSON.parse(readFileSync(join(dir, kept()[0]), 'utf8'));
      t.equal(project, 'vs-demo');
      const {kind, holder, started, reason, wrote} = line;
      t.deepEqual(
        {kind, holder, started, reason, wrote},
        {kind: 'end', holder: `${host}/abcd0000`, started: line.ended, reason: 'other', wrote: []},
        'with every field the server asks for'
      );
      t.notOk('commits' in line || 'changed' in line, 'and what it had not read is unknown');
    } finally {
      child.kill('SIGKILL');
      await server.close();
      removeAll(home);
    }
  }
);

test("a checkout's mark moves with HEAD and with each changed or untracked file", t => {
  // The default is a hook's budget, which a busy machine can use up.
  const markIn = dir => markOf(dir, 60_000);
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const clean = markIn(repo);
  t.matchString(clean, /^[0-9a-f]{40}$/);
  t.equal(markIn(repo), clean, 'an unchanged checkout keeps its mark');

  const file = join(repo, 'a.txt');
  writeFileSync(file, 'one\n');
  utimesSync(file, 1e9, 1e9);
  const untracked = markIn(repo);
  t.notEqual(untracked, clean, 'a new untracked file');
  writeFileSync(file, 'three\n');
  utimesSync(file, 1e9, 1e9);
  const longer = markIn(repo);
  t.notEqual(longer, untracked, 'an untracked file edited, by its size');
  utimesSync(file, 2e9, 2e9);
  t.notEqual(markIn(repo), longer, 'and by its time');
  writeFileSync(file, 'two\n');

  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'second');
  const committed = markIn(repo);
  t.notEqual(committed, clean, 'a commit: the tree is clean again, and HEAD moved');
  writeFileSync(file, 'three\n');
  t.notEqual(markIn(repo), committed, 'a tracked file edited');
  writeFileSync(file, 'two\n');
  t.equal(markIn(repo), committed, 'and put back as it was');

  const outside = join(home, 'outside');
  mkdirSync(outside);
  t.equal(markIn(outside), null, 'no checkout, no mark');
  t.equal(markOf(repo, 0), null, 'no time left, no mark');
  removeAll(home);
});

test('the session record says whether the session changed the checkout', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'vs-demo'));
  const other = makeRepo(join(home, 'vs-other'));
  const month = new Date().toISOString().slice(0, 7);
  const server = await fakeServer({
    [`POST /data/projects/vs-demo/data/sessions/${month}.jsonl`]: {body: {}},
    [`POST /data/projects/vs-other/data/sessions/${month}.jsonl`]: {body: {}}
  });
  const env = hookEnv(home, server.base);
  server.projects.set(remoteOf(repo), 'vs-demo');
  server.projects.set(remoteOf(other), 'vs-other');
  const marks = join(home, 'cache', 'program-clerk', 'marks');
  const start = (session_id, source = 'startup', cwd = repo) =>
    runHook('session-mark.mjs', {session_id, cwd, source}, env);
  const end = async (session_id, cwd = repo) => {
    await runHook('session-record.mjs', {session_id, cwd, reason: 'prompt_input_exit'}, env);
    return server.requests.at(-1).json;
  };

  let r = await runHook(
    'session-mark.mjs',
    {session_id: 'aaaa0000', cwd: repo},
    hookEnv(home, null)
  );
  t.deepEqual([r.code, r.stdout, existsSync(marks)], [0, '', false], 'no key: silent, no mark');
  r = await start('aaaa0000', 'startup', home);
  t.deepEqual([r.code, r.stdout, existsSync(marks)], [0, '', false], 'outside a checkout: none');

  await start('aaaa0000');
  t.ok(existsSync(join(marks, 'aaaa0000')), 'kept at the start');
  t.equal((await end('aaaa0000')).changed, false, 'a session that changed nothing');
  t.notOk(existsSync(join(marks, 'aaaa0000')), 'the mark goes at the end');

  await start('bbbb0000');
  writeFileSync(join(repo, 'new.txt'), 'x\n');
  await start('bbbb0000', 'compact');
  t.equal((await end('bbbb0000')).changed, true, 'a new file, kept across a compaction');

  await start('cccc0000');
  git(repo, 'add', 'new.txt');
  git(repo, 'commit', '-q', '-m', 'during the session');
  t.equal((await end('cccc0000')).changed, true, 'a commit');

  await start('dddd0000');
  t.notOk('changed' in (await end('dddd0000', other)), 'ended in another checkout: no answer');

  await start('eeee0000');
  weekOld(join(marks, 'eeee0000'));
  writeFileSync(join(repo, 'later.txt'), 'x\n');
  await start('ffff0000');
  await start('eeee0000', 'compact');
  t.equal((await end('eeee0000')).changed, true, 'a session open for more than a week');
  await server.close();
  removeAll(home);
});

// A git that answers one command late, as a slow machine's did on CI. Windows runs no sh script as git.
const lateGit = (home, command, wait = 'sleep 0.4') => {
  const bin = join(home, `late-${command}`);
  mkdirSync(bin, {recursive: true});
  const path = process.env.PATH.replaceAll("'", "'\\''");
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\ncase " $* " in *" ${command} "*) ${wait} ;; esac\nPATH='${path}' exec git "$@"\n`,
    {mode: 0o755}
  );
  return bin;
};

test(
  'the session record waits for a late git within its budget',
  {skip: process.platform === 'win32'},
  async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'vs-demo'));
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'during the session');
    const transcript = join(home, 'session.jsonl');
    writeFileSync(
      transcript,
      JSON.stringify({
        timestamp: '2026-09-30T01:00:00.000Z',
        message: {role: 'user', content: 'hi'}
      }) + '\n'
    );
    const month = new Date().toISOString().slice(0, 7);
    const server = await fakeServer({
      [`POST /data/projects/vs-demo/data/sessions/${month}.jsonl`]: {body: {}}
    });
    const env = hookEnv(home, server.base);
    server.projects.set(remoteOf(repo), 'vs-demo');
    const end = async (session_id, late) => {
      await runHook('session-mark.mjs', {session_id, cwd: repo, source: 'startup'}, env);
      const slow = {...env, PATH: `${lateGit(home, late)}${delimiter}${process.env.PATH}`};
      const payload = {session_id, cwd: repo, transcript_path: transcript, reason: 'other'};
      await runHook('session-record.mjs', payload, slow);
      return server.requests.at(-1).json;
    };
    try {
      const log = await end('eeee0000', 'log');
      t.equal(log.commits.length, 2, 'a git log 400 ms late still counts both commits');
      t.equal(log.changed, false);
      const status = await end('ffff0000', 'status');
      t.equal(status.changed, false, 'a git status 400 ms late still says nothing changed');
      t.equal(status.commits.length, 2);
    } finally {
      await server.close();
      removeAll(home);
    }
  }
);

test(
  'a git log that never answers leaves the commits out of the session record',
  {skip: process.platform === 'win32'},
  async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'vs-demo'));
    const server = await fakeServer({});
    const env = hookEnv(home, server.base);
    const stalled = lateGit(home, 'log', 'exec sleep 5');
    try {
      await runHook(
        'session-record.mjs',
        {session_id: 'abab0000', cwd: repo, reason: 'other'},
        {...env, PATH: `${stalled}${delimiter}${process.env.PATH}`}
      );
      const dir = pendingEndDir(env);
      const kept = readdirSync(dir).map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')));
      t.equal(kept.length, 1, 'the line is kept for the next start');
      t.equal(kept[0].line.kind, 'end');
      t.notOk('commits' in kept[0].line, 'unknown, never none');
    } finally {
      await server.close();
      removeAll(home);
    }
  }
);

test(
  'an end that a start sends while its hook still reads is sent once',
  {skip: process.platform === 'win32'},
  async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'vs-demo'));
    const month = new Date().toISOString().slice(0, 7);
    const path = `/data/projects/vs-demo/data/sessions/${month}.jsonl`;
    const server = await fakeServer({
      [`GET ${path}`]: {status: 404, body: {code: 'notFound'}},
      [`POST ${path}`]: {body: {}}
    });
    const env = hookEnv(home, server.base);
    server.projects.set(remoteOf(repo), 'vs-demo');
    const sent = join(home, 'sent');
    const late = lateGit(home, 'log', `while [ ! -e '${sent}' ]; do sleep 0.05; done`);
    const dir = pendingEndDir(env);
    try {
      const ending = runHook(
        'session-record.mjs',
        {session_id: 'aaaa0000', cwd: repo, reason: 'other'},
        {...env, PATH: `${late}${delimiter}${process.env.PATH}`}
      );
      for (let i = 0; i < 100 && !(existsSync(dir) && readdirSync(dir).length); ++i)
        await sleep(50);
      await runHook(
        'session-mark.mjs',
        {session_id: 'bbbb0000', cwd: repo, source: 'startup'},
        env
      );
      writeFileSync(sent, '');
      await ending;
      const holders = server.requests
        .filter(r => r.method === 'POST' && r.path === path)
        .map(r => r.json.holder);
      t.deepEqual(holders, [`${host}/aaaa0000`], 'by the start alone');
      t.deepEqual(readdirSync(dir), [], 'and nothing waits');
    } finally {
      writeFileSync(sent, '');
      await server.close();
      removeAll(home);
    }
  }
);

test('with no transcript path, the session record reads the transcript where Claude Code keeps it', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'site.example.com'));
  const config = join(home, 'claude-config');
  const name = repo.replace(/[^a-zA-Z0-9]/g, '-');
  t.matchString(name, /-site-example-com$/, 'a dot is a dash too');
  mkdirSync(join(config, 'projects', name), {recursive: true});
  writeFileSync(
    join(config, 'projects', name, 'feedface-0000.jsonl'),
    JSON.stringify({
      timestamp: '2026-09-30T01:00:00.000Z',
      message: {role: 'user', content: 'hi'}
    }) + '\n'
  );
  const month = new Date().toISOString().slice(0, 7);
  const server = await fakeServer({
    [`POST /data/projects/site.example.com/data/sessions/${month}.jsonl`]: {body: {}}
  });
  const env = hookEnv(home, server.base, {CLAUDE_CONFIG_DIR: config});
  server.projects.set(remoteOf(repo), 'site.example.com');
  await runHook(
    'session-record.mjs',
    {session_id: 'feedface-0000', cwd: repo, reason: 'prompt_input_exit'},
    env
  );
  t.equal(server.requests.at(-1).json.started, '2026-09-30T01:00:00Z', 'its start, from it');
  await server.close();
  removeAll(home);
});

// A shell's `sleep` stands in for a slow runner's git, as CI's Windows runner had; Windows runs no
// shell script as `git`.
(process.platform === 'win32' ? test.skip : test)(
  'a session end whose git outlasts the budget sends nothing and keeps its line for the next start',
  async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'vs-demo'));
    const realGit = execFileSync('sh', ['-c', 'command -v git'], {encoding: 'utf8'}).trim();
    const bin = join(home, 'slow-bin');
    mkdirSync(bin);
    // Slow at the commits' read alone, past the origin's: the reads that come after the project.
    const script = [
      '#!/bin/sh',
      'for arg in "$@"; do [ "$arg" = log ] && sleep 2; done',
      `exec "${realGit}" "$@"`,
      ''
    ].join('\n');
    writeFileSync(join(bin, 'git'), script, {mode: 0o755});
    const month = new Date().toISOString().slice(0, 7);
    const server = await fakeServer({
      [`POST /data/projects/vs-demo/data/sessions/${month}.jsonl`]: {body: {}}
    });
    try {
      server.projects.set('github.com/example/vs-demo', 'vs-demo');
      const env = hookEnv(home, server.base);
      await runHook('rules.mjs', {cwd: repo}, env);
      // The real budget: what this test checks.
      const slow = {
        ...env,
        PATH: `${bin}${delimiter}${env.PATH}`,
        PROGRAM_CLERK_END_BUDGET_MS: String(SESSION_END_BUDGET_MS)
      };
      const before = server.requests.length;
      await runHook(
        'session-record.mjs',
        {session_id: 'deadbeef-0009', cwd: repo, reason: 'prompt_input_exit'},
        slow
      );
      const appends = server.requests.slice(before).filter(r => r.method === 'POST');
      t.equal(appends.length, 0, 'no append once git has used the budget');
      const pending = join(home, 'state', 'program-clerk', 'pending-end');
      const kept = existsSync(pending) ? readdirSync(pending) : [];
      t.equal(kept.length, 1, 'the line waits on the machine');
      const {project, line} = JSON.parse(readFileSync(join(pending, kept[0]), 'utf8'));
      t.deepEqual([project, line.kind], ['vs-demo', 'end']);
    } finally {
      await server.close();
      removeAll(home);
    }
  }
);

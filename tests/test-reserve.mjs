import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {digestRun} from '../plugins/program-clerk/scripts/lib/digest-run.mjs';
import {run} from '../plugins/program-clerk/scripts/lib/queue-cli.mjs';
import {holderOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {itemsTaken, stampFile} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {projectState} from './containers/stand-in.mjs';
import {
  fakeServer,
  hookEnv,
  host,
  makeRepo,
  removeAll,
  runHook,
  runScript,
  scratch
} from './helpers.mjs';

const S1 = '6f1e2d3c-4b5a-4968-8776-655443322110';
const S2 = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d';
const ITEM = 'item:p/a-task';
const TEXT = '---\ntitle: A task.\n---\nWhat it asks for.\n';

const note = (slug, title, recordId) => ({
  path: `projects/p/queue/${slug}.md`,
  title,
  recordId,
  frontmatter: {title, section: 'backlog', sequence_key: 1}
});

const queueRoutes = () => ({
  'GET /notes/projects/': {body: {files: ['p/']}},
  'GET /notes/projects/p/queue/a-task.md': {body: TEXT},
  'POST /notes/query': ({json}) => ({
    body: {
      items:
        json.folder === 'projects/p/queue' && !json.match
          ? [note('a-task', 'A task.', 'ra'), note('b-task', 'B task.', 'rb')]
          : []
    }
  }),
  'POST /notes/edit': {body: {}},
  'PATCH /sections/ra/fm': {body: {}},
  'POST /notes/move': {body: {}}
});

const setup = async () => {
  const dir = scratch();
  const server = await fakeServer(queueRoutes());
  const base = {
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    XDG_CACHE_HOME: join(dir, 'cache'),
    XDG_STATE_HOME: join(dir, 'state')
  };
  const lines = [];
  const queue = (argv, session) =>
    run(argv, {env: {...base, CLAUDE_CODE_SESSION_ID: session}, out: line => lines.push(line)});
  const last = () => JSON.parse(lines.at(-1));
  const done = async () => {
    await server.close();
    removeAll(dir);
  };
  return {dir, server, base, lines, queue, last, done};
};

test('take reserves an item for the session, and another session is told who has it', async t => {
  const s = await setup();
  try {
    await s.queue(['take', 'p', 'A task.'], S1);
    t.deepEqual(s.last(), {
      path: 'projects/p/queue/a-task.md',
      resource: ITEM,
      holder: `${host}/${S1.slice(0, 8)}`,
      text: TEXT
    });
    t.equal(s.server.holderOf(ITEM), `${host}/${S1.slice(0, 8)}`, 'a lease named after the item');
    t.deepEqual(itemsTaken(S1, s.base), [ITEM], 'kept for the session, whose hooks renew it');
    await s.queue(['take', 'p', 'a-task'], S1);
    t.equal(s.server.holderOf(ITEM), `${host}/${S1.slice(0, 8)}`, 'taking it again renews it');
    t.deepEqual(itemsTaken(S1, s.base), [ITEM], 'once');
    await t.rejects(
      s.queue(['take', 'p', 'A task.'], S2),
      new RegExp(`A task\\. is taken by ${host}/${S1.slice(0, 8)}`),
      "another session's take is refused, naming the holder"
    );
    t.equal(s.server.holderOf(ITEM), `${host}/${S1.slice(0, 8)}`, 'which keeps it');
    await s.queue(['take', 'p', 'B task.'], S2);
    t.equal(s.last().text, null, 'a text that was not read is said, and the item is taken');
    t.equal(s.server.holderOf('item:p/b-task'), `${host}/${S2.slice(0, 8)}`);
  } finally {
    await s.done();
  }
});

test("take names the agent whose shell it runs in, and claims for as long as that agent's leases last", async t => {
  const s = await setup();
  const take = env =>
    runScript('queue.mjs', ['take', 'p', 'A task.'], {
      cwd: s.dir,
      env: hookEnv(s.dir, s.server.base, env)
    });
  const claim = () => s.server.requests.findLast(r => r.path === '/leases/claim');
  try {
    let r = await take({KIRO_SESSION_ID: S1});
    t.equal(r.code, 0, r.stderr);
    t.matchString(claim().agent, /^program-clerk-plugin\/\S+ \(agent-plugins\)$/);
    t.equal(claim().json.ttlSeconds, 1200);
    r = await take({GROK_SESSION_ID: S1});
    t.equal(r.code, 0, r.stderr);
    t.matchString(claim().agent, / \(grok\)$/);
    t.equal(claim().json.holder, `${host}/${S1.slice(0, 8)}`);
    t.notOk('ttlSeconds' in claim().json, "the server's own, where a session's end releases it");
    r = await take({CLAUDE_CODE_SESSION_ID: S1});
    t.equal(r.code, 0, r.stderr);
    t.matchString(claim().agent, /^program-clerk-plugin\/\S+$/);
  } finally {
    await s.done();
  }
});

test('list shows who holds each item; release and archive free it', async t => {
  const s = await setup();
  try {
    await s.queue(['take', 'p', 'A task.'], S1);
    s.lines.length = 0;
    await s.queue(['list', 'p'], S2);
    t.deepEqual(s.lines, [
      `backlog\t0\tA task.\ttaken by ${host}/${S1.slice(0, 8)}`,
      'backlog\t0\tB task.',
      '2 items'
    ]);
    await s.queue(['list', 'p', '--json'], S2);
    t.deepEqual(
      s.last().map(i => i.takenBy ?? null),
      [`${host}/${S1.slice(0, 8)}`, null]
    );
    await t.rejects(
      s.queue(['release', 'p', 'A task.'], S2),
      /not this session's/,
      'only its holder'
    );
    await s.queue(['release', 'p', 'A task.'], S1);
    t.deepEqual(s.last(), {path: 'projects/p/queue/a-task.md', resource: ITEM, released: true});
    t.equal(s.server.holderOf(ITEM), '', 'released');
    t.deepEqual(itemsTaken(S1, s.base), []);
    await s.queue(['take', 'p', 'A task.'], S2);
    await s.queue(['archive', 'p', 'A task.', '--reason', 'shipped', '--trail', 'abc1234'], S2);
    t.equal(s.server.holderOf(ITEM), '', 'archiving its item releases it');
    t.deepEqual(itemsTaken(S2, s.base), []);
  } finally {
    await s.done();
  }
});

test("the session's hooks renew its items and release them at its end", async t => {
  const s = await setup();
  const home = join(s.dir, 'home');
  mkdirSync(home);
  const repo = makeRepo(join(home, 'repo'));
  const env = {
    ...hookEnv(home, s.server.base),
    XDG_CACHE_HOME: s.base.XDG_CACHE_HOME,
    XDG_STATE_HOME: s.base.XDG_STATE_HOME
  };
  try {
    await s.queue(['take', 'p', 'A task.'], S1);
    writeFileSync(stampFile(holderOf(S1), ITEM, env), '0'); // its renewal is due
    await runHook('after-tool.mjs', {session_id: S1, cwd: repo, tool_name: 'Bash'}, env);
    t.ok(
      s.server.requests.some(r => r.path === '/leases/renew' && r.json?.resource === ITEM),
      'renewed once due'
    );
    await runHook('lease-release.mjs', {session_id: S1, cwd: repo, reason: 'other'}, env);
    t.equal(s.server.holderOf(ITEM), '', 'released at the end');
    t.deepEqual(itemsTaken(S1, s.base), []);
  } finally {
    await s.done();
  }
});

test("/pickup's digest names each item taken now, and who has it", async t => {
  const s = await setup();
  const cwd = join(s.dir, 'p');
  mkdirSync(cwd);
  s.server.routes['POST /system/resume-project'] = {body: projectState('p')};
  try {
    await s.queue(['take', 'p', 'A task.'], S1);
    const {digest} = await digestRun({
      cwd,
      project: 'p',
      env: {...s.base, CLAUDE_CODE_SESSION_ID: S2},
      outageMs: 0
    });
    t.matchString(digest, new RegExp(`Taken now:\\n- A task\\., by ${host}/${S1.slice(0, 8)}`));
    t.notOk(digest.includes('B task., by'), 'an item no one took is not listed');
  } finally {
    await s.done();
  }
});

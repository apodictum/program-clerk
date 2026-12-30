import test from 'tape-six';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import {delimiter, dirname, join} from 'node:path';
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
  scratch,
  slashed,
  startOf
} from './helpers.mjs';
import {
  connectionOf,
  hashOf,
  personKeyFileOf
} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {
  readMode,
  readSession,
  saveSession,
  stampFile
} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {ON_SCREEN} from '../plugins/program-clerk/scripts/lib/on-screen.mjs';

const S1 = 'aaaa1111beef';
const S2 = 'bbbb2222beef';
const ME1 = `${host}/aaaa1111`;
const ME2 = `${host}/bbbb2222`;
const ROLE = 'repo:github.com/example/repo';

const escaped = text => text.replace(/[.^$*+?()[\]{}|\\/]/g, '\\$&');
const start = (cwd, session_id, extra = {}) => ({session_id, cwd, ...extra});
const edit = (file, session_id, cwd, extra = {}) => ({
  tool_name: 'Edit',
  tool_input: {file_path: file},
  session_id,
  cwd,
  ...extra
});
const after = (cwd, session_id, extra = {}) => ({session_id, cwd, tool_name: 'Read', ...extra});

const leaseDir = home => join(home, 'cache', 'program-clerk', 'lease');
/** Makes each session's next tool call check its lease, as a quarter of an hour does. */
const expire = home => {
  for (const name of readdirSync(leaseDir(home)))
    if (name.endsWith('.renew')) writeFileSync(join(leaseDir(home), name), '0');
};
const holderFileOf = (home, resource) => join(leaseDir(home), hashOf(resource));
const safe = holder => holder.replace(/[^A-Za-z0-9._-]/g, '_');
const tokenFileOf = (home, holder, resource) =>
  join(home, 'state', 'program-clerk', 'tokens', safe(holder), hashOf(resource));
const markerOf = (home, holder) =>
  join(home, 'state', 'program-clerk', 'pending-release', safe(holder));

/** The settings note's answer to the folder query, with `leases` set or none. */
const settingsRoute = leases => ({
  'POST /notes/query': ({json}) =>
    json?.folder === '_admin'
      ? {
          body: {
            folder: '_admin',
            items:
              leases === undefined
                ? []
                : [{path: '_admin/settings.md', frontmatter: {type: 'meta', leases}}],
            total: leases === undefined ? 0 : 1
          }
        }
      : {body: {items: []}}
});

test('every hook fails open on what it cannot know', async t => {
  const home = scratch();
  const nonRepo = join(home, 'plain');
  mkdirSync(nonRepo);
  const none = hookEnv(home, null);
  const dead = hookEnv(home, DEAD);

  let r = await runHook('lease-claim.mjs', start(nonRepo, S1), none);
  t.deepEqual([r.code, r.stdout], [0, ''], 'claim: no key is silent');
  r = await runHook('lease-release.mjs', start(nonRepo, S1), none);
  t.deepEqual([r.code, r.stdout], [0, ''], 'release: no key is silent');
  t.notOk(existsSync(markerOf(home, ME1)), 'release: no key leaves no marker');
  r = await runHook('lease-gate.mjs', edit(join(nonRepo, 'x'), S1, nonRepo), none);
  t.equal(r.code, 0, 'gate: no key allows');
  r = await runHook('after-tool.mjs', after(nonRepo, S1), none);
  t.deepEqual([r.code, r.stdout], [0, ''], 'after a tool: no key is silent');

  r = await runHook('after-tool.mjs', after(nonRepo, S1, {agent_id: 'sub-1'}), dead);
  t.deepEqual([r.code, r.stdout], [0, ''], 'after a tool: a sub-agent is silent');
  r = await runHook('after-tool.mjs', after(nonRepo, S1), dead);
  t.deepEqual([r.code, r.stdout], [0, ''], 'after a tool: a folder outside a checkout is silent');
  r = await runHook('lease-claim.mjs', start(nonRepo, S1), dead);
  t.deepEqual([r.code, r.stdout], [0, ''], 'claim: a folder outside a checkout is silent');

  const repo = makeRepo(join(home, 'repo'));
  r = await runHook('lease-claim.mjs', start(repo, S1, {agent_id: 'sub-1'}), dead);
  t.deepEqual([r.code, r.stdout], [0, ''], 'claim: a sub-agent is silent');
  r = await runHook('lease-claim.mjs', start(repo, S1), dead);
  t.deepEqual([r.code, r.stdout], [0, ''], 'claim: an unreachable server is silent');

  r = await runHook('lease-release.mjs', start(repo, S1), dead);
  t.deepEqual([r.code, r.stdout], [0, ''], 'release: an unreachable server is silent');
  t.equal(
    readFileSync(markerOf(home, ME1), 'utf8'),
    ME1,
    'release: it leaves a marker naming the holder'
  );
  removeAll(home);
});

test('a session start whose git fails holds no lease, and the next tool call claims it', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer();
  const env = hookEnv(home, server.base);
  // A PATH with no git on it: git cannot start, on every system.
  const noGit = {...env};
  for (const name of Object.keys(noGit)) if (/^path$/i.test(name)) delete noGit[name];
  noGit.PATH = join(home, 'no-git');
  mkdirSync(noGit.PATH);
  const claims = () => server.requests.filter(q => q.path === '/leases/claim').length;
  let r = await runHook('lease-claim.mjs', start(repo, S1), noGit);
  t.equal(r.code, 0);
  t.matchString(startOf(r.stdout).context, /^\[pc\] git is not on this machine's PATH/);
  t.matchString(startOf(r.stdout).context, /holds no lease/);
  t.matchString(startOf(r.stdout).screen, /^Program Clerk: Git isn't on this machine's PATH/);
  t.equal(claims(), 0, 'no claim under a key git did not give');
  r = await runHook('after-tool.mjs', after(repo, S1), env);
  t.equal(r.code, 0);
  t.equal(claims(), 1, 'the next tool call, with git, claims it');
  t.equal(server.holderOf(`${ROLE}@${host}:${repo}`), ME1);
  await server.close();
  removeAll(home);
});

test('a refused claim is said once, and the edit still goes through', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const key = `${ROLE}@${host}:${repo}`;

  let server = await fakeServer({'POST /leases/claim': {status: 401, body: {}}});
  let r = await runHook('lease-claim.mjs', start(repo, S1), hookEnv(home, server.base));
  t.equal(r.code, 0);
  t.matchString(
    r.stdout,
    new RegExp(`^\\[pc\\] lease: ${escaped(key)} — not claimed: the server answered HTTP 401`),
    'the claim names the key and the status'
  );
  t.matchString(r.stdout, /holds no lease/);
  await server.close();

  server = await fakeServer({
    'POST /leases/claim': {status: 400, body: {code: 'badRequest', error: 'rank must be a number'}}
  });
  const env = hookEnv(home, server.base);
  r = await runHook('after-tool.mjs', after(repo, S1), env);
  t.matchString(
    contextOf(r.stdout),
    /not claimed: the server answered HTTP 400 \(badRequest\)/,
    'a refused re-claim reaches the context'
  );
  r = await runHook('after-tool.mjs', after(repo, S1), env);
  t.deepEqual([r.code, r.stdout], [0, ''], 'said once, not on every tool call');
  r = await runHook('lease-gate.mjs', edit(join(repo, 'x'), S1, repo), env);
  t.equal(r.code, 0, 'the gate still allows the edit');
  await server.close();
  removeAll(home);
});

test("a refused lookup is said at that call's end, once a window; a restart is silent", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const key = `${ROLE}@${host}:${repo}`;
  const refuse = {status: 429, headers: {'retry-after': '1'}, body: {code: 'tooManyRequests'}};
  let server = await fakeServer({
    'GET /leases': refuse,
    'POST /leases/claim': refuse,
    'POST /notes/query': refuse,
    'GET /system/notices': refuse
  });
  const env = hookEnv(home, server.base);
  const elsewhere = slashed(home);

  let r = await runHook('lease-gate.mjs', edit(join(repo, 'x'), 'feedfacecafe', elsewhere), env);
  t.deepEqual([r.code, r.stdout], [0, ''], 'the edit goes through silently');
  r = await runHook('after-tool.mjs', after(elsewhere, 'feedfacecafe'), env);
  t.equal(
    contextOf(r.stdout).split(/\r?\n/)[0],
    `[pc] lease: the check of ${key} was refused (HTTP 429, tooManyRequests), so this edit went through unchecked, as when Program Clerk is unreachable. If another session holds ${key}, move the change to a worktree and a handoff addressed to it (the handoff skill). Said once per 15 minutes a checkout.`
  );
  r = await runHook('after-tool.mjs', after(elsewhere, 'feedfacecafe'), env);
  t.equal(contextOf(r.stdout), '', 'said once');
  await runHook('lease-gate.mjs', edit(join(repo, 'x'), 'feedfacecafe', elsewhere), env);
  r = await runHook('after-tool.mjs', after(elsewhere, 'feedfacecafe'), env);
  t.equal(contextOf(r.stdout), '', 'a second refusal in the window stays unsaid');

  await runHook('lease-gate.mjs', edit(join(repo, 'x'), 'abad1deacafe', elsewhere), env);
  r = await runHook('after-tool.mjs', after(elsewhere, 'abad1deacafe'), env);
  t.matchString(contextOf(r.stdout), /was refused/, 'another session hears its own');

  await runHook(
    'lease-gate.mjs',
    edit(join(repo, 'x'), 'c0ffeecafe00', elsewhere, {agent_id: 'sub-1'}),
    env
  );
  r = await runHook('after-tool.mjs', after(elsewhere, 'c0ffeecafe00'), env);
  t.equal(contextOf(r.stdout), '', "a sub-agent's refusal is not its parent's");
  r = await runHook('after-tool.mjs', after(elsewhere, 'c0ffeecafe00', {agent_id: 'sub-1'}), env);
  t.matchString(contextOf(r.stdout), /was refused/, 'a sub-agent hears its own');
  await server.close();

  for (const status of [502, 503, 504]) {
    server = await fakeServer({
      'GET /leases': {status, body: {code: 'tenantUnavailable'}},
      'POST /notes/query': {status, body: {}}
    });
    const session = `0dd0${status}cafe`;
    const env = hookEnv(home, server.base);
    await runHook('lease-gate.mjs', edit(join(repo, 'x'), session, elsewhere), env);
    r = await runHook('after-tool.mjs', after(elsewhere, session), env);
    t.deepEqual([r.code, r.stdout], [0, ''], `a ${status} during a restart is silent`);
    await server.close();
  }
  await runHook(
    'lease-gate.mjs',
    edit(join(repo, 'x'), 'deadbeefcafe', elsewhere),
    hookEnv(home, DEAD)
  );
  r = await runHook('after-tool.mjs', after(elsewhere, 'deadbeefcafe'), hookEnv(home, DEAD));
  t.deepEqual([r.code, r.stdout], [0, ''], 'an unreachable server is silent');
  removeAll(home);
});

test('two sessions in one checkout: the first holds it, the second is subordinate', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const key = `${ROLE}@${host}:${repo}`;
  const server = await fakeServer(settingsRoute(undefined));
  const env = hookEnv(home, server.base);

  let r = await runHook('lease-claim.mjs', start(repo, S1), env);
  t.matchString(
    r.stdout,
    new RegExp(`claimed \\(cwd\\) as ${ME1} \\(TTL 3h\\)`),
    'session 1 claims'
  );
  t.matchString(
    r.stdout,
    /Leases are keyed by checkout .*: the default, with no setting in _admin\/settings\.md\.$/m,
    'the mode and its source are said'
  );
  t.equal(server.holderOf(key), ME1, 'the server shows session 1 holding the checkout key');
  const lease = server.leases.get(key);
  t.deepEqual(
    [lease.rank, lease.takeoverAfter, lease.priority],
    [10, 3600, null],
    'rank 10, an hour to take over, no priority'
  );
  t.ok(readFileSync(tokenFileOf(home, ME1, key), 'utf8').length > 0, 'the claim token is kept');

  r = await runHook('lease-claim.mjs', start(repo, S1), env);
  t.matchString(r.stdout, new RegExp(`renewed \\(cwd\\) as ${ME1}`), 'a second claim renews');

  const tokenFile = tokenFileOf(home, ME1, key);
  const token = readFileSync(tokenFile, 'utf8');
  writeFileSync(tokenFile, '');
  r = await runHook('lease-claim.mjs', start(repo, S1), env);
  t.matchString(r.stdout, /whose token this machine no longer has/, 'a lost token is said');
  t.doesNotMatchString(r.stdout, /SUBORDINATE/, 'and not read as another holder');
  writeFileSync(tokenFile, token);

  expire(home);
  r = await runHook('lease-gate.mjs', edit(join(repo, 'a.txt'), S1, repo), env);
  t.equal(r.code, 0, "the holder's own edit is allowed");
  t.ok(
    server.requests.some(q => q.path === '/leases/renew' && q.json?.claimToken === token),
    'and renews with the token'
  );

  r = await runHook('lease-claim.mjs', start(repo, S2), env);
  t.matchString(
    r.stdout,
    new RegExp(`held by ${ME1} \\(cwd, since`),
    'session 2 is told who holds it'
  );
  t.equal(
    startOf(r.stdout).screen,
    `Program Clerk: ${ON_SCREEN.heldBySession(ME1)}`,
    'and so is the person'
  );
  t.matchString(r.stdout, /SUBORDINATE/);
  t.matchString(
    startOf(r.stdout).context,
    new RegExp(`handoff to "${escaped(ROLE)}"`),
    'its handoffs go to the repository'
  );
  removeAll(leaseDir(home));
  r = await runHook('lease-gate.mjs', edit(join(repo, 'a.txt'), S2, repo), env);
  t.equal(r.code, 2, "session 2's edit is blocked");
  t.matchString(r.stderr, new RegExp(`held by ${ME1}`));
  t.matchString(
    r.stderr,
    new RegExp(`a handoff addressed to "${escaped(ROLE)}"`),
    'the block names the handoff address'
  );

  await runHook('lease-release.mjs', start(repo, S2), env);
  t.equal(server.holderOf(key), ME1, "session 2's release leaves session 1's lease");
  await runHook('lease-release.mjs', start(repo, S1), env);
  t.equal(server.holderOf(key), '', "session 1's release clears it");
  t.notOk(existsSync(tokenFileOf(home, ME1, key)), 'and drops the token');
  t.notOk(existsSync(markerOf(home, ME1)), 'a release that finishes leaves no marker');

  await server.close();
  removeAll(home);
});

// A git that names each of its runs in a file. Windows runs no sh script as git.
test(
  "an edit in the session's own checkout asks git nothing, and one that leads elsewhere does",
  {skip: process.platform === 'win32'},
  async t => {
    const home = scratch();
    const repo = makeRepo(join(home, 'repo'));
    const other = makeRepo(join(home, 'other'));
    const server = await fakeServer(settingsRoute(undefined));
    const bin = join(home, 'bin');
    const log = join(home, 'git.log');
    mkdirSync(bin);
    const path = process.env.PATH.replaceAll("'", "'\\''");
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\necho "$*" >> '${log}'\nPATH='${path}' exec git "$@"\n`,
      {mode: 0o755}
    );
    const env = {...hookEnv(home, server.base), PATH: `${bin}${delimiter}${process.env.PATH}`};
    const runs = async (file, session) => {
      writeFileSync(log, '');
      const r = await runHook('lease-gate.mjs', edit(file, session, repo), env);
      return [r.code, readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean).length];
    };
    try {
      await runHook('lease-claim.mjs', start(repo, S1), env);
      t.deepEqual(await runs(join(repo, 'a.txt'), S1), [0, 0], 'a file of its checkout');
      t.deepEqual(await runs(join(repo, 'new', 'deep', 'a.txt'), S1), [0, 0], 'in a new folder');
      const [code, asked] = await runs(join(other, 'a.txt'), S1);
      t.deepEqual([code, asked > 0], [0, true], "another checkout's file");

      await runHook('lease-claim.mjs', start(other, S2), env);
      symlinkSync(other, join(repo, 'link'));
      const [linked, more] = await runs(join(repo, 'link', 'a.txt'), S1);
      t.deepEqual([linked, more > 0], [2, true], 'a link to a checkout that another session holds');
    } finally {
      await server.close();
      removeAll(home);
    }
  }
);

test("a session's record names its stamp's file by a hash alone", t => {
  const home = scratch();
  const env = {XDG_CACHE_HOME: join(home, 'cache')};
  const session = 'cccc3333beef';
  const own = [`${host}/cccc3333`, 'repo:github.com/example/named', env];
  const file = join(home, 'cache', 'program-clerk', 'sessions', `${session}.json`);
  const hashed = stampFile(...own);
  saveSession(session, {mode: 'repository', resource: own[1]}, env);
  t.equal(readSession(session, env).own, hashOf(`${own[0]}\t${own[1]}`), 'the record has it');
  t.equal(stampFile(...own), hashed, 'and it names the same file');
  writeFileSync(file, JSON.stringify({resource: own[1], own: '../../../elsewhere'}));
  readSession(session, env);
  t.equal(stampFile(...own), hashed, 'a path in its place names nothing');
  removeAll(home);
});

test('the gate and the after-tool hook keep a session lease alive', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const key = `${ROLE}@${host}:${repo}`;
  const server = await fakeServer(settingsRoute(undefined));
  const env = hookEnv(home, server.base);
  const elsewhere = slashed(home);

  await runHook('lease-claim.mjs', start(repo, S1), env);
  server.leases.clear();
  removeAll(leaseDir(home));

  let r = await runHook('lease-gate.mjs', edit(join(repo, 'a.txt'), S1, repo), env);
  t.deepEqual([r.code, server.holderOf(key)], [0, ME1], 'an edit re-claims an unheld own checkout');

  server.leases.clear();
  removeAll(leaseDir(home));
  r = await runHook('lease-gate.mjs', edit(join(repo, 'a.txt'), 'cccc3333beef', elsewhere), env);
  t.deepEqual(
    [r.code, server.holderOf(key)],
    [0, ''],
    'an unheld checkout outside the cwd is allowed, never claimed'
  );

  r = await runHook('after-tool.mjs', after(repo, S1), env);
  t.deepEqual(
    [r.stdout, server.holderOf(key)],
    ['', ME1],
    'a tool call re-claims an unheld own checkout silently'
  );

  const sent = path => server.requests.filter(q => q.path === path).length;
  const asked = () => sent('/leases') + sent('/leases/renew') + sent('/leases/claim');
  let before = asked();
  await runHook('after-tool.mjs', after(repo, S1), env);
  t.equal(asked(), before, 'and the next one asks the server nothing');

  expire(home);
  removeAll(holderFileOf(home, key));
  before = sent('/leases/renew');
  await runHook('after-tool.mjs', after(repo, S1), env);
  await runHook('after-tool.mjs', after(repo, S1), env);
  t.equal(sent('/leases/renew'), before + 1, 'one due sends one renewal');
  t.equal(server.holderOf(key), ME1);

  await runHook('lease-claim.mjs', start(repo, S2), env);
  expire(home);
  removeAll(holderFileOf(home, key));
  r = await runHook('after-tool.mjs', after(repo, S2), env);
  t.deepEqual(
    [r.stdout, server.holderOf(key)],
    ['', ME1],
    "a second session's tool call is a silent no-op"
  );
  removeAll(holderFileOf(home, key));
  before = asked();
  await runHook('after-tool.mjs', after(repo, S2), env);
  t.equal(asked(), before, 'whose check is not due again');
  before = sent('/leases/renew');
  await runHook('after-tool.mjs', after(repo, S1), env);
  t.equal(sent('/leases/renew'), before + 1, 'and the holder renews all the same');

  server.leases.clear();
  removeAll(leaseDir(home));
  r = await runHook('after-tool.mjs', after(repo, S2, {agent_id: 'sub-1'}), env);
  t.equal(server.holderOf(key), '', "a sub-agent's tool call never claims");

  await server.close();
  removeAll(home);
});

test('an outage costs a hook its budget once, and the tool calls after it one check a minute', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  let out = () => new Promise(() => {});
  const server = await fakeServer({
    ...settingsRoute(undefined),
    'GET /leases': () => out(),
    'GET /system/notices': () => out()
  });
  const env = hookEnv(home, server.base);
  const lookups = () => server.requests.filter(q => q.path === '/leases').length;
  const mark = join(home, 'cache', 'program-clerk', 'outage');

  const shipped = {...env};
  delete shipped.PROGRAM_CLERK_HOOK_BUDGET_MS;
  delete shipped.PROGRAM_CLERK_RETRY_DELAYS;
  let r = await runHook('lease-gate.mjs', edit(join(repo, 'a.txt'), S1, repo), shipped);
  t.deepEqual([r.code, r.stderr], [0, ''], 'an edit goes through when the server never answers');
  t.ok(existsSync(mark), 'and the outage is remembered within the budget that ships');

  out = () => ({status: 502, body: {}});
  let before = lookups();
  await runHook('after-tool.mjs', after(repo, S1), env);
  t.equal(lookups(), before + 1, 'a tool call checks the lease once');
  await runHook('after-tool.mjs', after(repo, S1), env);
  t.equal(lookups(), before + 1, 'the next one within the minute does not');
  before = lookups();
  await runHook('lease-gate.mjs', edit(join(repo, 'a.txt'), S1, repo), env);
  t.equal(lookups(), before + 1, 'an edit always does, so the gate is back with the server');

  for (const name of readdirSync(leaseDir(home)))
    if (name.endsWith('.unanswered')) writeFileSync(join(leaseDir(home), name), '0');
  out = () => ({body: {items: [], notices: []}});
  await runHook('after-tool.mjs', after(repo, S1), env);
  t.equal(
    server.holderOf(`${ROLE}@${host}:${repo}`),
    ME1,
    'a minute later, a tool call claims the checkout'
  );
  await server.close();
  removeAll(home);
});

test('a stranded release is finished by the next session, and a lost lease is said once', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const key = `${ROLE}@${host}:${repo}`;
  const server = await fakeServer(settingsRoute(undefined));
  const env = hookEnv(home, server.base);

  await runHook('lease-claim.mjs', start(repo, S1), env);
  await runHook('lease-release.mjs', start(repo, S1), hookEnv(home, DEAD));
  t.ok(existsSync(markerOf(home, ME1)), 'a release that reached nothing leaves its marker');
  t.equal(server.holderOf(key), ME1, 'and the lease');
  let r = await runHook('lease-claim.mjs', start(repo, S2), env);
  t.matchString(
    r.stdout,
    new RegExp(`claimed \\(cwd\\) as ${ME2}`),
    'the next session releases it and claims'
  );
  t.notOk(existsSync(markerOf(home, ME1)), 'and drops the marker');
  await runHook('lease-release.mjs', start(repo, S2), env);
  t.equal(readdirSync(join(home, 'state', 'program-clerk', 'pending-release')).length, 0);

  await runHook('lease-claim.mjs', start(repo, S1), env);
  server.leases.clear();
  await runHook('lease-claim.mjs', start(repo, S2), env);
  t.equal(server.holderOf(key), ME2, 'the lease passed to session 2');
  expire(home);
  r = await runHook('after-tool.mjs', after(repo, S1), env);
  t.matchString(
    contextOf(r.stdout),
    new RegExp(`now held by ${ME2}.*SUBORDINATE`),
    'session 1 is told once'
  );
  expire(home);
  r = await runHook('after-tool.mjs', after(repo, S1), env);
  t.equal(contextOf(r.stdout), '', 'and not again');

  await server.close();
  removeAll(home);
});

test('a session that starts again where another now holds the checkout is told at its start alone', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer(settingsRoute(undefined));
  const env = hookEnv(home, server.base);
  try {
    await runHook('lease-claim.mjs', start(repo, S1), env);
    server.leases.clear();
    await runHook('lease-claim.mjs', start(repo, S2), env);
    let r = await runHook('lease-claim.mjs', start(repo, S1, {source: 'resume'}), env);
    t.matchString(r.stdout, /SUBORDINATE/);
    expire(home);
    r = await runHook('after-tool.mjs', after(repo, S1), env);
    t.equal(contextOf(r.stdout), '');
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('a subordinate session is told when it gets the checkout, by a tool call or an edit', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const key = `${ROLE}@${host}:${repo}`;
  const server = await fakeServer(settingsRoute(undefined));
  const env = hookEnv(home, server.base);
  const HOLDS = new RegExp(`^\\[pc\\] lease: .*\\(${ME2}\\) holds ${escaped(key)} now`);
  try {
    for (const edits of [false, true]) {
      await runHook('lease-claim.mjs', start(repo, S1), env);
      let r = await runHook('lease-claim.mjs', start(repo, S2), env);
      t.matchString(r.stdout, /SUBORDINATE/);
      await runHook('lease-release.mjs', start(repo, S1), env);
      if (edits) {
        r = await runHook('lease-gate.mjs', edit(join(repo, 'a.txt'), S2, repo), env);
        t.equal(r.code, 0, 'its edit goes through');
        t.equal(server.holderOf(key), ME2, 'and claims the checkout');
      }
      r = await runHook('after-tool.mjs', after(repo, S2), env);
      t.equal(server.holderOf(key), ME2);
      t.matchString(contextOf(r.stdout), HOLDS, 'its next tool result says so');
      expire(home);
      r = await runHook('after-tool.mjs', after(repo, S2), env);
      t.equal(contextOf(r.stdout), '', 'once');
      await runHook('lease-release.mjs', start(repo, S2), env);
    }

    await runHook('lease-claim.mjs', start(repo, S1), env);
    await runHook('lease-claim.mjs', start(repo, S2), env);
    await runHook('lease-release.mjs', start(repo, S1), env);
    let r = await runHook('lease-claim.mjs', start(repo, S2, {source: 'compact'}), env);
    t.matchString(r.stdout, new RegExp(`claimed \\(cwd\\) as ${ME2}`), 'a start says it by itself');
    server.leases.clear();
    removeAll(leaseDir(home));
    r = await runHook('after-tool.mjs', after(repo, S2), env);
    t.deepEqual([contextOf(r.stdout), server.holderOf(key)], ['', ME2], 'and ends what was owed');
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('a session resumed before its release was finished keeps its lease', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const other = makeRepo(join(home, 'other'));
  const key = `${ROLE}@${host}:${repo}`;
  const server = await fakeServer(settingsRoute(undefined));
  const env = hookEnv(home, server.base);
  const outage = hookEnv(home, DEAD);
  try {
    await runHook('lease-claim.mjs', start(repo, S1), env);
    await runHook('lease-release.mjs', start(repo, S1), outage);
    await runHook('lease-claim.mjs', start(repo, S1, {source: 'resume'}), outage);
    rmSync(join(home, 'cache', 'program-clerk', 'outage'), {recursive: true, force: true});
    await runHook('lease-claim.mjs', start(other, S2), env);
    t.equal(server.holderOf(key), ME1, "another session's start lets it be");
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('a session start says it when git refuses the repository', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer(settingsRoute(undefined));
  // As in another user's repository; the system's configuration could allow it.
  const refused = {GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_NOSYSTEM: '1'};
  const env = hookEnv(home, server.base, refused);
  try {
    let r = await runHook('lease-claim.mjs', start(repo, S1), env);
    t.matchString(
      startOf(r.stdout).context,
      /^\[pc\] lease: not claimed, because git .*\(fatal: detected dubious ownership .*holds no lease yet/
    );
    r = await runHook('lease-gate.mjs', edit(join(repo, 'a.txt'), S1, repo), env);
    t.equal(r.code, 0, 'and the gate fails open');
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('a session start clears what ended sessions left, and keeps what live ones use', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const key = `${ROLE}@${host}:${repo}`;
  const server = await fakeServer(settingsRoute(undefined));
  const env = hookEnv(home, server.base);
  const state = join(home, 'state', 'program-clerk');
  const cache = join(home, 'cache', 'program-clerk');
  const monthsAgo = new Date(Date.now() - 40 * 864e5);
  const put = (file, old) => {
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, 'x');
    if (old) utimesSync(file, monthsAgo, monthsAgo);
    return file;
  };
  const ENDED = `${host}/0e0ded00`;
  const gone = [
    put(join(cache, 'sessions', '0e0ded00beef.json'), true),
    put(join(cache, 'lease', 'old.refused'), true),
    put(join(state, 'mode-0000000000000000'), true),
    put(join(state, 'pending-end', '0000000000000000-old.json'), true),
    put(tokenFileOf(home, ENDED, key), true)
  ];
  const kept = [
    put(join(cache, 'sessions', 'cccc3333beef.json'), false),
    put(join(cache, 'lease', 'new.refused'), false),
    put(join(state, 'pending-end', '0000000000000000-new.json'), false),
    put(tokenFileOf(home, `${host}/cccc3333`, key), false),
    put(join(state, 'key'), true)
  ];

  await runHook('lease-claim.mjs', start(repo, S1), env);
  t.deepEqual(gone.filter(existsSync), [], 'what ended sessions left goes');
  t.notOk(existsSync(join(state, 'tokens', safe(ENDED))), 'with its emptied holder folder');
  t.deepEqual(
    kept.filter(file => !existsSync(file)),
    [],
    "what live sessions use stays, and the person's own key"
  );
  t.ok(existsSync(tokenFileOf(home, ME1, key)), "the starting session's own token");

  utimesSync(tokenFileOf(home, ME1, key), monthsAgo, monthsAgo);
  expire(home);
  await runHook('after-tool.mjs', after(repo, S1), env);
  await runHook('lease-claim.mjs', start(repo, S2), env);
  t.ok(existsSync(tokenFileOf(home, ME1, key)), "a renewal keeps a live session's token");

  const AGY = ['--harness=antigravity'];
  const conversation = '0c1d2e3f-4a5b-6c7d-8e9f-a0b1c2d3e4f5';
  const ME3 = `${host}/${conversation.slice(0, 8)}`;
  const quiet = [
    put(join(cache, 'sessions', '9a8b7c6d-0000-4000-8000-000000000000.json'), true),
    put(tokenFileOf(home, `${host}/9a8b7c6d`, key), true)
  ];
  server.leases.clear();
  removeAll(leaseDir(home));
  await runHook(
    'lease-claim.mjs',
    {conversationId: conversation, workspacePaths: [repo]},
    env,
    AGY
  );
  t.equal(server.holderOf(key), ME3, 'an Antigravity conversation claims');
  t.deepEqual(quiet.filter(existsSync), [], 'and a conversation long quiet leaves nothing behind');
  utimesSync(tokenFileOf(home, ME3, key), monthsAgo, monthsAgo);
  expire(home);
  await runHook('after-tool.mjs', {conversationId: conversation, cwd: repo}, env, AGY);
  t.ok(
    Date.now() - statSync(tokenFileOf(home, ME3, key)).mtimeMs < 864e5,
    "its renewal starts its token's age again"
  );

  await server.close();
  removeAll(home);
});

test('the account setting picks the key: checkout by default, repository when set', async t => {
  const home = scratch();
  const remote = 'git@github.com:example/repo.git';
  const one = makeRepo(join(home, 'one'), remote);
  const two = makeRepo(join(home, 'two'), remote);
  let server = await fakeServer(settingsRoute('repository'));
  let env = hookEnv(home, server.base);

  let r = await runHook('lease-claim.mjs', start(one, S1), env);
  t.matchString(
    r.stdout,
    new RegExp(`^\\[pc\\] lease: ${escaped(ROLE)} — claimed`),
    'repository mode keys by the remote alone'
  );
  t.matchString(
    r.stdout,
    /Leases are keyed by repository: the account's setting in _admin\/settings\.md\.$/m
  );
  r = await runHook('lease-claim.mjs', start(two, S2), env);
  t.matchString(r.stdout, /SUBORDINATE/, 'a second clone is subordinate in repository mode');

  const worktree = join(home, 'wt');
  git(one, 'worktree', 'add', '-q', worktree, '-b', 'wt-test');
  r = await runHook('lease-gate.mjs', edit(join(worktree, 'a.txt'), S2, slashed(home)), env);
  t.equal(r.code, 0, "a linked worktree of the leased repository is the protocol's path");
  await runHook('lease-release.mjs', start(one, S1), env);
  await runHook('lease-release.mjs', start(two, S2), env);
  await server.close();

  removeAll(join(home, 'cache'));
  server = await fakeServer(settingsRoute(undefined));
  env = hookEnv(home, server.base);
  r = await runHook('lease-claim.mjs', start(one, S1), env);
  t.matchString(r.stdout, new RegExp(`claimed \\(cwd\\) as ${ME1}`));
  r = await runHook('lease-claim.mjs', start(two, S2), env);
  t.matchString(
    r.stdout,
    new RegExp(`claimed \\(cwd\\) as ${ME2}`),
    'in checkout mode each clone has its own holder'
  );
  t.equal(server.holderOf(`${ROLE}@${host}:${one}`), ME1);
  t.equal(server.holderOf(`${ROLE}@${host}:${two}`), ME2);
  r = await runHook('lease-gate.mjs', edit(join(two, 'a.txt'), S1, one), env);
  t.equal(r.code, 2, "an edit into another session's clone is blocked");
  await server.close();
  removeAll(home);
});

test('in repository mode a session in a linked worktree claims nothing; its main checkout does', async t => {
  const home = scratch();
  const main = makeRepo(join(home, 'main'), 'git@github.com:example/repo.git');
  const linked = join(home, 'wt');
  git(main, 'worktree', 'add', '-q', linked, '-b', 'wt-test');
  let server = await fakeServer(settingsRoute('repository'));
  let env = hookEnv(home, server.base);

  let r = await runHook('lease-claim.mjs', start(linked, S1), env);
  t.equal(server.leases.size, 0, 'a session starting in the worktree claims no lease');
  t.matchString(
    r.stdout,
    new RegExp(
      `^\\[pc\\] lease: none claimed: this session works in a linked worktree of ${escaped(ROLE)}, and the repository's lease stays with its main checkout\\. Edits here need no lease\\. Leases are keyed by repository`
    ),
    'and says why'
  );
  r = await runHook('after-tool.mjs', after(linked, S1), env);
  t.equal(r.stdout, '', 'its tool calls say nothing');
  await runHook('after-tool.mjs', after(linked, 'cccc3333beef'), env);
  r = await runHook('lease-gate.mjs', edit(join(linked, 'a.txt'), S1, linked), env);
  t.equal(r.code, 0, 'its edits go through');
  t.equal(server.leases.size, 0, 'nor does a tool call claim it, with a start or without');

  r = await runHook('lease-claim.mjs', start(main, S2), env);
  t.equal(server.holderOf(ROLE), ME2, 'a session started after it in the main checkout holds it');
  t.matchString(r.stdout, new RegExp(`claimed \\(cwd\\) as ${ME2}`));
  await server.close();

  removeAll(join(home, 'cache'));
  server = await fakeServer(settingsRoute(undefined));
  env = hookEnv(home, server.base);
  await runHook('lease-claim.mjs', start(linked, S1), env);
  t.deepEqual(
    [...server.leases.keys()].map(key => key.startsWith(`${ROLE}@${host}:`) && key.endsWith('/wt')),
    [true],
    'in checkout mode the worktree is a checkout of its own, and claims its own key'
  );
  await server.close();
  removeAll(home);
});

test('the mode: kept for the session, the last read when unreadable, a bad value said', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer(settingsRoute('repository'));
  const env = hookEnv(home, server.base);
  const answer = routes => Object.assign(server.routes, routes);
  let r = await runHook('lease-claim.mjs', start(repo, S1), env);
  t.matchString(r.stdout, /keyed by repository: the account's setting/);

  answer(settingsRoute(undefined));
  server.requests.length = 0;
  r = await runHook('lease-claim.mjs', start(repo, S1, {source: 'compact'}), env);
  t.matchString(r.stdout, /keyed by repository/, 'a session keeps the mode it started with');
  t.notOk(
    server.requests.some(q => q.path === '/notes/query'),
    'and reads no setting again'
  );

  const monthsAgo = new Date(Date.now() - 40 * 864e5);
  const state = join(home, 'state', 'program-clerk');
  for (const name of readdirSync(state).filter(name => name.startsWith('mode-')))
    utimesSync(join(state, name), monthsAgo, monthsAgo);
  answer({'POST /notes/query': {status: 500, body: {}}});
  r = await runHook('lease-claim.mjs', start(repo, S2), env);
  t.matchString(
    r.stdout,
    /keyed by repository: the last value read on this machine/,
    'an unreadable setting uses the last one read, however long ago'
  );

  answer(settingsRoute('per-branch'));
  r = await runHook('lease-claim.mjs', start(repo, 'dddd4444beef'), env);
  t.matchString(
    startOf(r.stdout).context,
    /leases: "per-branch" in _admin\/settings\.md is neither checkout nor repository; the last value read/,
    'a value it does not know is said'
  );

  const fresh = scratch();
  answer({'POST /notes/query': {status: 500, body: {}}});
  r = await runHook('lease-claim.mjs', start(repo, 'eeee5555beef'), hookEnv(fresh, server.base));
  t.matchString(
    r.stdout,
    /keyed by checkout .*: the default, since the setting could not be read\.$/m,
    'with nothing read before, the default'
  );
  await server.close();
  removeAll(fresh);
  removeAll(home);
});

test('a checkout with no remote is keyed by its host and path in either mode', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'local'), null);
  const server = await fakeServer(settingsRoute('repository'));
  const r = await runHook('lease-claim.mjs', start(repo, S1), hookEnv(home, server.base));
  t.equal(server.holderOf(`repo:${host}:${repo}`), ME1);
  t.matchString(r.stdout, new RegExp(`claimed \\(cwd\\) as ${ME1}`));
  await server.close();
  removeAll(home);
});

test("the person's key file is the key, and PROGRAM_CLERK_KEY without one", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer(settingsRoute(undefined));
  const env = hookEnv(home, server.base);
  mkdirSync(dirname(personKeyFileOf(env)), {recursive: true});
  writeFileSync(personKeyFileOf(env), 'from-file\n');
  await runHook('lease-claim.mjs', start(repo, S1), env);
  t.ok(server.requests.length > 0);
  t.ok(
    server.requests.every(q => q.auth === 'Bearer from-file'),
    'the file wins'
  );
  server.requests.length = 0;
  rmSync(personKeyFileOf(env));
  await runHook('lease-claim.mjs', start(repo, S2), env);
  t.ok(server.requests.length > 0);
  t.ok(
    server.requests.every(q => q.auth === 'Bearer test-key'),
    'the variable stands in'
  );
  await server.close();
  removeAll(home);
});

test("every call names the plugin's version", async t => {
  const {version} = JSON.parse(
    readFileSync(
      new URL('../plugins/program-clerk/.claude-plugin/plugin.json', import.meta.url),
      'utf8'
    )
  );
  t.matchString(version, /^\d+\.\d+\.\d+/);
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  const server = await fakeServer(settingsRoute(undefined));
  const env = hookEnv(home, server.base);
  await runHook('lease-claim.mjs', start(repo, S1), env);
  await runHook('lease-release.mjs', start(repo, S1), env);
  t.ok(server.requests.length >= 3, 'the claim, the setting, the list, and the release');
  t.deepEqual([...new Set(server.requests.map(q => q.agent))], [`program-clerk-plugin/${version}`]);
  await server.close();
  removeAll(home);
});

test("the mode comes from the account's _admin note alone, since any key can write another", async t => {
  const home = scratch();
  const note = path => ({path, frontmatter: {type: 'meta', leases: 'repository'}});
  const server = await fakeServer({
    'POST /notes/query': ({json}) => ({
      body: {
        items:
          json?.folder === '_admin'
            ? [note('_admin/other.md'), note('_admin/old/settings.md')]
            : [note(`${json?.folder}/settings.md`)]
      }
    })
  });
  try {
    const env = hookEnv(home, server.base);
    const read = await readMode(connectionOf(env), Date.now() + 5000, env);
    t.deepEqual(read, {mode: 'checkout', source: 'default'});
    t.deepEqual(
      server.requests.map(r => r.json?.folder),
      ['_admin'],
      'one read, of that folder'
    );
  } finally {
    await server.close();
    removeAll(home);
  }
});

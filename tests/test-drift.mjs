import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {delimiter, join} from 'node:path';
import test from 'tape-six';
import {
  baselineNote,
  baselineOf,
  currentOf,
  driftReport,
  gitIn,
  npmVersions,
  reconcileLines,
  refreshBaseline
} from '../plugins/program-clerk/scripts/lib/drift.mjs';
import {git, makeRepo, removeAll, scratch, writeProgram} from './helpers.mjs';

// What npm answers for a package that published `versions`, the last one tagged `latest`.
const published =
  (...versions) =>
  async () => ({versions, latest: versions.at(-1) ?? null});
const noVersions = published();
const noteOf = snapshot =>
  `---\ntitle: p\n---\n\n## Baseline snapshot\n\n\`\`\`json\n${JSON.stringify(snapshot, null, 2)}\n\`\`\`\n`;

test('a baseline note: its JSON block, or null', t => {
  t.deepEqual(baselineOf(noteOf({a: 1})), {a: 1});
  t.equal(baselineOf('no block'), null);
  t.equal(baselineOf('```json\n{bad\n```\n'), null);
  t.deepEqual(
    baselineOf(noteOf({last_checked: '2026-12-01T00:00:00Z', a: 1})),
    {a: 1, lastChecked: '2026-12-01T00:00:00Z'},
    'a baseline written before the camelCase names reads in the new one'
  );
});

test('a refreshed baseline is the checkout now, in a note its reader parses, with no other section', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'));
    const writes = [];
    const api = async (path, {method, body}) => {
      writes.push({path, method, body});
      return {status: 200, text: '{}'};
    };
    const answer = await refreshBaseline({api, top, project: 'p', versionsOf: noVersions});
    t.equal(answer.status, 200);
    t.equal(writes.length, 1);
    t.match(writes[0], {path: '/notes/projects/p/state.md', method: 'PUT'});
    t.deepEqual(writes[0].body.frontmatter, {
      title: 'p — state snapshot',
      type: 'state',
      tags: ['state', 'snapshot', 'p']
    });
    const {snapshot} = await currentOf({top, project: 'p', versionsOf: noVersions});
    t.deepEqual(baselineOf(writes[0].body.body).repo, snapshot.repo);
    t.deepEqual(writes[0].body.body.match(/^## .*/gm), ['## Baseline snapshot']);
    t.ok(baselineNote('p', {a: 1}).body.includes('```json\n{\n  "a": 1\n}\n```'));
  } finally {
    removeAll(dir);
  }
});

test('the baseline and the report keep no user name or password of the origin', async t => {
  const dir = scratch();
  try {
    const held = 'https://someone:TOKEN@git.example.com/o/r.git';
    const top = makeRepo(join(dir, 'r'), held);
    const writes = [];
    const api = async (_, {body}) => (writes.push(body), {status: 200, text: '{}'});
    await refreshBaseline({api, top, project: 'p', versionsOf: noVersions});
    t.notOk(writes[0].body.includes('TOKEN'));
    const {snapshot} = await currentOf({top, project: 'p', versionsOf: noVersions});
    t.equal(snapshot.repo.remote, 'https://git.example.com/o/r.git');

    // A baseline written with them stays in the note until the next one.
    const baselineText = noteOf({...snapshot, repo: {...snapshot.repo, remote: held}});
    git(top, 'remote', 'set-url', 'origin', 'https://SECRET@git.example.com/new/r.git');
    const {report} = await driftReport({top, project: 'p', baselineText, versionsOf: noVersions});
    t.equal(
      report.split(/\r?\n/)[1],
      '  remote changed https://git.example.com/o/r.git → https://git.example.com/new/r.git'
    );
    t.notOk(/TOKEN|SECRET/.test(report));
  } finally {
    removeAll(dir);
  }
});

test('a checkout that matches its baseline says so; one with no baseline drifts', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'));
    const {snapshot} = await currentOf({top, project: 'p', versionsOf: noVersions});
    const clean = await driftReport({
      top,
      project: 'p',
      baselineText: noteOf(snapshot),
      versionsOf: noVersions
    });
    t.equal(clean.drifted, false);
    t.matchString(clean.report, /^project "p": matches its baseline; tree clean; last checked /);
    const none = await driftReport({top, project: 'p', baselineText: null, versionsOf: noVersions});
    t.equal(none.report, 'DRIFT since last baseline:\n  (no baseline recorded yet)');
  } finally {
    removeAll(dir);
  }
});

test('commits, a tag, a publish, and the working tree since the baseline', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'));
    const {snapshot} = await currentOf({top, project: 'p', versionsOf: noVersions});
    git(top, 'commit', '-q', '--allow-empty', '-m', 'second');
    git(top, 'tag', '1.0.0');
    writeFileSync(join(top, 'new.txt'), 'x');
    writeFileSync(join(top, 'package.json'), '{"name": "zz-pkg"}');
    const {drifted, report} = await driftReport({
      top,
      project: 'p',
      baselineText: noteOf(snapshot),
      versionsOf: published('0.9.0', '1.0.0', '1.1.0')
    });
    t.equal(drifted, true);
    const lines = report.split(/\r?\n/);
    t.equal(lines[0], 'DRIFT since last baseline:');
    t.matchString(lines[1], /^ {2}commit: [0-9a-f]+ second$/);
    t.ok(lines.includes('  tag: +1.0.0'));
    t.ok(lines.includes('  npm: +1.1.0 published'));
    t.ok(lines.includes('WORKING TREE:'));
    t.ok(lines.includes('  untracked (2): new.txt, package.json'));
    t.ok(lines.includes('RECONCILE tags ↔ npm:'));
    t.ok(lines.includes('  npm 1.1.0: no matching git tag'));
  } finally {
    removeAll(dir);
  }
});

test('a conflict, a staged change, and an unstaged one are each listed as what they are', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'));
    const write = (name, text) => writeFileSync(join(top, name), text);
    const commit = (text, message) => {
      write('both.txt', text);
      git(top, 'add', '.');
      git(top, 'commit', '-q', '-m', message);
    };
    for (const name of ['edited', 'staged', 'gone', 'twice', 'kind'])
      write(`${name}.txt`, `${name}\n`);
    commit('base\n', 'base');
    git(top, 'checkout', '-q', '-b', 'side');
    commit('side\n', 'side');
    git(top, 'checkout', '-q', '-');
    commit('main\n', 'main');
    t.throws(() => git(top, 'merge', '-q', 'side'));

    const read = async () => {
      const {snapshot} = await currentOf({top, project: 'p', versionsOf: noVersions});
      const baselineText = noteOf(snapshot);
      return driftReport({top, project: 'p', baselineText, versionsOf: noVersions});
    };
    t.equal(git(top, 'status', '--porcelain'), 'UU both.txt');
    t.match(await read(), {drifted: true, report: 'WORKING TREE:\n  in conflict (1): both.txt'});

    write('edited.txt', 'new\n');
    write('staged.txt', 'new\n');
    write('twice.txt', 'new\n');
    git(top, 'add', 'staged.txt', 'twice.txt');
    write('twice.txt', 'newer\n');
    rmSync(join(top, 'gone.txt'));
    const blob = git(top, 'rev-parse', 'HEAD:kind.txt');
    git(top, 'update-index', '--cacheinfo', `120000,${blob},kind.txt`);
    const {report} = await read();
    const [, ...lines] = report.split(/\r?\n/);
    const listed = Object.fromEntries(
      lines.map(line => /^ {2}(.+) \(\d+\): (.+)$/.exec(line).slice(1)).map(([k, v]) => [k, v])
    );
    t.equal(listed['in conflict'], 'both.txt');
    t.equal(listed.staged, 'kind.txt, staged.txt, twice.txt');
    // Where the file system has symlinks, the file left in place of one is a change of its own.
    t.matchString(listed.modified, /^edited\.txt, gone\.txt, (?:kind\.txt, )?twice\.txt$/);
  } finally {
    removeAll(dir);
  }
});

test('a rewritten history says HEAD moved with no forward history', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'));
    git(top, 'commit', '-q', '--allow-empty', '-m', 'second');
    const {snapshot} = await currentOf({top, project: 'p', versionsOf: noVersions});
    git(top, 'reset', '-q', '--hard', 'HEAD~1');
    const {report} = await driftReport({
      top,
      project: 'p',
      baselineText: noteOf(snapshot),
      versionsOf: noVersions
    });
    t.matchString(
      report,
      /HEAD moved [0-9a-f]{7} → [0-9a-f]{7} \(no forward history; a rebase or a reset\?\)/
    );
  } finally {
    removeAll(dir);
  }
});

test('a changed remote is said first, and a history it does not share is expected', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), 'git@github.com:old/repo.git');
    git(top, 'commit', '-q', '--allow-empty', '-m', 'second');
    const {snapshot} = await currentOf({top, project: 'p', versionsOf: noVersions});
    const report = async () =>
      (
        await driftReport({
          top,
          project: 'p',
          baselineText: noteOf(snapshot),
          versionsOf: noVersions
        })
      ).report;

    git(top, 'remote', 'set-url', 'origin', 'https://github.com/old/repo');
    t.notOk((await report()).includes('remote'), 'another form of the same address is no change');

    git(top, 'remote', 'set-url', 'origin', 'https://github.com/new/repo');
    git(top, 'reset', '-q', '--hard', 'HEAD~1');
    const lines = (await report()).split(/\r?\n/);
    t.deepEqual(lines.slice(0, 2), [
      'DRIFT since last baseline:',
      '  remote changed git@github.com:old/repo.git → https://github.com/new/repo'
    ]);
    t.matchString(
      lines[2],
      /^ {2}HEAD moved [0-9a-f]{7} → [0-9a-f]{7} \(no forward history, as expected with a new remote\)$/
    );
  } finally {
    removeAll(dir);
  }
});

test('tags against npm over one window of the latest releases, capped', t => {
  t.deepEqual(reconcileLines(['1.0.0'], []), [], 'nothing published: nothing to reconcile');
  t.deepEqual(reconcileLines(['1.0.0', '0.9.0', 'v-old'], ['0.9.0', '1.0.0']), []);
  t.deepEqual(reconcileLines(['1.2.0', '1.0.0'], ['1.0.0', '1.1.0', '1.10.0']), [
    'npm 1.10.0: no matching git tag',
    'tag 1.2.0: no matching npm publish',
    'npm 1.1.0: no matching git tag'
  ]);
  const many = Array.from({length: 9}, (_, i) => `2.0.${i}`);
  const lines = reconcileLines([], many);
  t.equal(lines.length, 7);
  t.equal(lines.at(-1), '(+3 more; compare git tag with npm view)');
});

test("a release tagged with a v or the package's own prefix pairs with npm's version", t => {
  t.deepEqual(reconcileLines(['v1.2.3', 'v1.2.2'], ['1.2.2', '1.2.3'], 'pkg'), [], 'v1.2.3');
  t.deepEqual(
    reconcileLines(
      ['pkg-1.2.3', 'pkg@1.2.2', '@scope/pkg@1.2.1'],
      ['1.2.1', '1.2.2', '1.2.3'],
      '@scope/pkg'
    ),
    [],
    "the package's name, with its scope or without, then a dash or an @"
  );
  t.deepEqual(
    reconcileLines(['other-1.2.3'], ['1.2.3'], 'pkg'),
    ['npm 1.2.3: no matching git tag'],
    "another package's tag is not this one's release"
  );
  t.deepEqual(
    reconcileLines(['v1.3.0', 'v1.2.0'], ['1.2.0'], 'pkg'),
    ['tag v1.3.0: no matching npm publish'],
    'a tag is named as it is written'
  );
});

test('a branch ahead of its upstream: the counts, the unpushed commit, and the line', async t => {
  const dir = scratch();
  try {
    const upstream = makeRepo(join(dir, 'up'), null);
    git(dir, 'clone', '-q', upstream, 'work');
    const top = join(dir, 'work');
    git(top, 'commit', '-q', '--allow-empty', '-m', 'ahead');
    const current = await currentOf({top, project: 'p', versionsOf: noVersions});
    t.equal(current.ahead, 1);
    t.equal(current.behind, 0);
    t.equal(current.unpushed.length, 1);
    t.matchString(current.unpushed[0], /^[0-9a-f]+ ahead$/);
    const {report} = await driftReport({
      top,
      project: 'p',
      baselineText: noteOf(current.snapshot),
      versionsOf: noVersions
    });
    t.ok(report.includes(`${current.snapshot.repo.branch}: 1 ahead, 0 behind upstream`));
  } finally {
    removeAll(dir);
  }
});

// A garbled index fails `git status` alone, with exit status 128.
const garble = top => writeFileSync(join(top, '.git', 'index'), 'not an index');

test("git's exit status is its 'none'; from a command that always answers, a failure", async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'), null);
    const run = gitIn(top);
    t.equal(await run(['config', '--get', 'remote.origin.url']), null, 'no remote');
    t.equal(
      await run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
      null,
      'no upstream'
    );
    garble(top);
    await t.rejects(
      run(['status', '--porcelain'], {none: false}),
      /git exited with status 128: git -C .+ status --porcelain/
    );
  } finally {
    removeAll(dir);
  }
});

// git blocks opening a FIFO no one writes to: a stall on demand. Windows has no FIFO.
test(
  'a git that stalls gives no answer, never "none"',
  {skip: process.platform === 'win32'},
  async t => {
    const dir = scratch();
    try {
      const top = makeRepo(join(dir, 'r'));
      const fifo = join(dir, 'fifo');
      execFileSync('mkfifo', [fifo]);
      git(top, 'config', 'include.path', fifo);
      const stalled = await gitIn(
        top,
        300
      )(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).then(
        () => null,
        error => error
      );
      t.matchString(stalled?.message, /^git did not answer: git -C .+ rev-parse /);
      t.equal(stalled?.cause?.signal, 'SIGTERM');
    } finally {
      removeAll(dir);
    }
  }
);

test('a snapshot with a field git failed to give fails whole, and no baseline is written', async t => {
  const dir = scratch();
  try {
    const top = makeRepo(join(dir, 'r'));
    garble(top);
    const failed = /git exited with status 128: git -C .+ status --porcelain/;
    await t.rejects(currentOf({top, project: 'p', versionsOf: noVersions}), failed);
    await t.rejects(
      driftReport({top, project: 'p', baselineText: null, versionsOf: noVersions}),
      failed
    );
    const writes = [];
    const api = async path => {
      writes.push(path);
      return {status: 200, text: '{}'};
    };
    await t.rejects(refreshBaseline({api, top, project: 'p', versionsOf: noVersions}), failed);
    t.deepEqual(writes, [], 'the stored baseline stays');
  } finally {
    removeAll(dir);
  }
});

test("npm's versions, with the one it tags latest; a 404 is none; another answer, or none, is a failure", async t => {
  const answer =
    (status, body = {}) =>
    async () =>
      new Response(JSON.stringify(body), {status});
  // In the order of publishing, so a patch of an old line comes last.
  const body = {'dist-tags': {latest: '2.0.0'}, versions: {'2.0.0': {}, '1.9.5': {}}};
  t.deepEqual(await npmVersions('zz-pkg', answer(200, body)), {
    versions: ['2.0.0', '1.9.5'],
    latest: '2.0.0'
  });
  t.deepEqual(
    await npmVersions('zz-pkg', answer(404)),
    {versions: [], latest: null},
    'never published'
  );
  await t.rejects(npmVersions('zz-pkg', answer(503)), /npm's registry answered 503 for zz-pkg/);
  await t.rejects(
    npmVersions('zz-pkg', async () => {
      throw new TypeError('fetch failed');
    }),
    /npm's registry did not answer for zz-pkg/
  );
});

const registryDown = async name => {
  throw new Error(`npm's registry did not answer for ${name}`);
};

const publicPackage = dir => {
  const top = makeRepo(join(dir, 'r'));
  writeFileSync(join(top, 'package.json'), '{"name": "zz-pkg"}');
  git(top, 'add', 'package.json');
  git(top, 'commit', '-q', '-m', 'package');
  return top;
};

test('the baseline records as latest the version npm tags so', async t => {
  const dir = scratch();
  try {
    const versionsOf = async () => ({versions: ['2.0.0', '1.9.5'], latest: '2.0.0'});
    const {snapshot} = await currentOf({top: publicPackage(dir), project: 'p', versionsOf});
    t.deepEqual(snapshot.publishable.npm, {
      name: 'zz-pkg',
      latest: '2.0.0',
      versions: ['2.0.0', '1.9.5']
    });
  } finally {
    removeAll(dir);
  }
});

test("npm's registry down: the report says so, names what the baseline recorded, and compares no versions", async t => {
  const dir = scratch();
  try {
    const top = publicPackage(dir);
    git(top, 'tag', '1.1.0');
    const recorded = await currentOf({top, project: 'p', versionsOf: published('1.0.0')});
    const {drifted, report, warning} = await driftReport({
      top,
      project: 'p',
      baselineText: noteOf(recorded.snapshot),
      versionsOf: registryDown
    });
    t.equal(drifted, false, 'git shows no difference, and the warning is not one');
    t.matchString(
      report,
      /^project "p": matches its baseline/,
      'no tag reconciled with a stale list'
    );
    t.equal(
      warning,
      `npm: cannot get the latest data (npm's registry did not answer for zz-pkg); the baseline recorded 1.0.0 as the latest, at ${recorded.snapshot.lastChecked}`
    );
    const none = await driftReport({
      top,
      project: 'p',
      baselineText: null,
      versionsOf: registryDown
    });
    t.equal(
      none.warning,
      "npm: cannot get the latest data (npm's registry did not answer for zz-pkg), and the baseline holds no record of it"
    );
    const up = await driftReport({
      top,
      project: 'p',
      baselineText: noteOf(recorded.snapshot),
      versionsOf: published('1.0.0', '1.1.0')
    });
    t.equal(up.warning, null, 'the registry answers: no line');
  } finally {
    removeAll(dir);
  }
});

test("npm's registry down: the baseline keeps what it recorded, and a baseline it cannot read stops the write", async t => {
  const dir = scratch();
  try {
    const top = publicPackage(dir);
    const recorded = (await currentOf({top, project: 'p', versionsOf: published('1.0.0')}))
      .snapshot;
    const apiOf = answer => {
      const gets = [];
      const puts = [];
      const api = async (path, {method = 'GET', body} = {}) => {
        if (method === 'PUT') {
          puts.push(body);
          return {status: 200, text: '{}'};
        }
        gets.push(path);
        return answer;
      };
      return {api, gets, puts};
    };
    let {api, gets, puts} = apiOf({status: 200, text: noteOf(recorded)});
    const kept = await refreshBaseline({api, top, project: 'p', versionsOf: registryDown});
    t.equal(kept.status, 200);
    t.deepEqual(gets, ['/notes/projects/p/state.md']);
    t.deepEqual(baselineOf(puts[0].body).publishable.npm, recorded.publishable.npm, 'carried');
    t.matchString(
      kept.warning,
      /^npm: cannot get the latest data .+ recorded 1\.0\.0 as the latest/
    );
    ({api, puts} = apiOf({status: 404, text: '{}'}));
    const fresh = await refreshBaseline({api, top, project: 'p', versionsOf: registryDown});
    t.deepEqual(
      baselineOf(puts[0].body).publishable.npm,
      {name: 'zz-pkg', latest: null, versions: null},
      'no record: unknown, never none'
    );
    t.matchString(fresh.warning, /holds no record of it$/);
    for (const answer of [{status: 500, text: '{}'}, null]) {
      ({api, puts} = apiOf(answer));
      await t.rejects(
        refreshBaseline({api, top, project: 'p', versionsOf: registryDown}),
        /the baseline could not be read/
      );
      t.deepEqual(puts, [], 'nothing written over a baseline it could not read');
    }
    ({api, gets} = apiOf({status: 200, text: noteOf(recorded)}));
    const up = await refreshBaseline({
      api,
      top,
      project: 'p',
      versionsOf: published('1.0.0', '1.1.0')
    });
    t.equal(up.warning, null);
    t.deepEqual(gets, [], 'the registry answers: the stored baseline is not read');
  } finally {
    removeAll(dir);
  }
});

test('a baseline that recorded no npm versions compares none, and says so', async t => {
  const dir = scratch();
  try {
    const top = publicPackage(dir);
    const {snapshot} = await currentOf({top, project: 'p', versionsOf: registryDown});
    t.equal(snapshot.publishable.npm.versions, null);
    const {report, warning} = await driftReport({
      top,
      project: 'p',
      baselineText: noteOf(snapshot),
      versionsOf: published('1.0.0')
    });
    t.notOk(report.includes('npm: +'), 'no version listed as new');
    t.equal(warning, 'npm: the baseline recorded no versions, so none can be compared');
  } finally {
    removeAll(dir);
  }
});

// A shell script stands in for git, which Windows would not run; what is asked of it is the same.
test(
  'a report asks git for what it shows, in as few runs as that takes',
  {skip: process.platform === 'win32'},
  async t => {
    const dir = scratch();
    const {PATH} = process.env;
    try {
      const top = makeRepo(join(dir, 'r'));
      const origin = makeRepo(join(dir, 'origin'), null);
      const branch = `origin/${git(origin, 'rev-parse', '--abbrev-ref', 'HEAD')}`;
      git(top, 'remote', 'set-url', 'origin', origin);
      git(top, 'fetch', '-q', 'origin');
      git(top, 'reset', '-q', '--hard', branch);
      git(top, 'branch', '-q', '-u', branch);
      git(origin, 'commit', '-q', '--allow-empty', '-m', 'theirs');
      git(top, 'fetch', '-q', 'origin');
      const {snapshot} = await currentOf({top, project: 'p', versionsOf: noVersions});
      for (let i = 0; i < 12; ++i) git(top, 'commit', '-q', '--allow-empty', '-m', `commit ${i}`);
      const bin = join(dir, 'bin');
      const log = join(dir, 'asked');
      const real = execFileSync('sh', ['-c', 'command -v git'], {encoding: 'utf8'}).trim();
      mkdirSync(bin);
      writeProgram(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`);
      process.env.PATH = `${bin}${delimiter}${PATH}`;
      const baselineText = noteOf(snapshot);
      const {report} = await driftReport({top, project: 'p', baselineText, versionsOf: noVersions});
      const asked = readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean);
      const runs = part => asked.filter(line => line.includes(part)).length;
      t.deepEqual([runs('log -1'), runs('rev-parse HEAD'), runs('rev-list')], [1, 0, 1]);
      t.equal(asked.filter(line => line.includes('--oneline') && line.includes('-n 10')).length, 1);
      const lines = report.split(/\r?\n/);
      t.equal(lines.filter(line => line.startsWith('  commit: ')).length, 10);
      t.matchString(lines[1], /^ {2}commit: [0-9a-f]+ commit 11$/);
      t.ok(
        lines.some(line => /: 12 ahead, 1 behind upstream$/.test(line)),
        report
      );
    } finally {
      process.env.PATH = PATH;
      removeAll(dir);
    }
  }
);

// A shell script stands in for git, which Windows would not run; the order of the reads is the same.
test(
  'a failed snapshot ends its other git reads before it throws',
  {skip: process.platform === 'win32'},
  async t => {
    const dir = scratch();
    const {PATH} = process.env;
    try {
      const top = makeRepo(join(dir, 'r'));
      garble(top);
      const bin = join(dir, 'bin');
      const ended = join(dir, 'ended');
      const real = execFileSync('sh', ['-c', 'command -v git'], {encoding: 'utf8'}).trim();
      mkdirSync(bin);
      writeProgram(
        join(bin, 'git'),
        `#!/bin/sh\ncase "$*" in *'log -1'*) sleep 0.3; : > '${ended}' ;; esac\nexec '${real}' "$@"\n`
      );
      process.env.PATH = `${bin}${delimiter}${PATH}`;
      await t.rejects(currentOf({top, project: 'p', versionsOf: noVersions}), /git exited/);
      t.ok(existsSync(ended), 'the slow read had ended');
    } finally {
      process.env.PATH = PATH;
      removeAll(dir);
    }
  }
);

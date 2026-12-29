// What the container stages may spend: each script runs here with a stand-in `docker` and `curl`, which
// keep what they were called with.

import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import {delimiter, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {stopReason} from './containers/skills-run.mjs';
import {makeRepo, removeAll, scratch} from './helpers.mjs';

const FOLDER = fileURLToPath(new URL('containers/', import.meta.url));
// free.sh takes a lock by flock, which macOS lacks.
const LINUX = {skip: process.platform !== 'linux'};
const KEY = 'sk-or-made-up';

const DOCKER = `#!/usr/bin/env bash
printf '%s\\t' "$@" >> "$CALLS/docker"
echo >> "$CALLS/docker"
`;
const CURL = `#!/usr/bin/env bash
printf '%s\\t' "$@" >> "$CALLS/curl"
echo >> "$CALLS/curl"
if [[ $* != *openrouter.ai* ]]; then
  cat "$CALLS/releases.json"
  exit
fi
if [[ $* == *@-* ]]; then cat > "$CALLS/header"; fi
[[ -n $USAGE ]] || exit 22
echo "{\\"data\\": {\\"usage\\": $USAGE}}"
`;
const executable = (file, text) => {
  writeFileSync(file, text);
  chmodSync(file, 0o755);
};

/** The scripts in a repository of their own, and `run`, which answers what one did. */
const stages = () => {
  const home = scratch();
  const folder = join(makeRepo(join(home, 'repo')), 'tests', 'containers');
  const [bin, calls] = [join(home, 'bin'), join(home, 'calls')];
  for (const dir of [folder, bin, calls]) mkdirSync(dir, {recursive: true});
  for (const name of readdirSync(FOLDER).filter(name => name.endsWith('.sh')))
    executable(join(folder, name), readFileSync(join(FOLDER, name), 'utf8').replace(/\r\n/g, '\n'));
  executable(join(bin, 'docker'), DOCKER);
  executable(join(bin, 'curl'), CURL);
  writeFileSync(join(home, '.env'), `OPENROUTER_API_KEY=${KEY}\n`);
  // Each agent's release is in the cache already.
  const goose = ['aarch64', 'x86_64'].map(arch => ({
    name: `goose-${arch}-unknown-linux-gnu.tar.gz`
  }));
  const releases = ['v1.0.0', 'v2.0.0'].map(tag => ({tag_name: tag, assets: goose}));
  writeFileSync(join(calls, 'releases.json'), JSON.stringify(releases));
  for (const [agent, tag] of [
    ['goose', 'v1.0.0'],
    ...releases.map(r => ['opencode', r.tag_name])
  ]) {
    const dir = join(home, '.cache', 'program-clerk', agent, tag);
    mkdirSync(dir, {recursive: true});
    executable(join(dir, agent), '');
  }
  const linesOf = name => {
    const file = join(calls, name);
    return existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean) : [];
  };
  return {
    home,
    folder,
    run: (script, env = {}) => {
      for (const name of ['docker', 'curl', 'header']) rmSync(join(calls, name), {force: true});
      const {status, stdout, stderr} = spawnSync(join(folder, script), [], {
        encoding: 'utf8',
        env: {
          PATH: bin + delimiter + process.env.PATH,
          HOME: home,
          TMPDIR: home,
          GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
          CALLS: calls,
          USAGE: '0.25',
          ...env
        }
      });
      const docker = linesOf('docker').map(line => line.split('\t'));
      return {
        ...{status, stdout, stderr, docker},
        ...{curl: linesOf('curl').join('\n'), header: linesOf('header').join('\n')},
        started: docker.filter(args => args.some(arg => arg.startsWith('/src/tests/containers/')))
      };
    },
    done: () => removeAll(home)
  };
};

test('a stage that a script does not have starts nothing', LINUX, t => {
  const {run, done} = stages();
  try {
    const wrong = [
      ...[
        'agy',
        'codex',
        'copilot',
        'copilot-app',
        'devin',
        'goose',
        'grok',
        'kiro',
        'opencode'
      ].map(name => [name, {STAGE: 'nonesuch'}]),
      ['codex', {STAGE: 'session'}],
      ...['goose', 'opencode'].map(name => [name, {STAGE: 'skills'}]),
      // On a real model alone.
      ...['agy', 'goose', 'opencode'].map(name => [name, {STAGE: 'wrap'}]),
      // With no real model.
      ...['agy', 'goose', 'opencode'].map(name => [name, {SIGNED: '1', STAGE: 'sessions'}]),
      ...['agy', 'goose', 'opencode'].map(name => [name, {SIGNED: '1'}])
    ];
    for (const [name, env] of wrong) {
      const {status, stderr, docker} = run(`${name}.sh`, env);
      const label = `${name}.sh, ${JSON.stringify(env)}`;
      t.equal(status, 2, label);
      t.matchString(stderr, /STAGE is one of/, label);
      t.deepEqual(docker, [], label);
    }
  } finally {
    done();
  }
});

test('the stages that cost nothing get no sign-in and no key', LINUX, t => {
  const {run, home, folder, done} = stages();
  try {
    rmSync(join(home, '.env'));
    const list = /^stages=\(\n([\s\S]*?)^\)/m.exec(
      readFileSync(join(folder, 'free.sh'), 'utf8')
    )[1];
    const free = [...list.matchAll(/'(\S+?)(?: (\S+))?(?: (\S+))?'/g)];
    t.ok(free.length > 20, `${free.length} stages read`);
    for (const [label, script, STAGE = '', VERSIONS = ''] of free) {
      const {docker, stderr} = run(script, {STAGE, VERSIONS});
      t.ok(
        docker.some(([command]) => command === 'run'),
        `${label}: ${stderr}`
      );
      const given = docker.flat().filter(arg => /pc-test-[\w-]+-home:|OPENROUTER|TOKEN/.test(arg));
      t.deepEqual(given, [], label);
    }
  } finally {
    done();
  }
});

test("free.sh gives no stage what the caller's terminal exports", LINUX, t => {
  const {run, home, folder, done} = stages();
  try {
    const seen = join(home, 'seen');
    for (const name of readdirSync(folder).filter(name => name !== 'free.sh'))
      executable(join(folder, name), `#!/usr/bin/env bash\nenv >> "${seen}"\n`);
    const given = {SIGNED: '1', MODEL: 'm', PROMPT: 'p', NOTES: '9', LONG: '9', REJECTED: 'r'};
    const {status, stdout} = run('free.sh', given);
    t.equal(status, 0, stdout);
    const names = readFileSync(seen, 'utf8')
      .split(/\r?\n/)
      .map(line => line.split('=')[0]);
    t.ok(names.includes('STAGE'));
    for (const name of Object.keys(given)) t.notOk(names.includes(name), name);
  } finally {
    done();
  }
});

test('a run on a real model starts under a ceiling', LINUX, t => {
  const {run, done} = stages();
  try {
    for (const script of ['goose.sh', 'opencode.sh'])
      for (const paid of [{}, {SIGNED: '1', STAGE: 'sweep'}]) {
        const ceilingWith = env => {
          const {status, stderr, docker, started} = run(script, {VERSIONS: '1', ...paid, ...env});
          const given = started.flat().filter(arg => arg.startsWith('SPEND_UNTIL='));
          return {status, stderr, docker, given};
        };
        const label = `${script}, ${JSON.stringify(paid)}`;
        const {status, stderr, given} = ceilingWith({});
        t.equal(status, 0, `${label}: ${stderr}`);
        t.deepEqual(given, ['SPEND_UNTIL=1.2500'], label);
        t.deepEqual(ceilingWith({SPEND_MAX: '3'}).given, ['SPEND_UNTIL=3.2500'], label);
        const own = ceilingWith({SPEND_UNTIL: '7', USAGE: ''});
        t.deepEqual(own.given, ['SPEND_UNTIL=7'], `${label}: the caller's own`);

        for (const env of [
          {USAGE: ''},
          {USAGE: 'null'},
          {SPEND_MAX: 'one'},
          {SPEND_UNTIL: 'one'}
        ]) {
          const refused = ceilingWith(env);
          const why = `${label}, ${JSON.stringify(env)}`;
          t.equal(refused.status, 1, why);
          t.matchString(refused.stderr, /no ceiling/, why);
          t.deepEqual(refused.docker, [], why);
        }
      }
  } finally {
    done();
  }
});

test("the model's key is on no command line", LINUX, t => {
  const {run, done} = stages();
  try {
    for (const script of ['goose.sh', 'opencode.sh'])
      for (const env of [{}, {SIGNED: '1', STAGE: 'sweep'}]) {
        const {curl, docker, header, started} = run(script, env);
        const label = `${script}, ${JSON.stringify(env)}`;
        t.ok(started.length > 0, label);
        t.notOk(`${curl}${docker.flat().join(' ')}`.includes(KEY), label);
        t.equal(header, `authorization: Bearer ${KEY}`, label);
      }
  } finally {
    done();
  }
});

test('a signed sweep summarizes three notes, or as many as the caller says', LINUX, t => {
  const {run, done} = stages();
  try {
    for (const name of ['agy', 'copilot', 'devin', 'goose', 'kiro', 'opencode']) {
      const signed = {SIGNED: '1', STAGE: 'sweep', VERSIONS: '2'};
      t.ok(run(`${name}.sh`, signed).started[0].includes('NOTES=3'), name);
      t.ok(run(`${name}.sh`, {...signed, NOTES: '14'}).started[0].includes('NOTES=14'), name);
    }
  } finally {
    done();
  }
});

/** What `stopReason` answers at each of `usages`, ten seconds apart; a null is a read with no answer. */
const reasonsOver = async (usages, until) => {
  const own = {fetch: globalThis.fetch, now: Date.now};
  let now = own.now();
  let at = 0;
  Date.now = () => now;
  globalThis.fetch = async () => {
    const usage = usages[at++];
    if (usage === null) throw new TypeError('fetch failed');
    return Response.json({data: {usage}});
  };
  try {
    const reason = stopReason(KEY, until);
    const reasons = [];
    while (at < usages.length) {
      now += 10_000;
      reasons.push(await reason());
    }
    return reasons;
  } finally {
    globalThis.fetch = own.fetch;
    Date.now = own.now;
  }
};

test('a run stops at its ceiling, and when the usage cannot be read', async t => {
  t.deepEqual(await reasonsOver([0.5, 1.25], '1.2500'), [
    null,
    "the key's usage is $1.2500, past the ceiling of $1.2500"
  ]);
  const unread = await reasonsOver([null, null, 0.5, null, null, null], '1');
  t.deepEqual(unread.slice(0, 5), [null, null, null, null, null], 'two in a row stop nothing');
  t.matchString(unread[5], /could not be read/);
  t.matchString((await reasonsOver(['0.5', undefined, {}], '1'))[2], /could not be read/);
});

/** Runs `stage` as a program of its own, with `args`, one of the containers' modules before them. */
const program = (stage, module, args, env = process.env) =>
  spawnSync(
    process.execPath,
    [
      '-e',
      `(${stage})(...${JSON.stringify([new URL(`containers/${module}`, import.meta.url).href, ...args])})`
    ],
    {encoding: 'utf8', env, timeout: 9_000}
  );

test('a stage ends as its run must stop, and by itself before that', t => {
  const stage = async (skillsRun, usage) => {
    globalThis.fetch = async () => Response.json({data: {usage}});
    const {holdCeiling} = await import(skillsRun);
    holdCeiling('made-up', '1');
    setTimeout(() => console.log('its own end'), 500);
  };
  const past = program(stage, 'skills-run.mjs', [1.5]);
  t.equal(past.status, 3, past.stderr);
  t.equal(past.stdout.trim(), "== stopped: the key's usage is $1.5000, past the ceiling of $1");
  const under = program(stage, 'skills-run.mjs', [0.5]);
  t.equal(under.status, 0, under.stderr);
  t.equal(under.stdout.trim(), 'its own end');
});

test("Codex's refreshed sign-in goes back to the volume, however the run ends", LINUX, t => {
  const stage = async (codexHome, end) => {
    const {readFileSync, writeFileSync} = process.getBuiltinModule('node:fs');
    const {signedHome} = await import(codexHome);
    writeFileSync(`${signedHome('one')}/auth.json`, 'after');
    if (end === 'a second home')
      console.log('second:', readFileSync(`${signedHome('two')}/auth.json`, 'utf8'));
    if (end === 'a throw') throw new Error('a half-written line');
    if (end === 'a stop') {
      process.kill(process.pid, 'SIGTERM');
      await new Promise(resolve => setTimeout(resolve, 5_000));
    }
  };
  const home = scratch();
  try {
    const kept = join(home, 'codex-signin', 'auth.json');
    mkdirSync(join(home, 'codex-signin'));
    for (const end of ['nothing more', 'a throw', 'a stop', 'a second home']) {
      writeFileSync(kept, 'before');
      const {stdout, stderr} = program(stage, 'codex-home.mjs', [end], {
        ...process.env,
        HOME: home
      });
      t.equal(readFileSync(kept, 'utf8'), 'after', `${end}: ${stdout}${stderr}`);
      if (end === 'a second home')
        t.matchString(stdout, /^second: after$/m, 'which starts from it');
    }
  } finally {
    removeAll(home);
  }
});

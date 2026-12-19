// The rules of a start that gets no answer: the last ones this machine got here, with a line that says from
// when, in each agent whose model reads a start's lines.

import {existsSync, readFileSync, readdirSync, utimesSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {KEPT_RULES_MS, keptRulesDir} from '../plugins/program-clerk/scripts/lib/kept-rules.mjs';
import {rulesGiven} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {
  contextOf,
  fakeServer,
  hookEnv,
  makeRepo,
  removeAll,
  runHook,
  runScript,
  scratch
} from './helpers.mjs';

const S1 = 'aaaa1111-0000-4000-8000-000000000000';
const S2 = 'bbbb2222-0000-4000-8000-000000000000';
const MINE = '_rules/people/p1.md';
const TEAM = '_rules/team.md';
const LATE =
  /^\[pc\] Program Clerk's server did not answer as this session started, so these are (.+) as of \d{4}-\d\d-\d\d \d\d:\d\d UTC\. .*\n/;
const OUT = {status: 500, body: {}};

const routes = () => ({
  'GET /rules/me': {body: {path: MINE, text: '[pc] mine, short'}},
  [`GET /notes/${MINE}`]: {body: '---\ntitle: x\n---\n## Lint\n\nLint it.\n\n**Why:** whole.\n'},
  'GET /rules/team': {body: {path: TEAM, text: '[pc] the team, short'}},
  [`GET /notes/${TEAM}`]: {
    body: '---\ntitle: x\n---\n## Be kind\n\nBe kind.\n\n**Why:** it lasts.\n'
  },
  'POST /notes/query': {
    body: {
      items: [
        {path: '_admin/settings.md', frontmatter: {team_repositories: ['github.com/example']}}
      ]
    }
  },
  'GET /projects/shop/rules': {body: {text: '[pc] the shop rules\n- one\n'}}
});

const world = async () => {
  const home = scratch();
  const cwd = makeRepo(join(home, 'shop'));
  const server = await fakeServer(routes());
  const env = hookEnv(home, server.base);
  const goDown = (answer = OUT) => {
    for (const key of Object.keys(server.routes)) server.routes[key] = answer;
  };
  const start = async (hook, harness, {session = S1, at = env} = {}) => {
    const [name, whose] = hook.split(' ');
    const args = [...(whose ? [`--whose=${whose}`] : []), `--harness=${harness}`];
    return (await runHook(`${name}.mjs`, {session_id: session, cwd, working_dir: cwd}, at, args))
      .stdout;
  };
  return {
    ...{home, env, server, goDown, start},
    kept: () => (existsSync(keptRulesDir(env)) ? readdirSync(keptRulesDir(env)) : []),
    done: async () => {
      await server.close();
      removeAll(home);
    }
  };
};

// Claude Code and OpenCode take a start's lines as they are, the others in an answer.
const linesIn = out => (out.startsWith('{') ? contextOf(out) : out);

const HOOKS = {
  'account-rules me': "the person's rules",
  'account-rules team': "the team's rules",
  rules: "the project's rules"
};

test('a start in an outage gives what the last one got, and says from when', async t => {
  for (const harness of ['codex', 'devin', 'opencode', 'claude-code']) {
    const w = await world();
    try {
      for (const [hook, label] of Object.entries(HOOKS)) {
        const before = linesIn(await w.start(hook, harness));
        t.ok(before, `${harness}, ${hook}: the start gives them`);
        const routes = {...w.server.routes};
        w.goDown();
        const after = linesIn(await w.start(hook, harness, {session: S2}));
        if (harness === 'claude-code' && hook === 'account-rules me')
          t.equal(after, '', 'which it has in a file of its own');
        else {
          t.equal(LATE.exec(after)?.[1], label, after);
          t.equal(after.replace(LATE, '').trimEnd(), before.trimEnd(), 'the same text');
        }
        const whose = hook.split(' ')[1];
        t.notOk(rulesGiven(S2, w.env, whose), 'not as given, so /pickup gives the current ones');
        Object.assign(w.server.routes, routes);
      }
    } finally {
      await w.done();
    }
  }
});

test('an outage with nothing kept, a refused key, and another key say nothing', async t => {
  const w = await world();
  try {
    const good = {...w.server.routes};
    w.goDown();
    for (const hook of Object.keys(HOOKS)) t.equal(await w.start(hook, 'codex'), '', hook);
    Object.assign(w.server.routes, good);
    for (const hook of Object.keys(HOOKS)) await w.start(hook, 'codex');
    const kept = w.kept();
    t.equal(kept.length, 3);
    const other = {...w.env, PROGRAM_CLERK_KEY: 'another-key'};
    w.goDown();
    for (const hook of Object.keys(HOOKS))
      t.equal(await w.start(hook, 'codex', {at: other}), '', "never another account's");
    for (const answer of [
      {status: 401, body: {code: 'unauthorized'}},
      {status: 503, body: {code: 'tenantSuspended', error: 'suspended'}}
    ]) {
      w.goDown(answer);
      for (const hook of Object.keys(HOOKS))
        t.equal(await w.start(hook, 'codex'), '', `${answer.status}: ${hook}`);
    }
    t.deepEqual(w.kept(), kept, 'and none is forgotten by it');
  } finally {
    await w.done();
  }
});

test('rules that are gone are forgotten, and so are old ones, and all with the key', async t => {
  const w = await world();
  try {
    const good = {...w.server.routes};
    for (const hook of Object.keys(HOOKS)) await w.start(hook, 'codex');
    w.goDown({status: 404, body: {code: 'notFound', details: {}}});
    for (const hook of Object.keys(HOOKS)) await w.start(hook, 'codex');
    t.deepEqual(w.kept(), [], 'none that the account no longer has');

    Object.assign(w.server.routes, good);
    await w.start('rules', 'codex');
    const [name] = w.kept();
    const file = join(keptRulesDir(w.env), name);
    const old = new Date(Date.now() - KEPT_RULES_MS - 1000);
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, JSON.stringify({...JSON.parse(text), at: old.toISOString()}));
    w.goDown();
    t.equal(await w.start('rules', 'codex'), '', 'one past the bound is not given');
    utimesSync(file, old, old);
    Object.assign(w.server.routes, good);
    await w.start('account-rules me', 'codex');
    t.notOk(w.kept().includes(name), 'and goes at the next start that keeps any');

    writeFileSync(join(w.env.XDG_STATE_HOME, 'program-clerk', 'key'), 'fake\n');
    await runScript('key.mjs', ['remove'], {cwd: w.home, env: w.env});
    t.notOk(existsSync(keptRulesDir(w.env)));
  } finally {
    await w.done();
  }
});

test('an agent whose start reaches no model keeps none, since /pickup gives its rules', async t => {
  const w = await world();
  try {
    await w.start('rules', 'goose');
    t.ok(
      w.server.requests.some(({path}) => path === '/projects/shop/rules'),
      'its hook reads them'
    );
    t.deepEqual(w.kept(), []);
  } finally {
    await w.done();
  }
});

import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {
  FULL_RULES_MAX,
  addressesAt,
  rulesFileOf
} from '../plugins/program-clerk/scripts/lib/account-rules.mjs';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {rulesGiven} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {digestRun} from '../plugins/program-clerk/scripts/lib/digest-run.mjs';
import {projectState} from './containers/stand-in.mjs';
import {
  DEAD,
  fakeServer,
  git,
  hookEnv,
  makeRepo,
  removeAll,
  runHook,
  runScript,
  scratch
} from './helpers.mjs';

const SESSION = 'aaaa1111-0000-4000-8000-000000000000';
const MINE = '_rules/people/p1.md';
const SHORT = "[pc] Ann's rules, 1: each a heading and its first paragraph:\n- Run lint: Run it.";
const RULE = '## Run lint\n\nRun it before you stop.\n\n**Why:** it is cheap.';
const noteOf = body => `---\ntitle: Ann\nstatus: active\n---\n${body}\n`;

const routesOf = (body = RULE) => ({
  'GET /rules/me': {body: {path: MINE, rules: 1, shortened: 1, omitted: 0, text: SHORT}},
  [`GET /notes/${MINE}`]: {body: noteOf(body)},
  'GET /rules/team': {status: 404, body: {code: 'notFound', details: {path: '_rules/team.md'}}}
});

const TEAM = '_rules/team.md';
const TEAM_SHORT =
  "[pc] the team's rules, 1: each a heading and its first paragraph:\n- Be kind: Be.";
const TEAM_RULE = '## Be kind\n\nBe kind in a review.\n\n**Why:** it lasts.';

// The team's note, and the account's settings naming the repositories it is for.
const teamRoutes = (repositories, body = TEAM_RULE) => ({
  'GET /rules/team': {body: {path: TEAM, rules: 1, shortened: 1, omitted: 0, text: TEAM_SHORT}},
  [`GET /notes/${TEAM}`]: {body: noteOf(body)},
  'POST /notes/query': ({json}) => ({
    body: {
      items:
        json?.folder === '_admin' && repositories !== undefined
          ? [{path: '_admin/settings.md', frontmatter: {team_repositories: repositories}}]
          : []
    }
  })
});

const start = (env, whose, harness, cwd = '') =>
  runHook('account-rules.mjs', {session_id: SESSION, cwd}, env, [
    `--whose=${whose}`,
    `--harness=${harness}`
  ]);

test("Claude Code gets the rules in full, as a file of the plugin's own in its rules folder", async t => {
  const home = scratch();
  const server = await fakeServer(routesOf());
  try {
    const env = hookEnv(home, server.base);
    const file = rulesFileOf(env);
    t.equal(file, join(home, 'claude', 'rules', 'program-clerk', 'me.md'));

    let r = await start(env, 'me', 'claude-code');
    t.equal(r.code, 0);
    const text = readFileSync(file, 'utf8');
    t.ok(text.includes(RULE), 'the whole rule, its why too');
    t.notOk(text.includes('status: active'), "and none of the note's frontmatter");
    t.ok(text.includes(MINE), 'and the note a change goes to');
    t.equal(r.stdout, `${SHORT}\n`, 'a file just written: short too, for a version that read none');
    t.ok(rulesGiven(SESSION, env, 'me'), 'the session has them');
    t.notOk(rulesGiven(SESSION, env), "which says nothing of the project's");

    r = await start(env, 'me', 'claude-code');
    t.equal(r.stdout, '', 'a file already there is loaded, so nothing is paid twice');
    t.equal(readFileSync(file, 'utf8'), text);

    r = await start(env, 'team', 'claude-code', makeRepo(join(home, 'shop')));
    t.equal(r.stdout, '', 'a team with no rules');
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('the file follows its note: changed, gone, or out of reach', async t => {
  const home = scratch();
  const env = hookEnv(home, null);
  const file = rulesFileOf(env);
  const on = async (routes, extra = {}) => {
    const server = await fakeServer(routes);
    try {
      return await start({...hookEnv(home, server.base), ...extra}, 'me', 'claude-code');
    } finally {
      await server.close();
    }
  };
  try {
    await on(routesOf());
    const changed = await on(routesOf('## Run lint\n\nRun it twice.'));
    t.ok(readFileSync(file, 'utf8').includes('Run it twice.'));
    t.equal(changed.stdout, `${SHORT}\n`);

    const kept = readFileSync(file, 'utf8');
    const down = await start(hookEnv(home, DEAD), 'me', 'claude-code');
    t.equal(down.stdout, '', 'an unreachable server says nothing');
    t.equal(readFileSync(file, 'utf8'), kept, 'and the last record stays');

    const unread = await on({...routesOf(), [`GET /notes/${MINE}`]: {status: 500, body: {}}});
    t.equal(unread.stdout, `${SHORT}\n`, 'a note that could not be read: the short form');
    t.equal(readFileSync(file, 'utf8'), kept);

    await on({'GET /rules/me': {status: 404, body: {code: 'notFound'}}});
    t.notOk(existsSync(file), 'no note, no file');

    const long = await on(routesOf(`## Long\n\n${'word '.repeat(FULL_RULES_MAX / 5)}`));
    t.equal(long.stdout, `${SHORT}\n`);
    t.ok(
      readFileSync(file, 'utf8').includes(SHORT),
      'past the bound, the file holds the short form'
    );
    t.ok(readFileSync(file, 'utf8').length < 2000);

    rmSync(join(home, 'claude'), {recursive: true});
    writeFileSync(join(home, 'claude'), 'not a folder');
    const unwritable = await on(routesOf());
    t.equal(unwritable.stdout, `${SHORT}\n`, 'a folder that takes no file: the short form');
  } finally {
    removeAll(home);
  }
});

test('Codex gets the rules in full in its start context, and every other harness short', async t => {
  const home = scratch();
  const server = await fakeServer(routesOf());
  try {
    const env = hookEnv(home, server.base);
    let r = await start(env, 'me', 'codex');
    const given = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
    t.ok(given.startsWith('[pc] '), 'a line a session reads starts with [pc]');
    t.ok(given.includes(RULE));
    for (const [harness, textOf] of [
      ['opencode', out => out],
      ['devin', out => JSON.parse(out).hookSpecificOutput.additionalContext],
      ['copilot', out => JSON.parse(out).additionalContext],
      ['agent-plugins', out => JSON.parse(out).additional_context]
    ]) {
      r = await start(env, 'me', harness);
      t.equal(textOf(r.stdout).trimEnd(), SHORT, harness);
    }
    t.notOk(existsSync(rulesFileOf(env)), "only Claude Code's session writes the file");
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('a checkout goes by its origin, and by its naming file beside it', t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'repo'));
  t.deepEqual(addressesAt(repo), ['github.com/example/repo']);
  mkdirSync(join(repo, '.program-clerk'));
  writeFileSync(join(repo, '.program-clerk', 'project'), 'named\n');
  t.deepEqual(addressesAt(repo), ['named', 'github.com/example/repo']);
  const local = makeRepo(join(home, 'local'), null);
  t.deepEqual(addressesAt(local), ['local', ''], 'with no origin, by its folder');
  removeAll(home);
});

test("the team's rules reach a listed repository alone, in full where the hook's context takes them", async t => {
  const home = scratch();
  const shop = makeRepo(join(home, 'shop'), 'git@github.com:acme/shop.git');
  const oss = makeRepo(join(home, 'oss'), 'https://github.com/koajs/compress.git');
  const near = makeRepo(join(home, 'near'), 'https://github.com/acme-labs/shop.git');
  const local = makeRepo(join(home, 'local'));
  git(local, 'remote', 'remove', 'origin');
  const plain = join(home, 'plain');
  mkdirSync(plain);
  const on = async (routes, cwd, harness = 'claude-code') => {
    const server = await fakeServer({...routesOf(), ...routes});
    try {
      const env = hookEnv(home, server.base);
      rmSync(env.XDG_CACHE_HOME, {recursive: true, force: true});
      const r = await start(env, 'team', harness, cwd);
      return {out: r.stdout, given: rulesGiven(SESSION, env, 'team')};
    } finally {
      await server.close();
    }
  };
  try {
    for (const list of [
      ['github.com/acme/'],
      ['https://github.com/acme/shop.git'],
      ['x/y', 'GitHub.com/Acme']
    ]) {
      const r = await on(teamRoutes(list), shop);
      t.ok(r.out.startsWith('[pc] ') && r.out.includes(TEAM_RULE), `in full: ${list.join(', ')}`);
      t.ok(r.given, 'and marked given');
    }
    for (const [name, cwd] of Object.entries({
      'an open-source clone': oss,
      'an owner whose name only starts alike': near,
      'a repository with no remote': local,
      'a folder with no git': plain
    })) {
      const r = await on(teamRoutes(['github.com/acme']), cwd);
      t.deepEqual(r, {out: '', given: false}, name);
    }

    const long = `## Long\n\n${'word '.repeat(2100)}`;
    let r = await on(teamRoutes(['github.com/acme'], long), shop);
    t.equal(r.out, `${TEAM_SHORT}\n`, "past Claude Code's cap on a hook's output: the short form");
    r = await on(teamRoutes(['github.com/acme'], long), shop, 'codex');
    t.ok(
      JSON.parse(r.out).hookSpecificOutput.additionalContext.includes('word word'),
      'Codex: whole'
    );
    r = await on(teamRoutes(['github.com/acme']), shop, 'opencode');
    t.equal(r.out, `${TEAM_SHORT}\n`, 'elsewhere short');
    t.notOk(
      existsSync(join(home, 'claude', 'rules')),
      'never a file, which every project would load'
    );

    for (const list of [undefined, [], 'github.com/acme', ['github.com', 7]]) {
      r = await on(teamRoutes(list), oss);
      t.matchString(
        r.out,
        /^\[pc\] The team's rules reach no session: .*`team_repositories` in _admin\/settings\.md/,
        `no repository listed: ${JSON.stringify(list)}`
      );
    }
    r = await on(
      {...teamRoutes(['github.com/acme']), 'POST /notes/query': {status: 500, body: {}}},
      shop
    );
    t.deepEqual(r, {out: '', given: false}, 'settings that could not be read give no rules');
  } finally {
    removeAll(home);
  }
});

test("/pickup gives the rules above the project where the session's start gave its model none", async t => {
  const home = scratch();
  const shop = makeRepo(join(home, 'shop'), 'git@github.com:acme/shop.git');
  const oss = makeRepo(join(home, 'oss'), 'https://github.com/koajs/compress.git');
  const plain = join(home, 'plain');
  mkdirSync(plain);
  const server = await fakeServer({
    ...routesOf(),
    ...teamRoutes(['github.com/acme']),
    'GET /projects/find': ({url}) => {
      const identity = url.searchParams.get('identity');
      return {body: {found: true, known: true, name: identity.split('/').at(-1), identity}};
    },
    'GET /projects/addresses': {
      body: {
        items: [
          {name: 'shop', identity: 'github.com/acme/shop'},
          {name: 'compress', identity: 'github.com/koajs/compress'}
        ]
      }
    },
    'POST /system/resume-project': ({url}) => ({
      body: projectState(url.searchParams.get('project'))
    })
  });
  const team = `## The team's rules\n${TEAM_SHORT}`;
  const mine = `## The person's rules\n${SHORT}`;
  try {
    const env = hookEnv(home, server.base, {AGENT_SESSION_ID: SESSION});
    for (const name of [
      'CLAUDE_CODE_SESSION_ID',
      'ANTIGRAVITY_ROOT_CONVERSATION_ID',
      'ANTIGRAVITY_CONVERSATION_ID',
      'OPENCODE_SESSION_ID'
    ])
      delete env[name];
    // The forge is not this test's, and a test reaches no network.
    const gh = async () => {
      throw Object.assign(new Error('spawn gh ENOENT'), {code: 'ENOENT'});
    };
    const pickup = async (cwd, project) =>
      (await digestRun({cwd, project, env, outageMs: 0, gh})).digest;
    let digest = await pickup(shop);
    t.ok(digest.includes(team) && digest.includes(mine), 'in the team repository, both');
    digest = await pickup(oss);
    t.ok(digest.includes(mine), "in another, the person's");
    t.notOk(digest.includes("The team's rules"), "and not the team's");
    t.ok((await pickup(plain, 'shop')).includes(team), 'the team project by its name, with no git');
    t.notOk((await pickup(plain, 'compress')).includes("The team's rules"), 'another by its name');

    await start(env, 'me', 'opencode', shop);
    await start(env, 'team', 'opencode', shop);
    digest = await pickup(shop);
    t.notOk(digest.includes("## The team's rules"), 'given at the start');
    t.notOk(digest.includes("## The person's rules"));
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("every harness whose start reaches its model runs both hooks, before the project's rules", t => {
  const root = new URL('../', import.meta.url);
  const files = [
    'plugins/program-clerk/hooks/claude.json',
    'plugins/program-clerk/hooks/codex.json',
    'plugins/program-clerk/hooks/grok.json',
    'plugins/program-clerk/hooks.json',
    'devin/program-clerk/hooks.json',
    'agent-plugins/program-clerk/hooks.json',
    'copilot/program-clerk/com.github.copilot/hooks/hooks.json'
  ];
  const runs = file =>
    [
      ...readFileSync(new URL(file, root), 'utf8').matchAll(
        /\/((?:account-)?rules)\.mjs(?:\\"|")?,?\s*"?(?:--whose=(team|me))?/g
      )
    ].map(([, name, whose]) => [name, whose].filter(Boolean).join(' '));
  for (const file of files)
    t.deepEqual(runs(file), ['account-rules team', 'account-rules me', 'rules'], file);
  t.deepEqual(runs('hooks/hooks.json'), ['rules'], "Goose's person has `/pickup` give them");
});

test('removing the key removes the rules its sessions read', async t => {
  const home = scratch();
  try {
    const env = hookEnv(home, null);
    mkdirSync(join(home, 'state', 'program-clerk'), {recursive: true});
    writeFileSync(join(home, 'state', 'program-clerk', 'key'), 'fake\n');
    mkdirSync(join(home, 'claude', 'rules', 'program-clerk'), {recursive: true});
    writeFileSync(rulesFileOf(env), 'rules');
    writeFileSync(join(home, 'claude', 'rules', 'mine.md'), "the person's own file");
    const r = await runScript('key.mjs', ['remove'], {cwd: home, env});
    t.equal(r.code, 0);
    t.notOk(existsSync(join(home, 'claude', 'rules', 'program-clerk')));
    t.ok(existsSync(join(home, 'claude', 'rules', 'mine.md')), "never a file of the person's");
  } finally {
    removeAll(home);
  }
});

test('the README gives the bounds the hooks hold a note to', t => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const numberIn = form => Number(form.exec(readme)?.[1].replaceAll(',', ''));
  t.equal(numberIn(/The limit is ([\d,]+) characters/), FULL_RULES_MAX);
  t.equal(harnessOf(['--harness=codex']).contextMax, FULL_RULES_MAX);
  t.equal(numberIn(/In full up to ([\d,]+) characters/), harnessOf([], {}).contextMax);
});

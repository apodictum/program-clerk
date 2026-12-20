import {mkdirSync, utimesSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {run} from '../plugins/program-clerk/scripts/lib/rules-cli.mjs';
import {fakeServer, hookEnv, makeRepo, removeAll, scratch} from './helpers.mjs';

const SHOP = 'github.com/example/shop';
const noteText = ({name, description, type, modified, body}) =>
  [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    'metadata:',
    `  type: ${type}`,
    ...(modified ? [`modified: ${modified}`] : []),
    '---',
    '',
    body,
    ''
  ].join('\n');

const world = async (routes = {}) => {
  const home = scratch();
  const shop = makeRepo(join(home, 'shop'), 'git@github.com:example/shop.git');
  mkdirSync(join(shop, 'src'));
  const server = await fakeServer({
    'GET /projects/find': ({url}) => ({
      body:
        url.searchParams.get('identity') === SHOP
          ? {found: true, name: 'shop', identity: SHOP, known: true}
          : {found: false}
    }),
    ...routes
  });
  const env = hookEnv(home, server.base);
  const projects = join(env.CLAUDE_CONFIG_DIR, 'projects');
  const folder = (name, cwd, notes) => {
    const dir = join(projects, name);
    mkdirSync(join(dir, 'memory'), {recursive: true});
    if (cwd) {
      const row = {type: 'user', cwd, timestamp: '2026-12-01T00:00:00Z'};
      writeFileSync(join(dir, 's1.jsonl'), `${JSON.stringify(row)}\n`);
    }
    writeFileSync(join(dir, 'memory', 'MEMORY.md'), '- an index line\n');
    for (const [file, text] of Object.entries(notes)) {
      writeFileSync(join(dir, 'memory', file), text);
      utimesSync(
        join(dir, 'memory', file),
        new Date('2026-12-05T12:00:00Z'),
        new Date('2026-12-05T12:00:00Z')
      );
    }
    return join(dir, 'memory');
  };
  const lines = [];
  return {
    env,
    folder,
    shop,
    lines,
    requests: server.requests,
    cli: argv => run(argv, {env, out: line => lines.push(line)}),
    done: async () => {
      await server.close();
      removeAll(home);
    }
  };
};

test("memory lists Claude Code's notes by project, and reads whole the ones picked", async t => {
  const w = await world();
  try {
    const shopMemory = w.folder('-shop', join(w.shop, 'src'), {
      'feedback_lint.md': noteText({
        ...{name: 'run-lint', description: 'Run lint before you stop', type: 'feedback'},
        ...{modified: '2026-12-17T10:00:00Z', body: 'Run lint.'}
      }),
      'reference_board.md': noteText({
        ...{name: 'board', description: 'The board lives in Linear', type: 'reference'},
        body: 'ENG.'
      })
    });
    const lost = w.folder('-gone', null, {
      'user_role.md': noteText({
        name: 'role',
        description: 'Ana writes Go',
        type: 'user',
        body: 'Go.'
      })
    });
    w.folder('-quiet', w.shop, {});
    const plain = join(w.shop, '..', 'plain');
    mkdirSync(plain);
    const loose = w.folder('-plain', plain, {
      'a.md': noteText({name: 'a', description: 'A', type: 'user', body: 'a'})
    });
    const moved = w.folder('-moved', join(w.shop, '..', 'moved'), {
      'b.md': noteText({name: 'b', description: 'B', type: 'user', body: 'b'})
    });
    t.equal(await w.cli(['memory']), 0, w.lines.join('\n'));
    t.matchString(
      w.lines[0],
      /^Claude Code's memory: 5 notes in 4 folders, about \d+ tokens to read whole$/
    );
    t.deepEqual(w.lines.slice(1), [
      `shop: 2 notes in ${shopMemory}`,
      '  1. feedback, 2026-12-17: Run lint before you stop (feedback_lint.md)',
      '  2. reference, 2026-12-05: The board lives in Linear (reference_board.md)',
      `no project found, since no transcript beside it says which checkout it is: 1 note in ${lost}`,
      '  3. user, 2026-12-05: Ana writes Go (user_role.md)',
      `no project found, since its working folder, ${join(w.shop, '..', 'moved')}, is not on this machine: 1 note in ${moved}`,
      '  4. user, 2026-12-05: B (b.md)',
      `no project found, since its working folder, ${plain}, is no git checkout: 1 note in ${loose}`,
      '  5. user, 2026-12-05: A (a.md)'
    ]);

    w.lines.length = 0;
    t.equal(await w.cli(['memory', '3', '1']), 0);
    const text = w.lines.join('\n');
    t.ok(text.includes(`1. shop: ${join(shopMemory, 'feedback_lint.md')}`), text);
    t.ok(text.includes('Run lint.') && text.includes('Go.'), 'each picked note whole');
    t.notOk(text.includes('ENG.'), 'and no other');
    t.ok(text.indexOf('Run lint.') < text.indexOf('Go.'), 'in the order of the list');
    await t.rejects(w.cli(['memory', '6']), RangeError, 'a number the list does not have');
    await t.rejects(w.cli(['memory', 'two']), RangeError);
  } finally {
    await w.done();
  }
});

test('memory says when there is none, and when Claude Code keeps it in a folder of its setting', async t => {
  const w = await world();
  try {
    t.equal(await w.cli(['memory']), 0);
    t.deepEqual(w.lines, ["Claude Code's memory: no note on this machine"]);
    mkdirSync(w.env.CLAUDE_CONFIG_DIR, {recursive: true});
    writeFileSync(
      join(w.env.CLAUDE_CONFIG_DIR, 'settings.json'),
      JSON.stringify({autoMemoryDirectory: '~/notes-of-claude'})
    );
    w.lines.length = 0;
    await w.cli(['memory']);
    t.equal(
      w.lines.at(-1),
      'Claude Code keeps its memory in ~/notes-of-claude, by its autoMemoryDirectory setting, which this list does not read'
    );
  } finally {
    await w.done();
  }
});

test('memory-file files a picked note as a proposal or a fact, and the list says what each became', async t => {
  const w = await world({
    'GET /rules/me': {
      status: 404,
      body: {code: 'notFound', details: {path: '_rules/people/p1.md'}}
    },
    'POST /proposals': ({json}) =>
      json.body.includes('sk_live')
        ? {status: 422, body: {code: 'secretDetected', error: 'it holds a secret'}}
        : {status: 201, body: {id: `p${json.heading.length}`, status: 'open'}},
    'POST /notes/edit': {body: {path: 'projects/shop/stack.md'}},
    'GET /system/app': {body: {url: 'https://app.example/'}}
  });
  try {
    const shopMemory = w.folder('-shop', w.shop, {
      'feedback_lint.md': noteText({
        name: 'lint',
        description: 'Run lint',
        type: 'feedback',
        body: 'Run lint.'
      }),
      'project_old.md': noteText({
        name: 'old',
        description: 'Old work',
        type: 'project',
        body: 'Done.'
      }),
      'reference_board.md': noteText({
        name: 'board',
        description: 'The board',
        type: 'reference',
        body: 'ENG.'
      }),
      'user_key.md': noteText({name: 'key', description: 'A key', type: 'user', body: 'sk_live_x'})
    });
    const lost = w.folder('-gone', null, {
      'feedback_go.md': noteText({
        name: 'go',
        description: 'Go first',
        type: 'feedback',
        body: 'Use Go.'
      }),
      'user_role.md': noteText({
        name: 'role',
        description: 'Ana writes Go',
        type: 'user',
        body: 'Go.'
      })
    });
    const at = (folder, name) => join(folder, name);
    const sent = () => w.requests.filter(r => r.method === 'POST' && r.path !== '/leases/claim');
    const filed = (...argv) => w.cli(['memory-file', ...argv]);

    t.equal(
      await filed(at(shopMemory, 'feedback_lint.md'), '--heading', 'Run lint', '--project'),
      0
    );
    t.equal(await filed(at(lost, 'feedback_go.md'), '--heading', 'Go first', '--project=shop'), 0);
    t.equal(await filed(at(lost, 'user_role.md'), '--heading', 'Ana writes Go'), 0);
    const stack = 'projects/shop/stack.md';
    t.equal(
      await filed(at(shopMemory, 'reference_board.md'), '--heading', 'The board', '--note', stack),
      0
    );
    t.equal(await filed(at(shopMemory, 'project_old.md'), '--as', 'stale'), 0);
    t.deepEqual(
      sent().map(({path, json}) => [path, json]),
      [
        [
          '/proposals',
          {path: 'projects/shop/feedback.md', heading: '## Run lint', body: 'Run lint.'}
        ],
        [
          '/proposals',
          {path: 'projects/shop/feedback.md', heading: '## Go first', body: 'Use Go.'}
        ],
        ['/proposals', {path: '_rules/people/p1.md', heading: '## Ana writes Go', body: 'Go.'}],
        ['/notes/edit', {path: stack, op: 'append', text: '\n## The board\n\nENG.\n'}]
      ]
    );
    t.deepEqual(w.lines, [
      'proposed for shop: ## Run lint, to accept at https://app.example/ui/proposals#p11',
      'proposed for shop: ## Go first, to accept at https://app.example/ui/proposals#p11',
      'proposed for every project: ## Ana writes Go, to accept at https://app.example/ui/proposals#p16',
      `written: ## The board, in ${stack}`,
      `settled as stale: ${at(shopMemory, 'project_old.md')}`
    ]);

    w.lines.length = 0;
    t.equal(await filed(at(shopMemory, 'user_key.md'), '--heading', 'A key'), 1);
    t.matchString(
      w.lines.join('\n'),
      /secretDetected/,
      'a refusal is said, and nothing kept of it'
    );

    w.lines.length = 0;
    await w.cli(['memory']);
    t.deepEqual(w.lines.slice(1), [
      `shop: 4 notes in ${shopMemory}`,
      '  1. feedback, 2026-12-05: Run lint (feedback_lint.md); proposed for shop',
      '  2. project, 2026-12-05: Old work (project_old.md); settled as stale',
      `  3. reference, 2026-12-05: The board (reference_board.md); written in ${stack}`,
      '  4. user, 2026-12-05: A key (user_key.md)',
      `no project found, since no transcript beside it says which checkout it is: 2 notes in ${lost}`,
      '  5. feedback, 2026-12-05: Go first (feedback_go.md); proposed for shop',
      '  6. user, 2026-12-05: Ana writes Go (user_role.md); proposed for every project'
    ]);

    const role = at(lost, 'user_role.md');
    for (const argv of [
      [join(w.shop, 'README.md'), '--as', 'stale'],
      [role, '--heading', 'x', '--project']
    ])
      await t.rejects(filed(...argv), Error, argv.join(' '));
    for (const argv of [
      [role],
      [role, '--as', 'stale', '--heading', 'x'],
      [role, '--heading', 'x', '--project', '--note', 'a.md'],
      [role, '--heading', 'x', '--project=Shop Two'],
      [role, '--as', 'later']
    ])
      await t.rejects(filed(...argv), TypeError, argv.join(' '));
  } finally {
    await w.done();
  }
});

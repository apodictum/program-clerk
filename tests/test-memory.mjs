import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {
  dropRecord,
  keepImports,
  keepRecord,
  memoryUpkeep,
  readRecord
} from '../plugins/program-clerk/scripts/lib/memory.mjs';
import {run} from '../plugins/program-clerk/scripts/lib/rules-cli.mjs';
import {isLaunched} from '../plugins/program-clerk/scripts/lib/sandbox.mjs';
import {hasSqlite} from '../plugins/program-clerk/scripts/lib/sqlite.mjs';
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
  const env = {
    ...hookEnv(home, server.base),
    GOOSE_PATH_ROOT: join(home, 'goose'),
    CODEX_HOME: join(home, 'codex'),
    HOME: home,
    USERPROFILE: home
  };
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
      /^The memory that agents keep of their own: 5 notes in 4 folders, about \d+ tokens to read whole$/
    );
    t.deepEqual(w.lines.slice(1), [
      `Claude Code, shop: 2 notes in ${shopMemory}`,
      '  1. feedback, 2026-12-17: Run lint before you stop (feedback_lint.md)',
      '  2. reference, 2026-12-05: The board lives in Linear (reference_board.md)',
      `Claude Code, no project found, since no transcript beside it says which checkout it is: 1 note in ${lost}`,
      '  3. user, 2026-12-05: Ana writes Go (user_role.md)',
      `Claude Code, no project found, since its working folder, ${join(w.shop, '..', 'moved')}, is not on this machine: 1 note in ${moved}`,
      '  4. user, 2026-12-05: B (b.md)',
      `Claude Code, no project found, since its working folder, ${plain}, is no git checkout: 1 note in ${loose}`,
      '  5. user, 2026-12-05: A (a.md)'
    ]);

    w.lines.length = 0;
    t.equal(await w.cli(['memory', '3', '1']), 0);
    const text = w.lines.join('\n');
    t.ok(text.includes(`1. Claude Code, shop: ${join(shopMemory, 'feedback_lint.md')}`), text);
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
    t.deepEqual(w.lines, ['No agent keeps a memory of its own on this machine']);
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

test('the record is read by the notes the caller holds, with no scan of its own', t => {
  const home = scratch();
  try {
    const env = hookEnv(home, null);
    const [here, gone] = ['a', 'b'].map(name => `/none/${name}.txt#entry-0123abcd`);
    const held = [{file: here, body: 'x'}];
    // No agent on this machine has either, so a scan would find neither.
    for (const file of [here, gone])
      keepRecord(env, {file, body: 'x'}, {as: 'fact'}, [{file: here}, {file: gone}]);
    t.deepEqual(Object.keys(readRecord(env, held).notes), [here]);
    keepImports(env, [here], '2026-12-01T00:00:00.000Z', held);
    t.deepEqual(readRecord(env, held).imports, {[here]: '2026-12-01T00:00:00.000Z'});
    dropRecord(env, [here], held);
    t.deepEqual(readRecord(env, held).notes, {});
    t.deepEqual(readRecord(env).imports, {}, 'and with none held, by a scan');
  } finally {
    removeAll(home);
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
    'GET /system/app': {body: {url: 'https://app.example/'}},
    'GET /proposals': {
      body: {
        items: [
          {id: 'p11', status: 'open'},
          {id: 'p16', status: 'open'}
        ]
      }
    },
    'GET /notes/*': {status: 404, body: {code: 'notFound'}}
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
      `Claude Code, shop: 4 notes in ${shopMemory}`,
      '  1. feedback, 2026-12-05: Run lint (feedback_lint.md); proposed for shop, waiting for you',
      '  2. project, 2026-12-05: Old work (project_old.md); settled as stale: ready to cut',
      `  3. reference, 2026-12-05: The board (reference_board.md); written in ${stack}: ready to cut`,
      '  4. user, 2026-12-05: A key (user_key.md)',
      `Claude Code, no project found, since no transcript beside it says which checkout it is: 2 notes in ${lost}`,
      '  5. feedback, 2026-12-05: Go first (feedback_go.md); proposed for shop, waiting for you',
      '  6. user, 2026-12-05: Ana writes Go (user_role.md); proposed for every project, waiting for you'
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

test('memory-cut removes the notes the account holds, with their index lines, and no other', async t => {
  const ids = {'## Run lint': 'pa', '## Go first': 'pb', '## Ana writes Go': 'pc'};
  const statuses = [
    {id: 'pa', status: 'accepted', path: 'projects/shop/feedback.md'},
    {id: 'pb', status: 'open', path: 'projects/shop/feedback.md'},
    {id: 'pc', status: 'rejected', path: '_rules/people/p1.md'}
  ];
  const w = await world({
    'GET /rules/me': {
      status: 404,
      body: {code: 'notFound', details: {path: '_rules/people/p1.md'}}
    },
    'POST /proposals': ({json}) => ({status: 201, body: {id: ids[json.heading], status: 'open'}}),
    'POST /notes/edit': {body: {}},
    'GET /system/app': {body: {url: 'https://app.example/'}},
    'GET /proposals': ({url}) => ({
      body: {items: statuses.filter(p => p.path === url.searchParams.get('path'))}
    }),
    'GET /notes/projects/shop/feedback.md': {
      body: '---\ntitle: shop\n---\n## Run lint\n\nRun lint.\n'
    },
    'GET /notes/*': {status: 404, body: {code: 'notFound'}}
  });
  try {
    const memory = w.folder('-shop', w.shop, {
      'feedback_go.md': noteText({
        name: 'go',
        description: 'Go first',
        type: 'feedback',
        body: 'Use Go.'
      }),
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
      'user_key.md': noteText({name: 'key', description: 'A key', type: 'user', body: 'A key.'}),
      'user_role.md': noteText({
        name: 'role',
        description: 'Ana writes Go',
        type: 'user',
        body: 'Go.'
      })
    });
    const index = join(memory, 'MEMORY.md');
    const names = [
      'feedback_go',
      'feedback_lint',
      'project_old',
      'reference_board',
      'user_key',
      'user_role'
    ];
    writeFileSync(
      index,
      ['# Memory', ...names.map(name => `- [${name}](${name}.md) - its hook`), ''].join('\n')
    );
    const at = name => join(memory, `${name}.md`);
    const filed = (...argv) => w.cli(['memory-file', ...argv]);
    await filed(at('feedback_lint'), '--heading', 'Run lint', '--project');
    await filed(at('feedback_go'), '--heading', 'Go first', '--project');
    await filed(at('user_role'), '--heading', 'Ana writes Go');
    await filed(
      at('reference_board'),
      '--heading',
      'The board',
      '--note',
      'projects/shop/stack.md'
    );
    await filed(at('project_old'), '--as', 'stale');

    w.lines.length = 0;
    await w.cli(['memory']);
    t.deepEqual(w.lines.slice(2), [
      '  1. feedback, 2026-12-05: Go first (feedback_go.md); proposed for shop, waiting for you',
      '  2. feedback, 2026-12-05: Run lint (feedback_lint.md); proposed for shop, accepted: ready to cut',
      '  3. project, 2026-12-05: Old work (project_old.md); settled as stale: ready to cut',
      '  4. reference, 2026-12-05: The board (reference_board.md); written in projects/shop/stack.md: ready to cut',
      '  5. user, 2026-12-05: A key (user_key.md)',
      '  6. user, 2026-12-05: Ana writes Go (user_role.md); proposed for every project, rejected'
    ]);

    for (const name of ['feedback_go', 'user_key', 'user_role'])
      await t.rejects(w.cli(['memory-cut', at('feedback_lint'), at(name)]), /nothing cut/, name);
    t.ok(existsSync(at('feedback_lint')), 'a refusal cuts nothing');
    await t.rejects(w.cli(['memory-cut']), TypeError);

    w.lines.length = 0;
    t.equal(await w.cli(['memory-cut', '--all']), 0);
    t.deepEqual(w.lines, [
      `cut: ${at('feedback_lint')}`,
      `cut: ${at('project_old')}`,
      `cut: ${at('reference_board')}`,
      "3 notes cut from Claude Code's memory"
    ]);
    t.deepEqual(readFileSync(index, 'utf8').split(/\r?\n/), [
      '# Memory',
      ...['feedback_go', 'user_key', 'user_role'].map(name => `- [${name}](${name}.md) - its hook`),
      ''
    ]);
    t.deepEqual(
      ['feedback_go', 'feedback_lint', 'user_key'].map(name => existsSync(at(name))),
      [true, false, true]
    );
    w.lines.length = 0;
    t.equal(await w.cli(['memory-cut', '--all']), 0);
    t.deepEqual(w.lines, ['no note is ready to cut']);
  } finally {
    await w.done();
  }
});

test('a note that changed since it was taken is not cut, and its rule goes in place of the earlier one', async t => {
  const FEEDBACK = 'projects/shop/feedback.md';
  const proposals = [];
  let held = '';
  const w = await world({
    'POST /proposals': ({json}) => {
      const id = `p${proposals.length + 1}`;
      proposals.push({id, status: 'open', path: json.path});
      return {status: 201, body: {id, status: 'open'}};
    },
    'POST /notes/edit': {body: {}},
    'GET /proposals': () => ({body: {items: proposals}}),
    [`GET /notes/${FEEDBACK}`]: () => ({body: held}),
    'GET /notes/*': {status: 404, body: {code: 'notFound'}}
  });
  try {
    const memory = w.folder(
      '-shop',
      w.shop,
      Object.fromEntries(
        ['board', 'lint', 'old'].map(name => [
          `${name}.md`,
          noteText({name, description: name, type: 'user', body: `The first ${name}.`})
        ])
      )
    );
    const at = name => join(memory, `${name}.md`);
    const now = (name, body) =>
      writeFileSync(at(name), noteText({name, description: name, type: 'user', body}));
    const asRule = () => w.cli(['memory-file', at('lint'), '--heading', 'Run lint', '--project']);
    const sent = () =>
      w.requests.findLast(r => r.path === '/proposals' && r.method === 'POST').json;
    const marks = async () => {
      w.lines.length = 0;
      await w.cli(['memory']);
      return w.lines.slice(2).map(line => line.replace(/^.*\.md\)/, ''));
    };

    await w.cli([
      'memory-file',
      at('board'),
      '--heading',
      'The board',
      '--note',
      'projects/shop/stack.md'
    ]);
    await asRule();
    await w.cli(['memory-file', at('old'), '--as', 'stale']);
    for (const name of ['board', 'lint', 'old']) now(name, `A second ${name}.`);
    t.deepEqual(await marks(), [
      '; written in projects/shop/stack.md, and changed since: take it again',
      '; proposed for shop, and changed since: take it again',
      '; settled as stale, and changed since: take it again'
    ]);
    await t.rejects(w.cli(['memory-cut', at('board')]), /nothing cut: .* changed since/);
    w.lines.length = 0;
    t.equal(await w.cli(['memory-cut', '--all']), 0);
    t.deepEqual(w.lines, ['no note is ready to cut']);
    t.ok(existsSync(at('board')) && existsSync(at('old')));

    writeFileSync(
      at('old'),
      noteText({name: 'old', description: 'Reworded', type: 'user', body: 'The first old.'})
    );
    t.equal((await marks())[2], '; settled as stale: ready to cut', 'its words are the same');

    await asRule();
    t.deepEqual(
      sent(),
      {path: FEEDBACK, heading: '## Run lint', body: 'A second lint.', replaces: 'p1'},
      'in place of the proposal that waits'
    );
    proposals.shift();
    proposals[0].status = 'accepted';
    held = '---\ntitle: shop\n---\n## Run lint\n\nA second lint.\n';
    t.equal((await marks())[1], '; proposed for shop, accepted: ready to cut');

    now('lint', 'A third lint.');
    await asRule();
    const baseHash = createHash('sha256').update('A second lint.').digest('hex');
    t.deepEqual(
      sent(),
      {path: FEEDBACK, heading: '## Run lint', body: 'A third lint.', baseHash},
      'as a change to the rule that the note holds'
    );
  } finally {
    await w.done();
  }
});

test("Codex's launcher runs the list and the filing, and no cut, which deletes outside the temp folder", t => {
  t.ok(isLaunched('rules', ['memory', '3']));
  t.ok(
    isLaunched('rules', ['memory-file', '/home/a/.claude/projects/x/memory/a.md', '--as', 'stale'])
  );
  t.notOk(isLaunched('rules', ['memory-cut', '--all']));
});

test(
  "memory reads Goose's entries, for every project and in each folder it worked in",
  {skip: !hasSqlite()},
  async t => {
    const w = await world({
      'GET /proposals': {body: {items: []}},
      'GET /notes/*': {status: 404, body: {}}
    });
    try {
      const root = w.env.GOOSE_PATH_ROOT;
      const shared = join(root, 'config', 'memory');
      const local = join(w.shop, '.goose', 'memory');
      const write = (folder, name, text) => {
        mkdirSync(folder, {recursive: true});
        writeFileSync(join(folder, name), text);
        utimesSync(
          join(folder, name),
          new Date('2026-12-05T12:00:00Z'),
          new Date('2026-12-05T12:00:00Z')
        );
      };
      write(shared, 'preferences.txt', '# style\nUse tabs.\n\nAnswer briefly.\n\n');
      write(local, 'build.txt', '# commands\nRun npm run check.\n\n');
      mkdirSync(join(root, 'data', 'sessions'), {recursive: true});
      const {DatabaseSync} = process.getBuiltinModule('node:sqlite');
      const db = new DatabaseSync(join(root, 'data', 'sessions', 'sessions.db'));
      db.exec(
        "CREATE TABLE sessions (id TEXT PRIMARY KEY, session_type TEXT NOT NULL DEFAULT 'user', working_dir TEXT NOT NULL)"
      );
      db.prepare('INSERT INTO sessions (id, working_dir) VALUES (?, ?)').run('s1', w.shop);
      db.close();

      t.equal(await w.cli(['memory']), 0, w.lines.join('\n'));
      t.deepEqual(w.lines.slice(1), [
        `Goose, for every project: 2 notes in ${shared}`,
        '  1. preferences, 2026-12-05: Use tabs. (preferences.txt)',
        '  2. preferences, 2026-12-05: Answer briefly. (preferences.txt)',
        `Goose, shop: 1 note in ${local}`,
        '  3. build, 2026-12-05: Run npm run check. (build.txt)'
      ]);

      w.lines.length = 0;
      await w.cli(['memory', '1']);
      const [, id] = /^1\. Goose, for every project: (.*)$/.exec(w.lines[0]) ?? [];
      t.matchString(id, /preferences\.txt#entry-[0-9a-f]{8}$/);
      t.equal(w.lines[1], '# style\nUse tabs.');
      await t.rejects(
        w.cli(['memory-file', id, '--heading', 'Tabs', '--project']),
        /every project/
      );
      t.equal(await w.cli(['memory-file', id, '--as', 'recorded']), 0);

      w.lines.length = 0;
      await w.cli(['memory']);
      t.equal(
        w.lines[2],
        '  1. preferences, 2026-12-05: Use tabs. (preferences.txt); settled as recorded: ready to remove in Goose'
      );
      w.lines.length = 0;
      t.equal(await w.cli(['memory-cut', '--all']), 0);
      t.deepEqual(w.lines, [
        'in Goose, have it forget this one, which the account now holds: Use tabs.'
      ]);
      t.equal(
        readFileSync(join(shared, 'preferences.txt'), 'utf8'),
        '# style\nUse tabs.\n\nAnswer briefly.\n\n',
        'Goose removes its own'
      );

      write(shared, 'preferences.txt', 'Answer briefly.\n\n');
      w.lines.length = 0;
      await w.cli(['memory']);
      t.equal(
        w.lines[1],
        `Goose, for every project: 1 note in ${shared}`,
        'gone once Goose forgot it'
      );
      w.lines.length = 0;
      t.equal(await w.cli(['memory-cut', '--all']), 0);
      t.deepEqual(w.lines, ['no note is ready to cut'], 'and so is its record');
    } finally {
      await w.done();
    }
  }
);

test("memory reads Codex's handbook by working folder, and its summary for every project", async t => {
  const w = await world({
    'GET /proposals': {body: {items: []}},
    'GET /notes/*': {status: 404, body: {}}
  });
  try {
    const folder = join(w.env.CODEX_HOME, 'memories');
    mkdirSync(folder, {recursive: true});
    const at = name => join(folder, name);
    writeFileSync(
      at('MEMORY.md'),
      [
        '# Task Group: Shop builds',
        `applies_to: cwd=${w.shop}; reuse_rule=this checkout`,
        '',
        '## Task 1: ran the checks',
        '',
        '# Task Group: Elsewhere',
        'applies_to: cwd=/nowhere/at/all; reuse_rule=none',
        ''
      ].join('\n')
    );
    writeFileSync(
      at('memory_summary.md'),
      [
        'v1',
        '## User Profile',
        'Writes Go.',
        '',
        '## User preferences',
        '- Brief answers.',
        '',
        "## What's in Memory",
        '- shop',
        ''
      ].join('\n')
    );
    for (const name of ['MEMORY.md', 'memory_summary.md'])
      utimesSync(at(name), new Date('2026-12-05T12:00:00Z'), new Date('2026-12-05T12:00:00Z'));

    t.equal(await w.cli(['memory']), 0, w.lines.join('\n'));
    t.deepEqual(w.lines.slice(1), [
      `Codex, for every project: 2 notes in ${folder}`,
      '  1. summary, 2026-12-05: User Profile (memory_summary.md)',
      '  2. summary, 2026-12-05: User preferences (memory_summary.md)',
      `Codex, shop: 1 note in ${folder}`,
      '  3. task group, 2026-12-05: Shop builds (MEMORY.md)',
      `Codex, no project found, since its working folder, /nowhere/at/all, is not on this machine: 1 note in ${folder}`,
      '  4. task group, 2026-12-05: Elsewhere (MEMORY.md)'
    ]);

    w.lines.length = 0;
    await w.cli(['memory', '2']);
    const [, id] = /^2\. Codex, for every project: (.*)$/.exec(w.lines[0]) ?? [];
    t.equal(await w.cli(['memory-file', id, '--as', 'recorded']), 0);
    w.lines.length = 0;
    t.equal(await w.cli(['memory-cut', '--all']), 0);
    t.deepEqual(w.lines, [
      'in Codex, no note is removed alone, since it rebuilds its memory from its sessions: User preferences'
    ]);
    t.ok(
      readFileSync(at('memory_summary.md'), 'utf8').includes('Brief answers.'),
      'Codex keeps its files'
    );
    w.lines.length = 0;
    await w.cli(['memory', '3']);
    const [, block] = /^3\. Codex, shop: (.*)$/.exec(w.lines[0]) ?? [];
    t.equal(await w.cli(['memory-file', block, '--as', 'recorded']), 0);
    w.lines.length = 0;
    await w.cli(['memory']);
    t.equal(
      w.lines[5],
      '  3. task group, 2026-12-05: Shop builds (MEMORY.md); settled as recorded: held in Codex, which rebuilds its memory from its sessions',
      'a block with a blank line keeps its record'
    );
  } finally {
    await w.done();
  }
});

test("/pickup's line counts the notes for this checkout newer than their folder's last import, said again when more come", async t => {
  const w = await world({'POST /notes/edit': {body: {}}});
  try {
    const shopMemory = w.folder('-shop', join(w.shop, 'src'), {
      'a.md': noteText({name: 'a', description: 'A', type: 'user', body: 'a'}),
      'b.md': noteText({name: 'b', description: 'B', type: 'user', body: 'b'})
    });
    w.folder('-elsewhere', join(w.shop, '..'), {
      'c.md': noteText({name: 'c', description: 'C', type: 'user', body: 'c'})
    });
    const [first] = memoryUpkeep(w.shop, w.env);
    t.equal(
      first.text,
      'Claude Code keeps 2 notes of its own for this project that are newer than the last `/pc import`, which takes them into your notes'
    );
    t.deepEqual(memoryUpkeep('', w.env), [], 'outside a checkout, none');
    t.equal(await w.cli(['memory-file', join(shopMemory, 'a.md'), '--as', 'stale']), 0);
    t.matchString(
      memoryUpkeep(w.shop, w.env)[0]?.text,
      /^Claude Code keeps 1 note of its own/,
      'one filed says nothing of the rest, which the person was not shown'
    );
    await w.cli(['memory']);
    t.equal(
      memoryUpkeep(w.shop, w.env).length,
      1,
      'nor does a list, which an agent can run by itself'
    );
    const number = w.lines
      .find(line => line.includes('(a.md)'))
      .trim()
      .split('.')[0];
    await w.cli(['memory', number]);
    t.deepEqual(memoryUpkeep(w.shop, w.env), [], 'none once the person picked from the list');
    const later = new Date(Date.now() + 60_000);
    writeFileSync(
      join(shopMemory, 'd.md'),
      noteText({name: 'd', description: 'D', type: 'user', body: 'd'})
    );
    utimesSync(join(shopMemory, 'd.md'), later, later);
    const [again] = memoryUpkeep(w.shop, w.env);
    t.matchString(
      again.text,
      /^Claude Code keeps 1 note of its own for this project that is newer/
    );
    t.notEqual(again.once, first.once, 'a new key, so the line is said again');
    t.equal(await w.cli(['memory-file', join(shopMemory, 'd.md'), '--as', 'recorded']), 0);
    t.deepEqual(memoryUpkeep(w.shop, w.env), [], 'nor one filed since');
    writeFileSync(join(shopMemory, 'd.md'), 'Another fact.');
    utimesSync(join(shopMemory, 'd.md'), later, later);
    t.equal(memoryUpkeep(w.shop, w.env).length, 1, 'but one that changed after it was filed');
  } finally {
    await w.done();
  }
});

test('the skill says that a note the person leaves takes no command, since a later cut removes a settled one', t => {
  const skill = readFileSync(
    new URL('../plugins/program-clerk/skills/pc/SKILL.md', import.meta.url),
    'utf8'
  );
  const words = text => new RegExp(text.split(' ').join('\\s+'));
  t.matchString(skill, words('takes no command'), 'a note to leave as it is');
  t.matchString(skill, words('a later cut removes'), 'why recorded and stale are not for that');
});

test('the wrap files a memory by its command, which records it, and leaves the file', t => {
  const skill = readFileSync(
    new URL('../plugins/program-clerk/skills/wrap/SKILL.md', import.meta.url),
    'utf8'
  );
  t.matchString(skill, /rules\.mjs" memory-file "<path>" --heading "<heading>" --project/);
  t.matchString(skill, /Leave\s+the\s+file\s+as\s+it\s+is/);
});

test("memory reads Kiro's newest export in Downloads, Global for every project and a repository by Kiro's name", async t => {
  const w = await world({
    'GET /proposals': {body: {items: []}},
    'GET /notes/*': {status: 404, body: {}}
  });
  try {
    const downloads = join(w.env.HOME, 'Downloads');
    mkdirSync(downloads, {recursive: true});
    const record = (id, type, scope, title, summary, content, at) =>
      JSON.stringify({
        id,
        memoryType: type,
        scope,
        scopes: [scope],
        title,
        summary,
        content,
        metadata: {},
        createdAt: at,
        updatedAt: at
      });
    writeFileSync(
      join(downloads, 'kiro-memories.jsonl'),
      record('m0', 'SEMANTIC', 'Global', 'old', 'An older export', 'Old.', '2026-12-01T10:00:00Z') +
        '\n'
    );
    utimesSync(
      join(downloads, 'kiro-memories.jsonl'),
      new Date('2026-12-01T12:00:00Z'),
      new Date('2026-12-01T12:00:00Z')
    );
    writeFileSync(
      join(downloads, 'kiro-memories-2.jsonl'),
      [
        record(
          'm1',
          'USER_PREFERENCE',
          'Global',
          'tabs',
          'Tabs in every project',
          'Indent with tabs.',
          '2026-12-05T10:00:00Z'
        ),
        record(
          'm2',
          'SEMANTIC',
          'repo:github/example/shop',
          'deploy',
          'Deploys with make ship',
          'This repository deploys with make ship.',
          '2026-12-06T10:00:00Z'
        ),
        ''
      ].join('\n')
    );
    t.equal(await w.cli(['memory']), 0, w.lines.join('\n'));
    t.deepEqual(w.lines.slice(1), [
      `Kiro, for every project: 1 note in ${downloads}`,
      '  1. user preference, 2026-12-05: Tabs in every project (kiro-memories-2.jsonl)',
      `Kiro, no project found, since Kiro names it repo:github/example/shop: name its project: 1 note in ${downloads}`,
      '  2. semantic, 2026-12-06: Deploys with make ship (kiro-memories-2.jsonl)'
    ]);
    w.lines.length = 0;
    await w.cli(['memory', '2']);
    const [, id] = /^2\. Kiro, no project found, .*: (.*)$/.exec(w.lines[0]) ?? [];
    t.matchString(id, /kiro-memories\.jsonl#entry-[0-9a-f]{8}$/);
    t.matchString(w.lines.slice(1).join('\n'), /This repository deploys with make ship\./);
    t.equal(await w.cli(['memory-file', id, '--as', 'stale']), 0);
    w.lines.length = 0;
    t.equal(await w.cli(['memory-cut', '--all']), 0);
    t.deepEqual(w.lines, [
      'in Kiro, remove this one under /memories, which the account now holds: Deploys with make ship'
    ]);

    cpSync(join(downloads, 'kiro-memories-2.jsonl'), join(downloads, 'kiro-memories-3.jsonl'));
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(downloads, 'kiro-memories-3.jsonl'), later, later);
    w.lines.length = 0;
    await w.cli(['memory']);
    t.equal(
      w.lines.at(-1),
      '  2. semantic, 2026-12-06: Deploys with make ship (kiro-memories-3.jsonl); settled as stale: ready to remove in Kiro',
      'the next export keeps what each became'
    );
  } finally {
    await w.done();
  }
});

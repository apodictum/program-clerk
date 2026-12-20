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

const world = async () => {
  const home = scratch();
  const shop = makeRepo(join(home, 'shop'), 'git@github.com:example/shop.git');
  mkdirSync(join(shop, 'src'));
  const server = await fakeServer({
    'GET /projects/find': ({url}) => ({
      body:
        url.searchParams.get('identity') === SHOP
          ? {found: true, name: 'shop', identity: SHOP, known: true}
          : {found: false}
    })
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

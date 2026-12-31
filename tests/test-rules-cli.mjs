import {mkdirSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import test from 'tape-six';
import {FULL_RULES_MAX, rulesFileOf} from '../plugins/program-clerk/scripts/lib/account-rules.mjs';
import {markRulesGiven} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {run, sectionsOf} from '../plugins/program-clerk/scripts/lib/rules-cli.mjs';
import {fakeServer, hookEnv, removeAll, runScript, scratch} from './helpers.mjs';

const MINE = '_rules/people/p1.md';
const FILE = [
  '# My rules',
  '',
  'A word before them.',
  '',
  '## Run lint',
  '',
  'Run it before you stop.',
  '',
  '```md',
  '## Not a heading',
  '```',
  '',
  '## Commit small',
  '',
  'One change a commit.',
  '',
  '### Why',
  '',
  'A small one is read.',
  '',
  '## Be brief',
  '',
  'Say it once.',
  ''
].join('\n');
const [LINT, SMALL, BRIEF] = sectionsOf(FILE);

// The person's note with `rules`, the proposals `open` and settled, and what the calls wrote.
const APP = {body: {url: 'https://app.example/'}};
// `given`: more of the environment, by the home folder, and `files`, more of the person's own there.
const world = async ({
  rules = [],
  proposals = [],
  text = FILE,
  refuse = {},
  app = APP,
  given = () => ({}),
  files = {}
} = {}) => {
  const home = scratch();
  const posted = [];
  const note = rules.map(({heading, body}) => `${heading}\n\n${body}\n`).join('\n');
  const server = await fakeServer({
    'GET /rules/me': rules.length
      ? {body: {path: MINE, rules: rules.length, shortened: 0, omitted: 0, text: 'short'}}
      : {status: 404, body: {code: 'notFound', details: {path: MINE}}},
    'GET /rules/team': {status: 404, body: {code: 'notFound', details: {path: '_rules/team.md'}}},
    [`GET /notes/${MINE}`]: {body: `---\ntitle: Ann\n---\n${note}`},
    'GET /proposals': ({url}) => ({
      body: {items: proposals.filter(p => p.path === url.searchParams.get('path'))}
    }),
    'POST /proposals': ({json}) => {
      posted.push(json);
      return refuse[json.heading] ?? {status: 201, body: {id: `p${posted.length}`, status: 'open'}};
    },
    'GET /system/app': app
  });
  const env = hookEnv(home, server.base, given(home));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(home, path)), {recursive: true});
    writeFileSync(join(home, path), text);
  }
  const file = join(env.CLAUDE_CONFIG_DIR, 'CLAUDE.md');
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, text);
  const lines = [];
  return {
    env,
    file,
    at: path => join(home, path),
    posted,
    lines,
    deliver: sections => {
      mkdirSync(dirname(rulesFileOf(env)), {recursive: true});
      writeFileSync(
        rulesFileOf(env),
        `# Title\n\n${sections.map(s => `${s.heading}\n\n${s.body}\n`).join('\n')}`
      );
    },
    cli: async (...argv) => {
      lines.length = 0;
      return run(argv, {env, cwd: home, out: line => lines.push(line)});
    },
    done: async () => {
      await server.close();
      removeAll(home);
    }
  };
};

test('a section runs to the next heading of its level or above, and a fenced one is text', t => {
  t.deepEqual(
    sectionsOf(FILE).map(s => s.heading),
    ['## Run lint', '## Commit small', '## Be brief']
  );
  t.matchString(LINT.body, /## Not a heading/);
  t.matchString(SMALL.body, /### Why\n\nA small one is read\.$/);
  t.equal(sectionsOf('## A\r\n\r\nOne.\r\nTwo.\r\n# B\r\n')[0].body, 'One.\nTwo.');
  t.equal(sectionsOf('````md\n```\n## In\n````\n\n## Out\n\nx\n').length, 1, 'a longer fence');
  t.equal(sectionsOf('```a```\n\n## Out\n\nx\n').length, 1, 'a code span opens none');
});

test('import says where each section stands, and writes nothing', async t => {
  const w = await world({
    rules: [LINT, {heading: '## Be brief', body: 'Say it twice.'}],
    proposals: [{id: 'p7', path: MINE, heading: '## Commit small', status: 'open'}]
  });
  t.equal(await w.cli('import'), 0);
  const text = w.lines.join('\n');
  t.matchString(text, /## Run lint .*accepted/);
  t.matchString(
    text,
    /## Commit small .*proposed: it waits for you at https:\/\/app\.example\/ui\/proposals#p7$/m
  );
  t.matchString(text, /## Be brief .*other text/);
  t.matchString(text, /outside any section.*left/);
  t.deepEqual(w.posted, []);
  w.deliver([LINT]);
  await w.cli('import');
  t.matchString(w.lines.join('\n'), /## Run lint .*ready to cut/, 'once this machine loads it');
  t.equal(readFileSync(w.file, 'utf8'), FILE);
  await w.done();
});

test('propose sends the new sections, never one waiting, rejected, or held', async t => {
  const w = await world({
    proposals: [
      {path: MINE, heading: '## Run lint', status: 'rejected'},
      {path: MINE, heading: '## Commit small', status: 'open'}
    ]
  });
  t.equal(await w.cli('propose', '--all'), 0);
  t.deepEqual(w.posted, [{path: MINE, heading: BRIEF.heading, body: BRIEF.body}]);
  t.deepEqual(w.lines, [
    'proposed: ## Be brief, to accept at https://app.example/ui/proposals#p1',
    '1 of 1 proposed'
  ]);
  w.posted.length = 0;
  t.equal(await w.cli('propose', 'Run lint'), 0, 'a rejected one by its name, with no mark');
  t.deepEqual(
    w.posted.map(p => p.heading),
    ['## Run lint']
  );
  await t.rejects(w.cli('propose', 'Commit small'), 'one that waits');
  await t.rejects(w.cli('propose', 'No such'), 'one the file lacks');
  await t.rejects(w.cli('propose'), 'nothing chosen');
  await w.done();
});

test('a refused proposal is said and the rest go on, until the account holds its most', async t => {
  const refuse = {
    [LINT.heading]: {
      status: 400,
      body: {code: 'secretDetected', error: 'a secret', details: {found: ['a token']}}
    }
  };
  const w = await world({refuse});
  t.equal(await w.cli('propose', '--all'), 1);
  t.equal(w.posted.length, 3);
  t.matchString(w.lines.join('\n'), /## Run lint: .*secretDetected.*a token/);
  t.matchString(w.lines.join('\n'), /2 of 3/);
  refuse[LINT.heading] = {status: 409, body: {code: 'tooManyProposals', error: 'full'}};
  w.posted.length = 0;
  t.equal(await w.cli('propose', '--all'), 1);
  t.equal(w.posted.length, 1, 'none after it');
  await w.done();
});

test('cut takes only the sections this machine loads whole from the note', async t => {
  const w = await world({rules: [LINT, SMALL, {heading: '## Be brief', body: 'Say it twice.'}]});
  w.deliver([LINT]);
  t.equal(await w.cli('cut', '--all'), 0);
  const left = readFileSync(w.file, 'utf8');
  t.equal(left, FILE.slice(0, LINT.from) + FILE.slice(LINT.to));
  t.matchString(w.lines.join('\n'), /1 section/);
  await t.rejects(w.cli('cut', 'Commit small'), 'accepted, but not loaded here');
  await t.rejects(w.cli('cut', 'Be brief'), 'the note holds other text');
  t.equal(readFileSync(w.file, 'utf8'), left, 'a refusal cuts nothing');
  t.equal(await w.cli('cut', '--all'), 0, 'again, with none ready');
  t.matchString(w.lines.join('\n'), /no section is ready/);
  await w.done();
});

test('a heading that stands twice, or has no text, is never proposed', async t => {
  const w = await world({text: '## A\n\nOne.\n\n## A\n\nTwo.\n\n## B\n\n## C\n\nThree.\n'});
  t.equal(await w.cli('propose', '--all'), 0);
  t.deepEqual(
    w.posted.map(p => p.heading),
    ['## C']
  );
  await t.rejects(w.cli('propose', 'A'), 'by its name either');
  await w.done();
});

test("the files of Claude Code's rules folder are the person's too, but for the plugin's own", async t => {
  const w = await world({
    rules: [LINT, {heading: '## Colors', body: 'Name each one.'}],
    files: {
      'claude/rules/style.md': '---\ndescription: my style\n---\n## Quotes\n\nSingle ones.\n',
      'claude/rules/web/css.md': '# CSS\n\n## Colors\n\nName each one.\n\n## Units\n\nUse rem.\n',
      'claude/rules/api.md': '---\npaths: "src/api/**"\n---\n\n## Envelopes\n\nOne form.\n',
      'claude/rules/notes.txt': '## Not a rule\n\nNo.\n'
    }
  });
  try {
    w.deliver([LINT, {heading: '## Colors', body: 'Name each one.'}]);
    t.equal(await w.cli('import'), 0);
    const files = w.lines.filter(line => line.startsWith('file: ')).map(line => basename(line));
    t.deepEqual(files, ['CLAUDE.md', 'api.md', 'style.md', 'css.md']);
    const text = w.lines.join('\n');
    t.matchString(text, /## Quotes .*not proposed/, 'settings that bind it to no file');
    t.matchString(text, /## Envelopes .*when it applies/, 'and those that do');
    t.equal(await w.cli('propose', 'Quotes', 'Units'), 0);
    t.deepEqual(
      w.posted.map(p => p.heading),
      ['## Quotes', '## Units']
    );

    t.equal(await w.cli('cut', '--all'), 0);
    t.notOk(readFileSync(w.file, 'utf8').includes(LINT.heading));
    t.equal(
      readFileSync(w.at('claude/rules/web/css.md'), 'utf8'),
      '# CSS\n\n## Units\n\nUse rem.\n',
      'each from its own file'
    );
    t.deepEqual(
      w.lines.map(line => line.replace(/ from .*[\\/]/, ' from ')),
      [
        'cut: ## Run lint',
        '1 section cut from CLAUDE.md',
        'cut: ## Colors',
        '1 section cut from css.md'
      ]
    );
  } finally {
    await w.done();
  }
});

test('a file that is a link keeps its link, and the line names the file it changed', async t => {
  const w = await world({rules: [LINT]});
  w.deliver([LINT]);
  const real = join(dirname(w.file), 'real.md');
  writeFileSync(real, FILE);
  removeAll(w.file);
  let linked = true;
  try {
    symlinkSync(real, w.file);
  } catch {
    linked = false;
  }
  if (linked) {
    t.equal(await w.cli('cut', 'Run lint'), 0);
    t.notOk(readFileSync(real, 'utf8').includes('## Run lint'));
    t.matchString(w.lines.join('\n'), /real\.md/);
  } else t.pass('no link can be made here');
  await w.done();
});

test("show names the person's and the team's notes and the rules each holds", async t => {
  const w = await world({rules: [LINT]});
  t.equal(await w.cli('show'), 0);
  t.deepEqual(w.lines, [
    `person: ${MINE}`,
    '  ## Run lint',
    'team: _rules/team.md, with no rules yet'
  ]);
  await w.done();
});

test('the script exits 2 on a usage error, and says a file with no section', async t => {
  const w = await world({text: '- Be brief.\n'});
  const bad = await runScript('rules.mjs', ['nope'], {env: w.env});
  t.equal(bad.code, 2);
  t.matchString(bad.stderr, /usage/);
  const none = await runScript('rules.mjs', ['import'], {env: w.env});
  t.equal(none.code, 0);
  t.matchString(none.stdout, /no `## ` section/);
  await w.done();
});

test("a server that names no app: the proposals' page, and no address made up", async t => {
  const w = await world({
    proposals: [{id: 'p7', path: MINE, heading: '## Commit small', status: 'open'}],
    app: {status: 404, body: {code: 'routeNotFound'}}
  });
  await w.cli('import');
  t.matchString(
    w.lines.join('\n'),
    /## Commit small .*proposed: it waits for you on the account's proposals page$/m
  );
  t.equal(await w.cli('propose', 'Run lint'), 0);
  t.equal(w.lines[0], "proposed: ## Run lint, to accept on the account's proposals page");
  t.notOk(w.lines.join('\n').includes('http'));
  await w.done();
});

const SESSION = '01a28184-43c7-7a13-8f70-6633e4a8e1aa';
const inCodex = {
  given: home => ({CODEX_HOME: join(home, 'codex'), CODEX_SESSION_ID: SESSION}),
  files: {'codex/AGENTS.md': FILE},
  text: '## For another agent\n\nNo.\n'
};

// What the person types in Codex's terminal, in the form its record has.
const typedIn = (w, text, at = new Date(Date.now() + 1000).toISOString()) => {
  const file = w.at(`codex/sessions/2026/12/10/rollout-2026-12-10T09-00-00-${SESSION}.jsonl`);
  const meta = {id: SESSION, session_id: SESSION, timestamp: at, cwd: w.at(''), source: 'vscode'};
  const item = {
    type: 'UserMessage',
    client_id: 'f3a1c0de-5b7e-4c1d-9a42-0c5d1e2f3a4b',
    content: [{type: 'text', text}]
  };
  const rows = [
    {timestamp: at, type: 'session_meta', payload: {...meta, originator: 'codex-tui'}},
    {timestamp: at, type: 'event_msg', payload: {type: 'item_completed', item}}
  ];
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
};

test('codex: its own file alone, and a cut once the person was shown its cost and picked', async t => {
  const w = await world({...inCodex, rules: [LINT]});
  const own = w.at('codex/AGENTS.md');
  await w.cli('import');
  let text = w.lines.join('\n');
  t.equal(text.match(/^file: /gm).length, 1, "not the checkout's, which is here");
  t.notOk(text.includes('For another agent'), "nor Claude Code's");
  t.matchString(
    text,
    /## Run lint .*a session started from now on loads it/,
    'no start gave it yet'
  );
  t.notOk(text.includes('What a cut'));
  await w.cli('cut');
  t.matchString(w.lines.join('\n'), /no section is ready/);

  markRulesGiven(SESSION, w.env, 'me');
  typedIn(w, 'before the list', new Date(Date.now() - 60_000).toISOString());
  await t.rejects(w.cli('cut'), /show the person the list/, 'with no list shown');
  await w.cli('import');
  text = w.lines.join('\n');
  t.matchString(text, /## Run lint .*it can be cut, at the cost named below/);
  t.matchString(text, /What a cut of the 1 section above means:/);
  t.matchString(text, /about \d+ tokens more/);
  t.matchString(text, /start hooks don't run has none of them/);
  await t.rejects(w.cli('cut'), /show the person the list/, 'and with no answer since');
  t.equal(readFileSync(own, 'utf8'), FILE);

  typedIn(w, 'all');
  t.equal(await w.cli('cut'), 0);
  t.equal(readFileSync(own, 'utf8'), FILE.slice(0, LINT.from) + FILE.slice(LINT.to));
  t.equal(readFileSync(w.file, 'utf8'), inCodex.text);
  await w.done();
});

test("codex: a cut takes the sections from the person's own answer, and no other message cuts", async t => {
  const w = await world({...inCodex, rules: [LINT, SMALL, BRIEF]});
  const own = w.at('codex/AGENTS.md');
  markRulesGiven(SESSION, w.env, 'me');
  const list = async () => {
    await w.cli('import');
    return w.lines.join('\n');
  };
  const isWhole = what => t.equal(readFileSync(own, 'utf8'), FILE, what);
  t.matchString(await list(), /\n1\. ## Run lint\n2\. ## Commit small\n3\. ## Be brief\n/);
  for (const said of ['no', 'wait, why?', 'yes, cut it', 'Run lint', '4', '1, not 2']) {
    typedIn(w, said);
    await t.rejects(w.cli('cut'), /is not all, none, or numbers/, said);
    isWhole(said);
  }
  typedIn(w, 'all');
  for (const pick of ['--all', 'Run lint'])
    await t.rejects(w.cli('cut', pick), /usage/, 'the call carries no pick');
  isWhole('nor is one read beside it');

  typedIn(w, 'none');
  t.equal(await w.cli('cut'), 0);
  t.matchString(w.lines.join('\n'), /^0 sections cut from /m);
  isWhole('none');
  typedIn(w, 'all');
  await t.rejects(w.cli('cut'), /show the person the list/, 'a list takes one answer');

  await list();
  typedIn(w, '1, 3');
  t.equal(await w.cli('cut'), 0);
  t.equal(
    readFileSync(own, 'utf8'),
    FILE.slice(0, LINT.from) + FILE.slice(SMALL.from, SMALL.to) + FILE.slice(BRIEF.to)
  );
  await t.rejects(w.cli('cut'), /show the person the list/, 'and the same answer cuts once');
  await w.done();
});

test('codex: a note past what a start gives whole offers no cut', async t => {
  const long = {heading: '## Long', body: 'x'.repeat(FULL_RULES_MAX)};
  const w = await world({...inCodex, rules: [LINT, long]});
  markRulesGiven(SESSION, w.env, 'me');
  await w.cli('import');
  t.matchString(w.lines.join('\n'), /## Run lint .*it stays in the file too/);
  typedIn(w, 'all');
  await w.cli('cut');
  t.matchString(w.lines.join('\n'), /no section is ready/);
  t.equal(readFileSync(w.at('codex/AGENTS.md'), 'utf8'), FILE);
  await w.done();
});

test('kiro: each of its files, none cut, and one for some files alone only by its name', async t => {
  const files = {
    'kiro/steering/a.md': '## Run lint\n\nRun it before you stop.\n\n## Two\n\nFirst.\n',
    'kiro/steering/b.md':
      '---\ninclusion: fileMatch\nfileMatchPattern: "*.css"\n---\n\n## Styles\n\nNo ids.\n',
    'kiro/steering/c.md':
      '---\ninclusion: always\n---\n\n## Two\n\nSecond.\n\n## Plain\n\nPlain words.\n'
  };
  const w = await world({
    files,
    given: home => ({KIRO_HOME: join(home, 'kiro'), KIRO_SESSION_ID: `sess_${SESSION}`}),
    rules: [{heading: '## Run lint', body: 'Run it before you stop.'}]
  });
  markRulesGiven(`sess_${SESSION}`, w.env, 'me');
  await w.cli('import');
  const text = w.lines.join('\n');
  t.equal(text.match(/^file: /gm).length, 3);
  t.matchString(text, /## Run lint .*it stays in the file too/);
  t.matchString(text, /## Styles .*settings that say when it applies/);
  t.equal(text.match(/## Two .*more than once/g).length, 2, 'in two of the files');
  t.equal(await w.cli('propose', '--all'), 0);
  t.deepEqual(
    w.posted.map(p => p.heading),
    ['## Plain']
  );
  t.equal(await w.cli('propose', 'Styles'), 0, 'where the person means it for every file');
  t.equal(w.posted.at(-1).heading, '## Styles');
  await w.cli('cut');
  t.matchString(w.lines.join('\n'), /no section is ready/);
  for (const [path, held] of Object.entries(files)) t.equal(readFileSync(w.at(path), 'utf8'), held);
  await w.done();
});

test('an agent with no file of the person is told so', async t => {
  const w = await world({given: inCodex.given});
  await t.rejects(w.cli('import'), /no file of rules of your own/);
  await w.done();
});

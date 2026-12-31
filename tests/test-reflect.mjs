import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {transcriptsDirOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {openRunsOf} from '../plugins/program-clerk/scripts/lib/reflect-hold.mjs';
import {FOUND_MAX, READER_MAX, run} from '../plugins/program-clerk/scripts/lib/reflect.mjs';
import {modelOf} from '../plugins/program-clerk/scripts/lib/agents-model.mjs';
import {linesOf, wordsOf} from '../plugins/program-clerk/scripts/lib/sessions/claude-code.mjs';
import {pickedIn, turnsOf} from '../plugins/program-clerk/scripts/lib/turns.mjs';
import {fakeServer, makeRepo, removeAll, runHook, scratch} from './helpers.mjs';

const NOW = Date.parse('2026-12-12T12:00:00Z');
const HOUR = 3600_000;
const CURRENT = '6f1e2d3c-4b5a-4968-8776-655443322110';

const said = (at, content, more = {}) => ({
  type: 'user',
  timestamp: at,
  message: {role: 'user', content},
  ...more
});
const reply = (at, text) => ({
  type: 'assistant',
  timestamp: at,
  message: {role: 'assistant', content: [{type: 'text', text}]}
});

const LINUX = {skip: process.platform !== 'linux'};

test('a person is heard in what they typed: no hook, harness, paste, command output, or other agent', t => {
  const heard = text => wordsOf(text);
  t.equal(heard('<system-reminder id="1">never do it</system-reminder>fix it'), 'fix it');
  t.equal(
    heard('look\n<pasted_content id="a1">a </pasted_content> log</pasted_content id="a1">'),
    'look'
  );
  t.equal(heard('<bash-input>export KEY=abc</bash-input>'), '', 'a command they ran holds no wish');
  t.equal(heard('<bash-stdout>KEY=abc</bash-stdout><bash-stderr></bash-stderr>'), '');
  t.equal(
    heard('<command-name>/wrap</command-name><command-args>and save the port rule</command-args>'),
    'and save the port rule'
  );
  t.equal(
    heard(
      'Another Claude session sent a message:\n<agent-message from="x">never</agent-message>\nmore'
    ),
    ''
  );
  t.equal(heard('[Request interrupted by user]'), '');
  t.equal(
    heard(
      'Here is a note offered by a side agent:\n\n> Heads up\n> **A title**\n\nyes, always check'
    ),
    'yes, always check'
  );
  t.equal(heard('Всегда сначала сравни с другими'), 'Всегда сначала сравни с другими');
});

test("a tag that nothing closes takes none of a person's words", t => {
  t.equal(
    wordsOf('grep <bash-input> in <bash-stdout>x</bash-stdout>it'),
    'grep <bash-input> in it'
  );
  t.equal(
    wordsOf('<system-reminder>a <bash-input>b</system-reminder> c</bash-input>go'),
    'c</bash-input>go',
    'the first block goes whole'
  );
  t.equal(
    wordsOf('<pasted_content id="a">1</pasted_content id="b">2<pasted_content id="b">3'),
    '<pasted_content id="a">1</pasted_content id="b">2<pasted_content id="b">3',
    "another paste's end closes none"
  );
  t.equal(wordsOf('look\n\n  Base directory for this skill: /a\n\n# A'), 'look');
  t.equal(wordsOf('the Base directory for this skill: x'), 'the Base directory for this skill: x');
});

test('the time to read a message grows with its length alone', LINUX, t => {
  let id = 0;
  for (const next of [
    () => '<bash-input a',
    () => '<bash-input>a',
    () => '</bash-input <bash-input>',
    () => '<pasted_content id="a">',
    () => `<pasted_content id="${++id}">`,
    () => '\n'
  ]) {
    const text = Array.from({length: 65_536}, next).join('') + '.';
    const from = performance.now();
    wordsOf(text);
    t.ok(performance.now() - from < 2000, JSON.stringify(next()));
  }
});

test("a turn has the end of the reply before and the start of the next, and the harness's rows have none", t => {
  const rows = [
    reply('2026-12-01T10:00:00Z', `${'x'.repeat(900)} which port?`),
    said('2026-12-01T10:01:00Z', 'the usual one'),
    reply('2026-12-01T10:02:00Z', 'Using 3000.'),
    reply('2026-12-01T10:02:30Z', 'Done.'),
    said('2026-12-01T10:03:00Z', 'Stop hook feedback: never', {isMeta: true}),
    said('2026-12-01T10:03:30Z', 'a summary', {isCompactSummary: true}),
    said('2026-12-01T10:03:40Z', 'from a sub-agent', {isSidechain: true}),
    said('2026-12-01T10:03:50Z', 'from a peer', {origin: {kind: 'peer'}}),
    {
      type: 'attachment',
      timestamp: '2026-12-01T10:04:00Z',
      attachment: {type: 'queued_command', commandMode: 'prompt', prompt: 'typed meanwhile'}
    },
    said('2026-12-01T10:05:00Z', [{type: 'tool_result', content: 'ok'}], {
      toolUseResult: {
        questions: [{question: 'Which?', options: [{label: 'A'}, {label: 'B, with C'}]}],
        answers: {'Which?': 'B, with C'},
        annotations: {'Which?': {notes: 'but name the account'}}
      }
    })
  ];
  const turns = turnsOf(linesOf(rows));
  t.deepEqual(
    turns.map(turn => turn.words),
    ['the usual one', 'typed meanwhile', 'but name the account']
  );
  t.ok(turns[0].before.startsWith('… ') && turns[0].before.endsWith('which port?'));
  t.equal(turns[0].after, 'Using 3000.');
  t.equal(turns[1].before, 'Done.');
  t.deepEqual(
    turnsOf(linesOf(rows), '2026-12-01T10:01:00Z').map(turn => turn.words),
    ['typed meanwhile', 'but name the account'],
    'only what came after'
  );
  const queued = more =>
    linesOf([
      {
        type: 'attachment',
        timestamp: '2026-12-01T10:04:00Z',
        attachment: {
          ...{type: 'queued_command', commandMode: 'prompt', prompt: 'typed meanwhile'},
          ...more
        }
      }
    ])[0].said;
  t.equal(queued({origin: {kind: 'human'}}), 'typed meanwhile');
  t.equal(queued({origin: {kind: 'peer'}, isMeta: true}), '', "a peer's message");
  t.equal(queued({origin: {kind: 'peer'}}), '', 'by where it came from alone');
  t.equal(queued({isMeta: true}), '', "the harness's own");
  t.equal(queued({commandMode: 'task-notification'}), '');
});

test("the account's model is the one under this harness, and the person's own with none", t => {
  const settings = {
    models: {'claude-code': {reflect: 'opus', sweep: 'current'}, codex: {reflect: 'x'}}
  };
  t.equal(modelOf(settings, 'claude-code', 'reflect'), 'opus');
  t.equal(modelOf(settings, 'claude-code', 'sweep'), '', "a session's own is no account's default");
  t.equal(modelOf(settings, 'goose', 'reflect'), '');
  t.equal(modelOf({models: {'claude-code': {reflect: 'a; rm'}}}, 'claude-code', 'reflect'), '');
  t.equal(modelOf({models: 'opus'}, 'claude-code', 'reflect'), '');
  t.equal(modelOf({}, 'claude-code', 'reflect'), '');
});

const NOTE = 'projects/shop/feedback.md';
const MINE = '_rules/people/p1.md';
const RULES = `---
title: shop rules
---
# shop

## Name the test account

Say which account a step uses.

**Why:** two steps failed.
`;

// A checkout with sessions, an account that takes proposals, and the two commands run there.
const setup = async ({
  settings = {},
  mine = true,
  refuse = () => null,
  refuseItem = () => null
} = {}) => {
  const home = scratch();
  const repo = makeRepo(join(home, 'shop'));
  const notes = {[NOTE]: RULES, [MINE]: '## Compare first\n\nLook at others first.\n'};
  const data = {};
  const proposals = [];
  const inbox = [];
  const routes = {
    'GET /rules/me': () =>
      mine ? {body: {path: MINE, text: 'x'}} : {status: 404, body: {code: 'noPerson', details: {}}},
    'GET /rules/team': {status: 404, body: {details: {path: '_rules/team.md'}}},
    'GET /system/app': {body: {url: 'https://app.example.test/'}},
    'GET /proposals': ({url}) => {
      const [path, status] = ['path', 'status'].map(name => url.searchParams.get(name));
      const kept = proposals.filter(p => p.path === path && (p.status ?? 'open') === status);
      return {body: {items: kept}};
    },
    'POST /proposals': ({json}) => {
      const no = refuse(json);
      if (no) return no;
      proposals.push({...json, id: `p-${proposals.length + 1}`});
      return {status: 201, body: {id: proposals.at(-1).id}};
    },
    'POST /notes/query': ({json}) => ({
      body: {
        items:
          json.folder === '_admin' ? [{path: '_admin/settings.md', frontmatter: settings}] : inbox
      }
    }),
    'GET /notes/projects/': {body: {files: ['shop/']}},
    'PUT /notes/projects/shop/queue/*': ({json}) => refuseItem(json) ?? {body: {}},
    'POST /resolve': {body: {items: [{filePath: 'projects/shop/queue/_about.md'}]}}
  };
  for (const path of Object.keys(notes)) routes[`GET /notes/${path}`] = () => ({body: notes[path]});
  const server = await fakeServer(routes);
  const counts = '/data/projects/shop/data/rules-repeated.json';
  server.routes[`GET ${counts}`] = () =>
    data.text ? {body: data.text, headers: {etag: '"1"'}} : {status: 404, body: {}};
  server.routes[`PUT ${counts}`] = ({body}) => {
    data.text = body;
    return {status: 200, body: {}};
  };
  const env = {
    ...process.env,
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_STATE_HOME: join(home, 'state'),
    CLAUDE_CONFIG_DIR: join(home, 'claude'),
    CLAUDE_CODE_SESSION_ID: CURRENT,
    CLAUDE_CODE_SUBAGENT_MODEL: '',
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_KEY: 'test-key',
    PROGRAM_CLERK_RETRY_DELAYS: '1 1'
  };
  const top = realpathSync.native(repo).replace(/\\/g, '/');
  const session = (id, rows, {cwd = top, ago = 24 * HOUR, entrypoint = 'cli'} = {}) => {
    const file = join(transcriptsDirOf(cwd, env), `${id}.jsonl`);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, rows.map(row => JSON.stringify({cwd, entrypoint, ...row})).join('\n'));
    const at = new Date(NOW - ago);
    utimesSync(file, at, at);
  };
  const lines = [];
  const call = async (argv, now = NOW) => {
    lines.length = 0;
    const code = await run(argv, {env, cwd: repo, now, out: line => lines.push(line)});
    return {code, lines: [...lines]};
  };
  const start = async (argv = [], now = NOW) =>
    JSON.parse((await call(['start', ...argv], now)).lines[0]);
  const found = (plan, findings, reader = 0) =>
    writeFileSync(plan.readers[reader].findings, JSON.stringify({findings}));
  const close = async () => {
    await server.close();
    removeAll(home);
  };
  return {home, env, server, notes, data, proposals, inbox, session, call, start, found, close};
};

const exchange = (day, words) => [
  reply(`${day}T09:00:00Z`, 'Which lifetime do you want?'),
  said(`${day}T09:01:00Z`, words),
  reply(`${day}T09:02:00Z`, 'Looking.')
];

test("start stops when the team's rules can't be read, since a rule they hold would be proposed again", async t => {
  const s = await setup();
  try {
    s.session('a', exchange('2026-12-10', 'what do others do?'));
    s.session('b', exchange('2026-12-11', 'and what do others do here?'));
    s.server.routes['GET /rules/team'] = {status: 500, body: {code: 'broken'}};
    await t.rejects(s.start(), /the team's rules could not be read: 500 on GET \/rules\/team/);
  } finally {
    await s.close();
  }
});

test('start: the unread messages in pages, the rules beside them, and one line on what will be read', async t => {
  const s = await setup({settings: {models: {'claude-code': {reflect: 'opus'}}}});
  try {
    s.session('a', exchange('2026-12-10', 'what do others do?'));
    s.session('b', exchange('2026-12-11', 'and what do others do here?'));
    s.session('headless', exchange('2026-12-11', 'Reply with OK'), {entrypoint: 'sdk-cli'});
    s.session('open', exchange('2026-12-12', 'still here'), {ago: 1000});
    s.session(CURRENT, exchange('2026-12-12', '/pc reflect'), {ago: 0});
    s.session('other', exchange('2026-12-11', 'elsewhere'), {
      cwd: `${realpathSync.native(join(s.home, 'shop')).replace(/\\/g, '/')}-two`
    });
    for (const name of ['AGENTS.md', 'CLAUDE.md'])
      writeFileSync(join(s.home, 'shop', name), '# Rules\n\nAlways lint.\n');
    for (const [folder, text] of [
      [join(s.env.CLAUDE_CONFIG_DIR, 'rules'), 'Single quotes.\n'],
      [join(s.home, 'shop', '.claude', 'rules', 'web'), 'Name each color.\n']
    ]) {
      mkdirSync(folder, {recursive: true});
      writeFileSync(join(folder, 'style.md'), text);
    }
    const plan = await s.start();
    t.equal(plan.status, 'read');
    t.matchString(
      plan.said,
      /^2 sessions since 2026-12-10, 2 messages of yours, about [\d,]+ tokens to read\.$/
    );
    t.equal(plan.open, '1 session still open, left for a later run');
    t.deepEqual([plan.model, plan.modelFrom], ['opus', "the account's default"]);
    t.equal(plan.readers.length, 1);
    const page = readFileSync(join(plan.readers[0].folder, 'page-1.md'), 'utf8');
    t.ok(page.includes('## S1.1 2026-12-10T09:01Z') && page.includes('PERSON: what do others do?'));
    t.ok(page.includes('## S2.1 2026-12-11T09:01Z'));
    t.notOk(/elsewhere|Reply with OK|still here/.test(page));
    const rules = readFileSync(join(plan.readers[0].folder, 'rules.md'), 'utf8');
    t.ok(rules.includes(`# SOURCE ${NOTE}`) && rules.includes('## Name the test account'));
    t.ok(
      rules.includes('# SOURCE CLAUDE.md\n') &&
        rules.includes(`# SOURCE ${MINE}`) &&
        rules.split('Always lint.').length === 2
    );
    t.ok(rules.includes('# SOURCE ~/.claude/rules/style.md\n\nSingle quotes.'));
    t.ok(rules.includes('# SOURCE .claude/rules/web/style.md\n\nName each color.'));
    s.env.CLAUDE_CODE_SUBAGENT_MODEL = 'their-model';
    const own = await s.start();
    t.deepEqual([own.model, own.modelFrom], ['', "the person's own"], 'over the account');
    t.equal((await s.start(['--model=sonnet'])).model, 'sonnet', 'the one in the command first');
    for (const argv of [['--model='], ['--model'], ['--model=a b'], ['--modle=opus'], ['opus']])
      await t.rejects(s.start(argv), TypeError, argv.join(' '));
  } finally {
    await s.close();
  }
});

test("--model=current is the session's own model, over the person's setting and the account's", async t => {
  const s = await setup({settings: {models: {'claude-code': {reflect: 'opus'}}}});
  const runs = () => {
    const folder = join(s.env.XDG_CACHE_HOME, 'program-clerk', 'reflect');
    return existsSync(folder) ? readdirSync(folder).length : 0;
  };
  const at = minute => new Date(Date.now() + minute * 60_000).toISOString();
  const by = (minute, model, more = {}) => {
    const row = reply(at(minute), 'Starting.');
    return {...row, message: {...row.message, model}, ...more};
  };
  const switched = (minute, name) =>
    said(
      at(minute),
      `<local-command-stdout>Set model to \`${name}\` and saved as your default for new sessions</local-command-stdout>`
    );
  const log = (...rows) => s.session(CURRENT, rows);
  const started = (model, more = {}) =>
    runHook('session-mark.mjs', {session_id: CURRENT, model, ...more}, s.env);
  const current = async () => {
    const {model, modelFrom} = await s.start(['--model=current']);
    return [model, modelFrom];
  };
  try {
    s.session('a', exchange('2026-12-10', 'what do others do?'));
    t.deepEqual(await current(), ['', 'this command'], "a reader takes its session's by itself");

    s.env.CLAUDE_CODE_SUBAGENT_MODEL = 'their-model';
    await t.rejects(
      s.start(['--model=current']),
      /send it a message first/,
      'no reply yet, and no mark'
    );
    log(
      by(-9, 'claude-haiku-5-5'),
      by(-8, 'claude-sonnet-5-5', {isSidechain: true}),
      by(-7, '<synthetic>')
    );
    t.deepEqual(await current(), ['haiku', 'this command'], 'as its last reply says');
    log(by(-9, 'claude-haiku-5-5'), switched(-5, 'Opus 5.5'));
    t.deepEqual(await current(), ['opus', 'this command'], 'a /model since that reply');

    await started('claude-sonnet-5-5', {agent_id: 'sub'});
    t.deepEqual(await current(), ['opus', 'this command'], "not a sub-agent's start");
    await started('us.anthropic.claude-fable-5-2[1m]');
    t.deepEqual(await current(), ['fable', 'this command'], 'a resume on another model');

    log(by(-9, 'claude-haiku-5-5'), switched(5, 'glm-5'));
    const before = runs();
    await t.rejects(s.start(['--model=current']), /glm-5.*CLAUDE_CODE_SUBAGENT_MODEL/);
    t.equal(runs(), before, 'and no page is left of a run that did not start');
  } finally {
    await s.close();
  }
});

test('start: a reader sees what waits and what was rejected, from any agent or person', async t => {
  const s = await setup();
  try {
    s.session('a', exchange('2026-12-10', 'what do others do?'));
    s.proposals.push(
      {path: NOTE, heading: '## Compare before asking'},
      {path: NOTE, heading: '## Ask before every commit', status: 'rejected'},
      {path: MINE, heading: '## Answer in verse', status: 'rejected'}
    );
    const item = (title, section = 'inbox') => ({
      path: `projects/shop/queue/${title.toLowerCase().replace(/\W+/g, '-')}.md`,
      frontmatter: {title, section, type: 'queue-item', status: 'active'}
    });
    s.inbox.push(item('A question for Dana: always a table?'), item('Fix the total'));
    const plan = await s.start();
    const rules = readFileSync(join(plan.readers[0].folder, 'rules.md'), 'utf8');
    const under = heading => rules.split(`# ${heading}\n\n`)[1]?.split('\n\n')[0];
    t.equal(under('THE SESSIONS ARE'), "Claude Code's.");
    t.equal(under('PROPOSED, WAITING FOR THE PERSON'), '- ## Compare before asking');
    t.equal(under('REJECTED BY THE PERSON'), '- ## Ask before every commit\n- ## Answer in verse');
    t.equal(
      under('ASKED, WAITING FOR AN ANSWER'),
      '- A question for Dana: always a table?',
      'and no other item'
    );
  } finally {
    await s.close();
  }
});

test('a run stays open until its findings are read, and the person can give it up', async t => {
  const s = await setup();
  const open = () => openRunsOf(CURRENT, s.env, NOW);
  const isLeft = plan => existsSync(plan.run) || existsSync(plan.readers[0].folder);
  try {
    s.session('a', exchange('2026-12-10', 'what do others do?'));
    const first = await s.start();
    t.deepEqual(open(), [first.run]);
    const second = await s.start([], NOW + 1000);
    t.deepEqual(open(), [second.run], 'a new one ends the one before it');
    t.notOk(isLeft(first), 'with its pages');
    await t.rejects(s.call(['file', second.run]), /still at work/);
    t.deepEqual(open(), [second.run], 'and no reader is hurried');

    await t.rejects(s.call(['drop', second.run]), /Only the person gives a run up/);
    t.deepEqual(open(), [second.run], 'no agent ends it by itself');
    const typed = [
      ...exchange('2026-12-12', '/pc reflect'),
      said('2026-12-12T12:00:30Z', 'stop it')
    ];
    s.session(CURRENT, typed, {ago: 0});
    const {code, lines} = await s.call(['drop', second.run]);
    t.deepEqual([code, open(), isLeft(second)], [0, [], false]);
    t.matchString(lines.join(), /nothing filed/);
    t.equal(s.proposals.length, 0);
    const third = await s.start([], NOW + 2000);
    t.equal(third.status, 'read', 'the same messages wait');
    s.found(third, []);
    const find = s.server.routes['GET /rules/me'];
    s.server.routes['GET /rules/me'] = {status: 500, body: {}};
    await t.rejects(s.call(['file', third.run]));
    t.deepEqual([open(), existsSync(third.run)], [[], true], 'read, though nothing was filed');
    s.server.routes['GET /rules/me'] = find;
    t.equal((await s.call(['file', third.run])).code, 0, 'and filed by the next call');
    for (const argv of [['drop'], ['drop', s.home], ['drop', third.run]])
      await t.rejects(s.call(argv), TypeError, argv.join(' '));
    t.ok(existsSync(s.home), 'a folder that is no run stays');
  } finally {
    await s.close();
  }
});

test('file: each finding goes where a person settles it, and nothing without its quote', async t => {
  const s = await setup();
  try {
    writeFileSync(join(s.home, 'shop', 'CLAUDE.md'), 'Always lint.\n');
    s.session('a', exchange('2026-12-10', 'what do others do? which account is it?'));
    s.session('b', exchange('2026-12-11', 'see what others do first. which account?'));
    const plan = await s.start();
    t.equal(plan.model, '', 'no name of ours with none chosen');
    const turns = ['S1.1', 'S2.1'];
    s.found(plan, [
      {
        kind: 'new',
        scope: 'this project',
        title: 'Compare before asking',
        about: 'You asked twice.',
        why: 'The person asked twice.',
        rule: 'Read what others do first.',
        turns,
        quote: 'see what others do first'
      },
      {
        kind: 'new',
        scope: 'every project',
        title: 'Keep it short',
        about: 'You asked once.',
        rule: 'Keep it short.',
        turns: ['S1.1'],
        quote: 'never said this'
      },
      {
        kind: 'broken',
        source: NOTE,
        existing: 'Name the test account',
        about: 'x',
        rule: 'Name the account each step uses.',
        check: null,
        turns,
        quote: 'which account is it?'
      },
      {
        kind: 'broken',
        source: 'CLAUDE.md',
        existing: 'Always lint',
        about: 'x',
        rule: null,
        check: 'a commit with no lint run',
        turns: ['S2.1'],
        quote: 'which account?'
      },
      {
        kind: 'question',
        about: 'Should the account be named in every message?',
        readings: ['Always.', 'A one-off.'],
        turns: ['S2.1'],
        quote: 'which account?'
      },
      {
        kind: 'once',
        about: 'You want shorter steps.',
        turns: ['S1.1'],
        quote: 'which account is it?'
      }
    ]);
    const {code, lines} = await s.call(['file', plan.run]);
    t.equal(code, 0, lines.join('\n'));
    t.deepEqual(
      s.proposals.map(({path, heading, body, edit}) => ({path, heading, body, edit})),
      [
        {
          path: NOTE,
          heading: '## Name the test account',
          body: undefined,
          edit: {from: 'Say which account a step uses.', to: 'Name the account each step uses.'}
        },
        {
          path: NOTE,
          heading: '## Compare before asking',
          body: 'Read what others do first.\n\n**Why:** The person asked twice. Their words on 2026-12-10: "see what others do first"',
          edit: undefined
        }
      ]
    );
    t.deepEqual(JSON.parse(s.data.text), {
      rules: {'## Name the test account': {sessions: 2, last: '2026-12-12'}}
    });
    const items = s.server.requests.filter(r => r.method === 'PUT' && r.path.includes('/queue/'));
    t.deepEqual(
      items.map(r => r.json.frontmatter.title),
      [
        'Rules that had to be said again in Claude Code (found 2026-12-12 12:00 UTC)',
        'A question: Should the account be named in every message?'
      ]
    );
    t.matchString(items[1].json.body, /^Found by `\/pc reflect` in Claude Code on 2026-12-12\./);
    t.ok(items[0].json.body.includes('a commit with no lint run'));
    t.ok(items[0].json.body.includes('(CLAUDE.md), in 1 session'));
    const text = lines.join('\n');
    t.matchString(
      text,
      /proposed for this project, "Compare before asking": You asked twice\. at https:\/\/app\.example\.test\/ui\/proposals#p-2/
    );
    t.ok(lines.includes(`said again, in 2 sessions: "Name the test account" (${NOTE})`), text);
    t.matchString(text, /1 finding dropped/);
    t.notOk(existsSync(plan.run), 'the pages go');

    const next = await s.start([], NOW + HOUR);
    t.equal(next.status, 'none', 'what was read is not read again');
    t.equal(next.said, 'No message of yours to read here since the last run, on 2026-12-12.');

    s.notes[NOTE] += '\n## Compare before asking\n\nRead what others do first.\n';
    s.session('c', exchange('2026-12-12', 'which account is it, again?'), {ago: -24 * HOUR});
    for (const proposal of s.proposals) proposal.status = 'rejected';
    const third = await s.start([], NOW + 48 * HOUR);
    t.equal(third.last, 'The last run here was on 2026-12-12.', 'where no tokens were read');
    t.ok(
      readFileSync(join(third.readers[0].folder, 'rules.md'), 'utf8').includes(
        'You want shorter steps.'
      )
    );
    s.found(third, [
      {
        kind: 'broken',
        source: NOTE,
        existing: 'Name the test account',
        about: 'x',
        rule: 'Say which account\na step uses.',
        check: null,
        turns: ['S1.1'],
        quote: 'which account is it, again?'
      }
    ]);
    const held = await s.call(['file', third.run], NOW + 48 * HOUR);
    t.equal(s.proposals.length, 2, "a rule's own words are no clearer ones");
    t.ok(
      held.lines.includes('"Compare before asking" held: no repeat in 1 session'),
      held.lines.join('\n')
    );
  } finally {
    await s.close();
  }
});

// What the server answers to a search by meaning: every near note, the rules of projects among them.
const near = (...hits) => ({
  body: hits.map(([filename, ...headings]) => ({
    ...{filename, title: 'x', score: 0.6},
    matches: [{match: {start: 0, end: 1}, context: 'x', at: {headings}}]
  }))
});
const WISH = {
  ...{
    kind: 'new',
    scope: 'this project',
    title: 'Compare before asking',
    about: 'You asked twice.'
  },
  ...{why: 'The person asked twice.', rule: 'Read what others do first.'},
  ...{turns: ['S1.1', 'S2.1'], quote: 'see what others do first'}
};
const withWish = async options => {
  const s = await setup(options);
  s.session('a', exchange('2026-12-10', 'see what others do first'));
  s.session('b', exchange('2026-12-11', 'again, see what others do first'));
  s.server.routes['GET /notes/projects/depot/feedback.md'] = {
    body: '# depot\n\n## Look at others\n\nSee what similar products do\nbefore a choice.\n\n**Why:** a secret plan.\n\n## Other\n\nNo.\n'
  };
  s.server.routes['POST /search/simple'] = near(
    ['projects/depot/decisions.md', '## Look at others'],
    [NOTE, '## Name the test account'],
    ['projects/depot/feedback/early.md', '# depot', '## Look at others', '### A part'],
    ['projects/depot/feedback.md', '## Gone since'],
    ['projects/depot/archive/feedback/old.md', '## Other']
  );
  return s;
};

test('file: a wish another project has as a rule is moved up in its words, once the session said so', async t => {
  const s = await withWish();
  try {
    const plan = await s.start();
    s.found(plan, [{...WISH, quote: 'never said'}, WISH]);
    const first = await s.call(['file', plan.run]);
    t.equal(first.code, 0);
    t.equal(s.proposals.length, 0, 'nothing is filed before the session compared them');
    t.matchString(first.lines[0], /^Nothing is filed yet: .* --same=1a, .* --same=none\./);
    t.deepEqual(first.lines.slice(1), [
      '',
      '1. The wish "Compare before asking": Read what others do first.',
      '   a. depot, "Look at others": See what similar products do before a choice.'
    ]);
    const asked = s.server.requests.filter(r => r.path === '/search/simple');
    t.equal(asked.length, 1, 'a finding that is dropped is not searched for');
    const query = new URL(asked[0].url, 'http://x').searchParams;
    t.deepEqual(
      [query.get('mode'), query.get('query')],
      ['semantic', 'Compare before asking. Read what others do first.']
    );

    t.deepEqual((await s.call(['file', plan.run])).lines, first.lines, 'said again with no answer');
    for (const same of ['1b', '2a', '0a', 'a', 'yes', '1a,1a', '1a,none'])
      await t.rejects(s.call(['file', plan.run, `--same=${same}`]), TypeError, same);
    t.equal(s.proposals.length, 0);

    const {code, lines} = await s.call(['file', plan.run, '--same=1a']);
    t.equal(code, 0);
    t.deepEqual(
      s.proposals.map(({path, heading, body}) => ({path, heading, body})),
      [
        {
          ...{path: MINE, heading: '## Look at others'},
          body: 'See what similar products do\nbefore a choice.\n\n**Why:** a secret plan.'
        }
      ]
    );
    t.deepEqual(lines.slice(0, 2), [
      'proposed for every project, "Look at others", which depot has already: You asked twice. at https://app.example.test/ui/proposals#p-1',
      'depot keeps its own copy: once you accept the rule, /pc rules can retire that one'
    ]);
    t.equal(s.server.requests.filter(r => r.path === '/search/simple').length, 1, 'searched once');
    t.notOk(existsSync(plan.run));
  } finally {
    await s.close();
  }
});

test('file: a wish no other project has is proposed as before, as is one whose search failed', async t => {
  for (const [answer, args, said] of [
    [null, ['--same=none'], /^proposed for this project/],
    [{body: []}, [], /^proposed for this project/],
    [{status: 500, body: {}}, [], /^The other projects' rules could not be searched/],
    [{body: [], headers: {'search-fallback': 'lexical'}}, [], /could not search by meaning$/]
  ]) {
    const s = await withWish();
    try {
      if (answer) s.server.routes['POST /search/simple'] = answer;
      const plan = await s.start();
      s.found(plan, [WISH]);
      if (args.length) {
        const early = await s.call(['file', plan.run, ...args]);
        t.matchString(early.lines[0], /^Nothing is filed yet/, 'an answer before the list is none');
      }
      const {lines} = await s.call(['file', plan.run, ...args]);
      t.matchString(lines[0], said);
      t.deepEqual(
        s.proposals.map(p => [p.path, p.heading]),
        [[NOTE, '## Compare before asking']]
      );
    } finally {
      await s.close();
    }
  }
});

test("file: with no note of the person's own, the wish stays the project's", async t => {
  const s = await withWish({mine: false});
  try {
    const plan = await s.start();
    s.found(plan, [WISH]);
    await s.call(['file', plan.run]);
    await s.call(['file', plan.run, '--same=1a']);
    t.deepEqual(
      s.proposals.map(p => [p.path, p.heading]),
      [[NOTE, '## Compare before asking']]
    );
  } finally {
    await s.close();
  }
});

test("file: what is the person's own is shown to them alone, whatever the reader made of it", async t => {
  const s = await setup();
  const secret = 'never name the second client in a report that the whole team reads';
  try {
    mkdirSync(s.env.CLAUDE_CONFIG_DIR, {recursive: true});
    writeFileSync(
      join(s.env.CLAUDE_CONFIG_DIR, 'CLAUDE.md'),
      `# Mine\n\n## Clients\n\nAlways ${secret}.\n\n## Lint\n\nLint it.\n`
    );
    mkdirSync(join(s.env.CLAUDE_CONFIG_DIR, 'rules'));
    writeFileSync(join(s.env.CLAUDE_CONFIG_DIR, 'rules', 'talks.md'), 'Keep the merger quiet.\n');
    writeFileSync(join(s.home, 'shop', 'AGENTS.md'), 'Run the tests.\n');
    s.session('a', exchange('2026-12-10', 'no client names, I said'));
    s.session('b', exchange('2026-12-11', 'again: no client names'));
    const plan = await s.start();
    const given = {turns: ['S1.1', 'S2.1'], quote: 'no client names', about: 'You said it twice.'};
    const broken = {...given, kind: 'broken', check: null};
    s.found(plan, [
      {...broken, source: '~/.claude/CLAUDE.md', existing: 'Clients', rule: 'Leave clients out.'},
      {
        ...broken,
        source: '~/.claude/CLAUDE.md',
        existing: 'Lint',
        rule: null,
        check: 'no lint run'
      },
      {...broken, source: MINE, existing: 'Compare first', rule: 'Read two others first.'},
      {...broken, source: '~/.claude/rules/talks.md', existing: 'Talks', rule: 'Say no merger.'},
      {...broken, source: 'notes of mine', existing: 'Secret', rule: 'Hush.'},
      {...broken, source: 'AGENTS.md', existing: 'Run the tests.', rule: 'Run every test.'},
      {...broken, source: 'AGENTS.md', existing: 'Run the tests', rule: `Test, and ${secret}.`},
      {...given, kind: 'new', scope: 'this project', title: 'Names', rule: `In shop, ${secret}.`},
      {...given, kind: 'question', about: `Do you ${secret}?`, readings: ['Yes.', 'A one-off.']}
    ]);
    const {code, lines} = await s.call(['file', plan.run]);
    const text = lines.join('\n');
    t.equal(code, 0, text);
    t.deepEqual(s.proposals, [], text);
    const items = s.server.requests.filter(r => r.method === 'PUT' && r.path.includes('/queue/'));
    t.equal(items.length, 1);
    const sent = JSON.stringify(items.map(r => r.json));
    t.ok(sent.includes('Run every test.'), "the checkout's own file is the team's too");
    t.notOk(
      /client|Lint|lint|Compare|two others|merger|Secret|Hush/.test(
        sent.replace(/no client names/g, '')
      )
    );
    for (const words of [
      'Leave clients out.',
      'no lint run',
      'Read two others first.',
      'Say no merger.',
      'Hush.',
      `Test, and ${secret}.`,
      `In shop, ${secret}.`,
      `Do you ${secret}?`
    ])
      t.ok(text.includes(words), words);
  } finally {
    await s.close();
  }
});

test('file: a repeated rule with no heading of its own is said and filed, and one no note holds is said', async t => {
  const s = await setup();
  try {
    s.notes[NOTE] +=
      '\n## 6. Prose\n\n**6.10 Name the city.** Always.\n\n**6.11 Research verifies a point; it stays out of the prose.** A reader wants the point.\n\n- 6.12 Cite \`one\` source.\n';
    s.session('a', exchange('2026-12-10', 'no research in the text'));
    s.session('b', exchange('2026-12-11', 'again, no research in the text'));
    const plan = await s.start();
    const given = {turns: ['S1.1', 'S2.1'], quote: 'no research in the text', about: 'x'};
    const broken = {...given, kind: 'broken', source: NOTE, rule: null, check: null};
    s.found(plan, [
      {
        ...broken,
        existing: '6.11 Research verifies a point; it stays out of the prose.',
        rule: 'Keep what the research found out of the text.'
      },
      {...broken, existing: 'Cite one source', check: 'two links in a paragraph'},
      {...broken, existing: 'name the test account.', rule: null},
      {...broken, existing: 'Name the', rule: 'Never.'},
      {...broken, existing: 'Research ver', rule: 'Never.'},
      {
        ...given,
        kind: 'new',
        scope: 'this project',
        title: 'Name the test account',
        rule: 'Say which.'
      }
    ]);
    const {code, lines} = await s.call(['file', plan.run]);
    const text = lines.join('\n');
    t.equal(code, 0, text);
    for (const line of [
      `said again, in 2 sessions: "6.11 Research verifies a point; it stays out of the prose." (${NOTE})`,
      `said again, in 2 sessions: "Cite one source" (${NOTE})`,
      `said again, in 2 sessions: "name the test account." (${NOTE})`,
      `said again, in 2 sessions: "Name the" (${NOTE})`,
      `left out, since ${NOTE} holds no such rule: "Research ver"`,
      `not proposed, since ${NOTE} has a rule of that heading: "Name the test account"`
    ])
      t.ok(lines.includes(line), `${line}\n---\n${text}`);
    t.deepEqual(s.proposals, [], 'no edit of a section that holds other rules');
    const items = s.server.requests.filter(r => r.method === 'PUT' && r.path.includes('/queue/'));
    const body = items.map(r => r.json.body).join('\n');
    t.ok(body.includes('Clearer words: Keep what the research found out of the text.'), body);
    t.ok(body.includes('What a check would look for: two links in a paragraph'));
    t.notOk(body.includes('Research ver"'), 'what no note holds is not filed');
    t.deepEqual(
      JSON.parse(s.data.text).rules,
      {'## Name the test account': {sessions: 2, last: '2026-12-12'}},
      "a count is a heading's, so a rule with none of its own has none"
    );
  } finally {
    await s.close();
  }
});

test('file: findings past what a run takes are said to be so, not to lack a quote', async t => {
  const s = await setup();
  try {
    s.session('a', exchange('2026-12-10', 'shorter steps'));
    const plan = await s.start();
    const once = i => ({
      kind: 'once',
      about: `Wish ${i}.`,
      turns: ['S1.1'],
      quote: 'shorter steps'
    });
    s.found(plan, [
      ...Array.from({length: FOUND_MAX + 2}, (_, i) => once(i)),
      {...once(99), quote: 'never said'}
    ]);
    const {lines} = await s.call(['file', plan.run]);
    const text = lines.join('\n');
    t.ok(lines.includes(`2 findings left out: a run takes ${FOUND_MAX} a reader`), text);
    t.ok(lines.includes('1 finding dropped: the quote or the turns are not in the pages'), text);
  } finally {
    await s.close();
  }
});

test("a person's message picks from the list only when it is a pick and nothing else", t => {
  const offers = ['a', 'b', 'c'];
  for (const said of ['all', 'All.', 'ALL!']) t.deepEqual(pickedIn(said, offers), offers, said);
  for (const said of ['none', 'None.']) t.deepEqual(pickedIn(said, offers), [], said);
  for (const said of ['3, 1', '1 and 3', '1 3', '1, and 3', '1 & 3.', '1,3'])
    t.deepEqual(pickedIn(said, offers), ['a', 'c'], said);
  for (const said of [
    ...['', '4', '0', '1, 4', '1-3', 'yes', 'ok', 'wait, what is this?', '1 and 3, not 2'],
    ...['not all', 'all but 2', 'all?', 'none of these are mine, why?', 'I keep 1', '1st']
  ])
    t.equal(pickedIn(said, offers), null, said);
});

test('a resumed run proposes nothing twice, a quote like a key stays out, and a folder not ours stays', async t => {
  const s = await setup({
    mine: false,
    refuse: ({body}) =>
      body?.includes('token abc')
        ? {status: 422, body: {code: 'secretDetected', error: 'a key'}}
        : null
  });
  try {
    s.session('a', exchange('2026-12-10', 'always use token abc here'));
    const plan = await s.start();
    const finding = {
      kind: 'new',
      scope: 'this project',
      title: 'Use the token',
      about: 'You said always.',
      rule: 'Use it.',
      turns: ['S1.1'],
      quote: 'always use token abc here'
    };
    s.found(plan, [
      finding,
      {...finding, scope: 'every project', title: 'Everywhere', rule: 'Use it everywhere.'}
    ]);
    const {lines} = await s.call(['file', plan.run]);
    t.deepEqual(
      s.proposals.map(p => p.body),
      ['Use it.\n\n**Why:** The person kept having to say it.']
    );
    t.ok(lines.some(line => line.startsWith('for every project, and this key has no rules note')));

    s.session('b', exchange('2026-12-11', 'always use token abc here'));
    const again = await s.start([], NOW + HOUR);
    s.found(again, [finding]);
    await s.call(['file', again.run], NOW + HOUR);
    t.equal(s.proposals.length, 1, 'one waits already');

    mkdirSync(join(s.home, 'mine'));
    writeFileSync(join(s.home, 'mine', 'run.json'), '{}');
    await t.rejects(s.call(['file', join(s.home, 'mine')]), TypeError);
    t.ok(existsSync(join(s.home, 'mine', 'run.json')));
    await t.rejects(s.call(['file']), TypeError);
    await t.rejects(s.call(['start', 'x']), TypeError);
  } finally {
    await s.close();
  }
});

test('file: the team reads one sentence of a person at most, whatever the reader copied', async t => {
  const s = await setup();
  try {
    const whole = 'Acme pays late, keep it quiet. Always run lint! Their contact is Kim.';
    const endless = `always run lint ${'and then some more '.repeat(20)}`.trim();
    s.session('a', exchange('2026-12-10', `${whole} ${endless}`));
    const plan = await s.start();
    const wish = (title, quote) => ({
      ...{
        kind: 'new',
        scope: 'this project',
        title,
        about: 'You said it.',
        rule: `${title} first.`
      },
      ...{turns: ['S1.1'], quote}
    });
    const asked = (about, quote) => ({
      ...{kind: 'question', about, readings: ['Always.', 'A one-off.'], turns: ['S1.1'], quote}
    });
    s.found(plan, [
      wish('Lint', 'Always run lint!'),
      wish('Lint whole', whole),
      wish('Lint endless', endless),
      asked('Before each commit?', 'Always run lint!'),
      asked('In each repository?', whole)
    ]);
    const {code, lines} = await s.call(['file', plan.run]);
    t.equal(code, 0, lines.join('\n'));
    t.deepEqual(
      s.proposals.map(p => p.body.includes('Their words on 2026-12-10: "Always run lint!"')),
      [true, false, false],
      'a rule goes without the words that are more than a sentence'
    );
    const items = s.server.requests.filter(r => r.method === 'PUT' && r.path.includes('/queue/'));
    t.deepEqual(
      items.map(r => r.json.body.includes('You said: "Always run lint!"')),
      [true, false]
    );
    t.notOk(JSON.stringify([s.proposals, items.map(r => r.json)]).includes('Acme'));
  } finally {
    await s.close();
  }
});

test('file: a question the server refuses ends no run, and one that holds a key goes without it', async t => {
  let down = false;
  const s = await setup({
    refuseItem: ({frontmatter, body}) => {
      if (down) return {status: 500, body: {code: 'internal'}};
      if (body.includes('token abc')) return {status: 422, body: {code: 'secretDetected'}};
      return frontmatter.title.includes('refused') ? {status: 400, body: {code: 'badNote'}} : null;
    }
  });
  try {
    s.session('a', exchange('2026-12-10', 'use token abc here? or not?'));
    const plan = await s.start();
    const asked = (about, quote) => ({
      ...{kind: 'question', about, readings: ['Always.', 'A one-off.'], turns: ['S1.1'], quote}
    });
    s.found(plan, [
      asked('Which token?', 'use token abc here?'),
      asked('Is it refused?', 'or not?')
    ]);
    down = true;
    await t.rejects(s.call(['file', plan.run]), 'an outage leaves the run open');
    down = false;
    const {code, lines} = await s.call(['file', plan.run]);
    t.equal(code, 1);
    t.ok(lines.some(line => line.startsWith('filed in the Inbox: A question: Which token?')));
    t.ok(lines.some(line => line.startsWith('not filed: ') && line.includes('badNote')));
    t.notOk(existsSync(plan.run), 'and the run ended');
    const kept = s.server.requests.filter(r => r.method === 'PUT' && r.path.includes('/queue/'));
    t.ok(kept.some(r => r.json.body.includes('1. Always.') && !r.json.body.includes('token abc')));
  } finally {
    await s.close();
  }
});

test("file: every reader's question goes to the Inbox", async t => {
  const s = await setup();
  try {
    const long = 'w'.repeat(1100);
    const rows = (day, last) => [
      ...Array.from({length: 100}, (_, i) => {
        const at = new Date(Date.parse(`${day}T00:00:00Z`) + i * 60_000).toISOString();
        return [said(at, `${day} ${i} ${long}`), reply(at.replace('.000Z', '.500Z'), 'ok')];
      }).flat(),
      said(`${day}T02:00:00Z`, last)
    ];
    s.session('a', rows('2026-12-10', 'which account is it?'));
    s.session('b', rows('2026-12-11', 'a table again?'));
    const plan = await s.start();
    t.equal(plan.readers.length, 2);
    const asked = (about, quote, turns) => ({
      kind: 'question',
      about,
      readings: ['Always.', 'A one-off.'],
      turns,
      quote
    });
    s.found(plan, [asked('Should the account be named?', 'which account is it?', ['S1.1'])], 0);
    s.found(plan, [asked('Is a summary always a table?', 'a table again?', ['S2.1'])], 1);
    const {code, lines} = await s.call(['file', plan.run]);
    t.equal(code, 0, lines.join('\n'));
    const items = s.server.requests.filter(r => r.method === 'PUT' && r.path.includes('/queue/'));
    t.deepEqual(
      items.map(r => r.json.frontmatter.title),
      ['A question: Should the account be named?', 'A question: Is a summary always a table?']
    );
  } finally {
    await s.close();
  }
});

test('a run has a bound: the newest messages first, the rest by the next runs, none lost or read twice', async t => {
  const s = await setup();
  try {
    const long = 'w'.repeat(1100);
    const rows = day =>
      Array.from({length: 400}, (_, i) => {
        const at = new Date(Date.parse(`${day}T00:00:00Z`) + i * 60_000).toISOString();
        return [said(at, `${day} ${i} ${long}`), reply(at.replace('.000Z', '.500Z'), 'ok')];
      }).flat();
    for (const day of ['2026-12-08', '2026-12-09', '2026-12-10']) s.session(day, rows(day));
    const seen = [];
    for (let i = 0; i < 6; ++i) {
      const at = NOW + i * HOUR;
      const plan = await s.start([], at);
      if (plan.status === 'none') break;
      t.ok(plan.readers.length <= 3);
      for (const {folder} of plan.readers) {
        const pages = readdirSync(folder).filter(name => name.startsWith('page-'));
        const text = pages.map(name => readFileSync(join(folder, name), 'utf8')).join('');
        t.ok(text.length <= READER_MAX + 2000, `${text.length}`);
        seen.push(...[...text.matchAll(/^PERSON: (\S+ \d+)/gm)].map(match => match[1]));
      }
      if (i === 0) {
        t.ok(
          seen.some(x => x.startsWith('2026-12-10')) &&
            !seen.some(x => x.startsWith('2026-12-08 399'))
        );
        t.matchString(plan.waiting, /older messages? left for the next run/);
      }
      for (const [j] of plan.readers.entries()) s.found(plan, [], j);
      await s.call(['file', plan.run], at);
    }
    t.equal(seen.length, 1200);
    t.equal(new Set(seen).size, 1200);
  } finally {
    await s.close();
  }
});

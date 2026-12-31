// Antigravity CLI's sessions, read for `/pc reflect`. The rows are cut from CLI 1.5.30's, on a stand-in
// model.

import {existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {modelFor} from '../plugins/program-clerk/scripts/lib/agents-model.mjs';
import {callerOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {run} from '../plugins/program-clerk/scripts/lib/reflect.mjs';
import {reflectNotice} from '../plugins/program-clerk/scripts/lib/reflect-notice.mjs';
import {
  linesOf,
  sessions as agy
} from '../plugins/program-clerk/scripts/lib/sessions/antigravity.mjs';
import {READ_NAMES, readerOf} from '../plugins/program-clerk/scripts/lib/sessions/index.mjs';
import {turnsOf, unreadSessions} from '../plugins/program-clerk/scripts/lib/turns.mjs';
import {fakeServer, fileAfterAnswer, makeRepo, removeAll, scratch} from './helpers.mjs';

const ids = [...'123456789'].map(c => `154d393b-0176-49cf-8f40-a4755264950${c}`);
const [ROOT] = ids;
const AGENT = 'a84e8de8-a206-4143-be54-6ea7b96af97d';
const STAND_IN = 'gemini-api://generativelanguage.googleapis.com/v1beta/models/stand-in';

const at = time => `2026-12-10T${time}Z`;
const ms = (time, more = 96) => Date.parse(at(time)) + more;
const given = (time, text, more = '') => ({
  source: 'USER_EXPLICIT',
  type: 'USER_INPUT',
  status: 'DONE',
  created_at: at(time),
  content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: ${at(time)}.${more}\n</ADDITIONAL_METADATA>`
});
const replied = (time, content, more = {}) => ({
  source: 'MODEL',
  type: 'PLANNER_RESPONSE',
  status: 'DONE',
  created_at: at(time),
  model: STAND_IN,
  input_tokens: 1,
  cache_read_tokens: 0,
  output_tokens: 1,
  content,
  ...more
});
const result = (time, content) => ({
  source: 'MODEL',
  type: 'GENERIC',
  status: 'DONE',
  created_at: at(time),
  content: `Created At: ${at(time)}\nCompleted At: ${at(time)}\n${content}`
});
const system = (time, content) => ({
  source: 'SYSTEM',
  type: 'SYSTEM_MESSAGE',
  status: 'DONE',
  created_at: at(time),
  content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n${content}\n</SYSTEM_MESSAGE>`
});

const homeOf = () => {
  const home = scratch();
  const top = realpathSync.native(makeRepo(join(home, 'shop'))).replace(/\\/g, '/');
  const env = {
    ...process.env,
    CLAUDE_CODE_SESSION_ID: '',
    HOME: home,
    USERPROFILE: home,
    ANTIGRAVITY_CONVERSATION_ID: ROOT,
    ANTIGRAVITY_ROOT_CONVERSATION_ID: ROOT,
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_STATE_HOME: join(home, 'state'),
    PROGRAM_CLERK_RETRY_DELAYS: '1 1'
  };
  const cli = join(home, '.gemini', 'antigravity-cli');
  mkdirSync(cli, {recursive: true});
  const lines = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  const put = (id, rows) => {
    const logs = join(cli, 'brain', id, '.system_generated', 'logs');
    mkdirSync(logs, {recursive: true});
    writeFileSync(join(logs, 'transcript_full.jsonl'), lines(rows));
  };
  const history = [];
  /** A message typed in the terminal: in its history, and as the log's row. */
  const typed = (id, time, text, {workspace = top, ...more} = {}) => {
    const entry = {display: text, timestamp: ms(time), workspace};
    if (!history.some(({conversationId}) => conversationId === id)) history.push(entry);
    history.push({...entry, conversationId: id, ...more});
    writeFileSync(join(cli, 'history.jsonl'), lines(history));
    return given(time, text);
  };
  return {home, top, env, cli, put, typed};
};

test("Antigravity: a row is the person's when they sent something since the one before it", t => {
  const wordsOf = (rows, sent) =>
    turnsOf(linesOf(rows, sent)).map(turn => [turn.before, turn.words]);
  t.deepEqual(
    wordsOf(
      [
        given('09:01:00', 'compare first'),
        replied('09:01:00', '', {tool_calls: [{name: 'run_command'}]}),
        result('09:01:01', 'Command output:\nslept'),
        replied('09:01:06', 'Which port?'),
        given('09:01:06', 'the usual one\nand name the account'),
        system('09:01:07', '[Message] sender=system content=Subagent x has gone idle.'),
        replied('09:01:08', 'Done.'),
        given('09:02:00', 'see @[README.md]'),
        given('09:03:00', '/program-clerk:pc reflect', '\n\n<SKILL>Read the pages.</SKILL>'),
        given('09:04:00', 'a tag, </USER_REQUEST>, in the text')
      ],
      [
        ms('09:01:00'),
        // two, sent while it worked
        ms('09:01:02'),
        ms('09:01:04'),
        ms('09:02:00', 999),
        ms('09:03:00'),
        ms('09:04:00', 0)
      ]
    ),
    [
      ['', 'compare first'],
      ['Which port?', 'the usual one and name the account'],
      ['Done.', 'see @[README.md]'],
      ['Done.', '/program-clerk:pc reflect'],
      ['Done.', 'a tag, </USER_REQUEST>, in the text']
    ]
  );
  t.deepEqual(
    wordsOf(
      [
        given('09:01:00', 'typed'),
        given('09:01:06', 'by a program, with --continue'),
        given('09:02:00', 'typed again')
      ],
      [ms('09:01:00'), ms('09:02:00')]
    ),
    [
      ['', 'typed'],
      ['', 'typed again']
    ],
    'one conversation holds runs of both kinds'
  );
});

test("Antigravity: the checkout's sessions, with what was typed in it alone", t => {
  const {home, top, env, put, typed} = homeOf();
  const now = Date.now() + 3600_000;
  const read = () => unreadSessions({reader: agy, tops: [top], read: {}, current: ROOT, env, now});
  t.deepEqual(read(), {sessions: [], kept: [], open: 0, compressed: 0}, 'no history');
  put(ROOT, [typed(ROOT, '09:00:00', '/pc reflect')]);
  put(ids[1], [typed(ids[1], '09:01:00', 'compare first'), replied('09:01:01', 'ok')]);
  put(ids[2], [typed(ids[2], '09:02:00', 'in a folder', {workspace: `${top}/lib`})]);
  put(ids[3], [typed(ids[3], '09:03:00', 'elsewhere', {workspace: `${top}-two`})]);
  put(ids[4], [given('09:04:00', 'by a program')]);
  // the CLI's own commands and the shell's leave no row
  typed(ids[5], '09:05:00', '/clear', {type: 'slash_command'});
  typed(ids[5], '09:05:01', 'export KEY=a', {type: 'shell'});
  put(ids[5], [given('09:05:02', 'by a program, continued')]);
  put(ids[6], [
    typed(ids[6], '09:06:00', 'begun elsewhere', {workspace: home}),
    typed(ids[6], '09:07:00', 'and gone on here')
  ]);
  put(AGENT, [system('09:08:00', `[Message] sender=${ROOT} content=Read the pages.`)]);
  typed(ids[7], '09:09:00', 'its log is gone');
  const found = read();
  t.deepEqual(
    found.sessions.map(({id, turns}) => [id, ...turns.map(turn => turn.words)]),
    [
      [ids[1], 'compare first'],
      [ids[2], 'in a folder'],
      [ids[6], 'and gone on here']
    ]
  );
  t.equal(found.sessions[0].turns[0].at, '2026-12-10T09:01:00.000Z');
  t.deepEqual(
    unreadSessions({
      reader: agy,
      tops: [top],
      read: {[ids[1]]: '2026-12-10T09:01:00.000Z'},
      current: ROOT,
      env,
      now
    }).sessions.map(({id}) => id),
    [ids[2], ids[6]],
    'what a run read stays read'
  );
  removeAll(home);
});

test('Antigravity: what a run cost, by who spent it, and the model a session runs on', t => {
  const {home, env, put} = homeOf();
  t.equal(agy.lastModelOf(env), null, 'no session, no model');
  t.equal(agy.usageSince(at('09:00:00'), env), null);
  const started = (time, id) =>
    result(
      time,
      `Created the following subagent:\n{\n  "conversationId":  "${id}",\n  "workspaceUris":  []\n}`
    );
  const spent = (time, [input_tokens, cache_read_tokens, output_tokens], model = STAND_IN) =>
    replied(time, 'ok', {model, input_tokens, cache_read_tokens, output_tokens});
  const flash = 'gemini-3.8-flash-medium';
  const [, SECOND, EARLIER] = ids;
  put(ROOT, [
    spent('09:01:00', [900, 0, 9]),
    started('09:01:01', EARLIER),
    spent('10:00:01', [40, 60, 5]),
    started('10:00:02', AGENT),
    started('10:00:02', SECOND),
    result('10:00:03', `Command output:\n{\\"conversationId\\": \\"${ids[5]}\\"}`)
  ]);
  put(EARLIER, [spent('09:01:02', [7, 7, 7], flash)]);
  put(AGENT, [spent('10:00:03', [40, 10, 4], flash), spent('10:00:05', [20, 50, 2], flash)]);
  // an agent it started says so in its own log
  put(SECOND, [spent('10:00:04', [5, 0, 1], flash), started('10:00:05', ids[4])]);
  put(ids[4], [spent('10:00:06', [3, 0, 1], flash)]);
  const zero = {cacheWrite: 0};
  t.deepEqual(agy.usageSince('2026-12-10T10:00:00.500Z', env), [
    {who: 'session', model: 'stand-in', calls: 1, input: 100, ...zero, cacheRead: 60, output: 5},
    {
      who: 'agents',
      model: flash,
      calls: 4,
      input: 128,
      ...zero,
      cacheRead: 60,
      output: 8,
      agents: 3
    }
  ]);
  const last = {model: 'stand-in', at: at('10:00:01')};
  t.deepEqual(agy.lastModelOf(env), last);
  t.deepEqual(
    agy.lastModelOf({...env, ANTIGRAVITY_CONVERSATION_ID: AGENT}),
    last,
    "in an agent's shell, the session's"
  );
  removeAll(home);
});

test("Antigravity: the tier in the command, then the account's", async t => {
  const {home, env, put} = homeOf();
  const items = [
    {path: '_admin/settings.md', frontmatter: {models: {antigravity: {reflect: 'flash_lite'}}}}
  ];
  const ask = async () => ({status: 200, text: JSON.stringify({items})});
  const harness = callerOf([], env);
  const named = (name, inherits = true) =>
    modelFor(ask, {harness, job: 'reflect', named: name, env, inherits});
  put(ROOT, [replied('09:00:00', 'ok')]);
  t.equal(harness.name, 'antigravity');
  t.deepEqual(await named(), {model: 'flash_lite', from: 'account'});
  t.deepEqual(await named('pro'), {model: 'pro', from: 'command'});
  t.deepEqual(await named('current'), {model: '', from: 'command'}, 'its agents inherit it');
  t.equal((await named('current', false)).model, 'inherit', 'or are told to');
  removeAll(home);
});

test('Antigravity: in its App or its IDE, the command says whose sessions it reads', async t => {
  const {home, top, env, put, typed} = homeOf();
  put(ids[1], [typed(ids[1], '09:01:00', 'typed in the CLI')]);
  put(ids[2], [typed(ids[2], '09:02:00', 'and again')]);
  const harness = callerOf([], env);
  const notice = () =>
    reflectNotice({
      harness,
      tops: [top],
      project: 'shop',
      hasRules: async () => true,
      env,
      now: Date.now() + 3600_000
    });
  t.equal(readerOf(harness, env), null);
  t.equal(await notice(), null, '/pickup names no command that would not read it');
  const lines = [];
  await run(['start'], {env, cwd: top, out: line => lines.push(line)});
  t.deepEqual(JSON.parse(lines[0]), {
    status: 'none',
    said: `It reads the sessions of ${new Intl.ListFormat('en').format(READ_NAMES)} alone: run it in one of them.`
  });
  put(ROOT, [replied('09:00:00', 'ok')]);
  t.equal(readerOf(harness, env), agy, 'in the CLI');
  t.matchString((await notice())?.text ?? '', /^`\/program-clerk:pc reflect` reads/);
  removeAll(home);
});

test('/pc reflect in Antigravity: its sessions and rules, its pages in the temp folder, no words for the team', async t => {
  const {home, top, env, put, typed} = homeOf();
  const filed = [];
  const server = await fakeServer({
    'GET /system/app': {body: {url: 'https://app.example.test/'}},
    'GET /rules/me': {status: 404, body: {details: {path: '_rules/people/p1.md'}}},
    'GET /rules/team': {status: 404, body: {details: {path: '_rules/team.md'}}},
    'GET /notes/projects/shop/feedback.md': {body: '## Name the account\n\nSay which.\n'},
    'GET /proposals': {body: {items: []}},
    'POST /proposals': ({json}) => {
      filed.push(json);
      return {status: 201, body: {id: 'p-1'}};
    },
    'POST /notes/query': {body: {items: []}},
    'GET /notes/projects/': {body: {files: ['shop/']}}
  });
  Object.assign(env, {PROGRAM_CLERK_URL: server.base, PROGRAM_CLERK_KEY: 'test-key'});
  const lines = [];
  const out = line => lines.push(line);
  const now = Date.now() + 3600_000;
  const write = (file, text) => {
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, text);
  };
  try {
    const quote = 'From: a customer. My order is late.';
    put(ROOT, [typed(ROOT, '10:00:00', '/pc reflect')]);
    put(ids[1], [
      typed(ids[1], '09:01:00', 'hello'),
      replied('09:01:30', 'Which port?'),
      typed(ids[1], '09:02:00', `${quote} what do others do?`)
    ]);
    const gemini = join(home, '.gemini');
    write(join(gemini, 'GEMINI.md'), 'Mine, everywhere.\n');
    write(join(gemini, 'config', 'AGENTS.md'), 'Mine too.\n');
    write(join(gemini, 'config', 'rules', 'go.md'), '---\ntrigger: always_on\n---\nUse Go.\n');
    write(join(top, 'AGENTS.md'), 'Always lint.\n');
    write(join(top, 'GEMINI.md'), 'Always lint.\n');
    write(join(top, '.agents', 'rules', 'b.md'), '---\ntrigger: always_on\n---\nTabs.\n');
    write(join(top, '.agents', 'rules', 'deep', 'c.md'), 'Never loaded.\n');

    await run(['start'], {env, cwd: top, now, out});
    const plan = JSON.parse(lines[0]);
    t.deepEqual([plan.status, plan.readers?.length, plan.model], ['read', 1, '']);
    const [{folder, findings: into}] = plan.readers;
    const found = dirname(into);
    t.deepEqual(
      [dirname(folder), dirname(found)],
      [tmpdir(), tmpdir()],
      'outside it, Antigravity asks the person about each page'
    );
    t.ok(readFileSync(join(folder, 'page-1.md'), 'utf8').includes('what do others do?'));
    const rules = readFileSync(join(folder, 'rules.md'), 'utf8');
    t.ok(rules.startsWith("# THE SESSIONS ARE\n\nAntigravity CLI's."));
    t.deepEqual(
      [...rules.matchAll(/^# SOURCE (.+)$/gm)].map(match => match[1]),
      [
        'projects/shop/feedback.md',
        '_rules/people/p1.md',
        '~/.gemini/GEMINI.md',
        '~/.gemini/config/AGENTS.md',
        '~/.gemini/config/rules/go.md',
        'AGENTS.md',
        '.agents/rules/b.md'
      ]
    );

    const finding = {
      kind: 'new',
      turns: ['S1.2'],
      quote,
      scope: 'this project',
      title: 'Compare first',
      rule: 'Look at what others do first.',
      why: 'They asked for it.',
      about: 'you asked what others do'
    };
    writeFileSync(into, JSON.stringify({findings: [finding]}));
    const answers = [given('10:00:00', '/pc reflect')];
    const list = await fileAfterAnswer(t, {
      file: () => run(['file', plan.run], {env, cwd: top, now: Date.parse(at('10:01:00')), out}),
      answer: text => {
        answers.push(typed(ROOT, `10:0${answers.length + 4}:00`, text));
        put(ROOT, answers);
      },
      ...{sent: filed, lines}
    });
    t.deepEqual(
      [plan.run, folder, found].map(dir => existsSync(dir)),
      [false, false, false],
      'every folder goes'
    );
    t.equal(filed[0]?.body, 'Look at what others do first.\n\n**Why:** They asked for it.');
    t.notOk(JSON.stringify(filed).includes('My order is late'), 'none of it for the team to read');
    t.ok(
      list.includes(quote) && list.includes('Look at what others do first.'),
      'the person sees it'
    );
  } finally {
    await server.close();
    removeAll(home);
  }
});

// Copilot CLI's sessions, read for `/pc reflect` and `/sweep`. The rows are cut from Copilot CLI
// 1.0.125's, but for a long log's second file, whose rows follow their published types.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {modelFor} from '../plugins/program-clerk/scripts/lib/agents-model.mjs';
import {callerOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {run} from '../plugins/program-clerk/scripts/lib/reflect.mjs';
import {reflectNotice} from '../plugins/program-clerk/scripts/lib/reflect-notice.mjs';
import {agentFolder, dropAgentFolder} from '../plugins/program-clerk/scripts/lib/sandbox.mjs';
import {linesOf} from '../plugins/program-clerk/scripts/lib/sessions/copilot.mjs';
import {READ_NAMES, readerOf} from '../plugins/program-clerk/scripts/lib/sessions/index.mjs';
import {run as sweep} from '../plugins/program-clerk/scripts/lib/sweep.mjs';
import {turnsOf, unreadSessions} from '../plugins/program-clerk/scripts/lib/turns.mjs';
import {fakeServer, fileAfterAnswer, makeRepo, removeAll, scratch} from './helpers.mjs';

const ids = [...'123456789'].map(c => `3fd71e17-8c51-49f0-b7f6-00000000000${c}`);
const [ROOT] = ids;
const AGENT = '7dfff7d3-e766-4d97-acf6-85891c730c98';
const DAY = 864e5;
const CREATED = '2026-12-10T09:00:00.000Z';

const row = (timestamp, type, data, more = {}) => ({type, data, id: timestamp, timestamp, ...more});
const at = time => `2026-12-10T${time}.000Z`;
// From the terminal, a message has the id of the person's turn.
const typed = (time, content) =>
  row(at(time), 'user.message', {content, clientTurnId: `c-${time}`, delivery: 'idle'});
const sent = (time, content, more = {}) =>
  row(at(time), 'user.message', {content, delivery: 'idle', ...more});
const replied = (time, content, more) => row(at(time), 'assistant.message', {content}, more);
const resumed = time => row(at(time), 'session.resume', {});
const prompt = (time, more = '') =>
  row(at(time), 'system.message', {content: `You are the GitHub Copilot CLI. ${more}`});
const headless = time =>
  prompt(time, 'You are running in non-interactive mode and have no way to communicate.');
const onModel = (time, newModel, more) =>
  row(at(time), 'session.model_change', {source: 'startup', newModel}, more);
const spent = (time, owner, sequence, model, [input, cached, output], more) =>
  row(
    at(time),
    'session.usage_record',
    {
      usage: {
        accounting: {sourceSessionId: owner, sequence},
        model,
        inputTokens: input,
        outputTokens: output,
        cacheReadTokens: cached,
        cacheWriteTokens: 0
      }
    },
    more
  );

const copilot = readerOf({name: 'copilot'});
const homeOf = () => {
  const home = scratch();
  const top = realpathSync.native(makeRepo(join(home, 'shop'))).replace(/\\/g, '/');
  const env = {
    ...process.env,
    CLAUDE_CODE_SESSION_ID: '',
    COPILOT_HOME: join(home, 'copilot'),
    COPILOT_AGENT_SESSION_ID: ROOT,
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_STATE_HOME: join(home, 'state'),
    PROGRAM_CLERK_RETRY_DELAYS: '1 1'
  };
  const put = (id, rows, {cwd = top, created = CREATED, name = 'events.jsonl'} = {}) => {
    const folder = join(env.COPILOT_HOME, 'session-state', id);
    mkdirSync(folder, {recursive: true});
    writeFileSync(join(folder, name), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    writeFileSync(
      join(folder, 'workspace.yaml'),
      `id: ${id}\ncwd: ${cwd}\nclient_name: github/cli\ncreated_at: ${created}\n`
    );
    return join(folder, 'events.jsonl');
  };
  return {home, top, env, put};
};

const wordsOf = rows => turnsOf(linesOf(rows)).map(({before, words}) => [before, words]);

test("Copilot: a person is heard in their own messages, and no agent's, skill's, or program's", t => {
  const agent = {agentId: AGENT};
  t.deepEqual(
    wordsOf([
      typed('09:01:00', 'compare first'),
      prompt('09:01:01'),
      replied('09:01:02', ''),
      sent('09:01:03', 'Read the pages.', {source: `agent-${ROOT}`}),
      {...sent('09:01:04', 'Read the pages.'), ...agent},
      {...headless('09:01:04'), ...agent},
      replied('09:01:05', 'I read them.', agent),
      sent('09:01:06', 'and name the account', {delivery: 'steering'}),
      replied('09:01:07', 'Which port?'),
      sent('09:01:08', "A skill's text.", {source: 'skill-pc'}),
      sent('09:01:09', 'Continue.', {isAutopilotContinuation: true}),
      row(at('09:01:10'), 'tool.user_requested', {arguments: {command: 'export KEY=a'}}),
      sent('09:01:11', 'the usual one', {delivery: 'queued'}),
      typed('09:02:00', '/program-clerk:pc reflect')
    ]),
    [
      ['', 'compare first'],
      ['', 'and name the account'],
      ['Which port?', 'the usual one'],
      ['Which port?', '/program-clerk:pc reflect']
    ]
  );
  t.deepEqual(
    wordsOf([
      sent('09:01:00', 'by a program'),
      headless('09:01:01'),
      sent('09:01:02', 'and more of it', {delivery: 'steering'}),
      resumed('10:00:00'),
      typed('10:01:00', 'by the person'),
      prompt('10:01:01'),
      resumed('11:00:00'),
      sent('11:01:00', 'by a program again'),
      headless('11:01:01')
    ]),
    [['', 'by the person']],
    'one log holds runs of both kinds'
  );
  for (const [rows, what] of [
    [[sent('09:01:00', 'x'), prompt('09:01:01', 'Nobody is here.')], 'no id'],
    [[typed('09:01:00', 'x'), headless('09:01:01')], "the prompt's word against an id"]
  ])
    t.deepEqual(wordsOf(rows), [], what);
});

test("Copilot: the checkout's sessions, a fork's and a long log's own words, each once", t => {
  const {home, top, env, put} = homeOf();
  const words = [typed('09:01:00', 'compare first')];
  put(ids[1], words);
  put(ids[2], [typed('09:02:00', 'in a folder')], {cwd: `${top}/lib`});
  put(ids[3], [typed('09:03:00', 'elsewhere')], {cwd: `${top}-two`});
  put(ids[4], [sent('09:04:00', 'by a program'), headless('09:04:01')]);
  put(
    ids[5],
    [
      ...words,
      typed('09:30:00', 'said in the parent since the last run'),
      row('2026-12-10T10:00:00.001Z', 'session.info', {infoType: 'fork', message: 'Forked'}),
      resumed('10:00:01'),
      typed('10:01:00', 'said in the fork')
    ],
    {created: '2026-12-10T10:00:00.000Z'}
  );
  put(ids[6], [typed('09:05:00', 'before the log went on')], {name: 'events.1.jsonl'});
  put(ids[6], [
    row(at('09:06:00'), 'session.journal_link', {previousFile: 'events.1.jsonl', version: 1}),
    {...typed('09:05:00', 'a copy of it, shortened'), checkpoint: true},
    typed('09:07:00', 'and after')
  ]);
  put(ids[7], [typed('09:08:00', 'in quotes')], {cwd: `'${top}'`});
  put(ids[8], [typed('09:09:00', 'in double ones')], {cwd: JSON.stringify(top)});
  mkdirSync(join(env.COPILOT_HOME, 'session-state', 'no-log'));
  const found = unreadSessions({
    reader: copilot,
    tops: [top],
    read: {},
    current: ROOT,
    env,
    now: Date.now() + 3600_000
  });
  t.deepEqual(
    found.sessions.map(({id, turns}) => [id, ...turns.map(turn => turn.words)]).toSorted(),
    [
      [ids[1], 'compare first'],
      [ids[2], 'in a folder'],
      [ids[5], 'said in the fork'],
      [ids[6], 'before the log went on', 'and after'],
      [ids[7], 'in quotes'],
      [ids[8], 'in double ones']
    ]
  );
  t.equal(found.kept.includes('no-log'), false);
  const atOnce = unreadSessions({reader: copilot, tops: [top], read: {}, current: ROOT, env});
  t.deepEqual(
    [atOnce.sessions.length, atOnce.open],
    [0, found.sessions.length],
    "still open, a program's not counted"
  );
  t.deepEqual(
    copilot
      .sessionsFor([top], env)
      .filter(session => copilot.isPersons(session, [top]))
      .map(({id}) => id)
      .toSorted(),
    [ids[1], ids[2], ids[5], ids[6], ids[7], ids[8]],
    'by its first lines alone'
  );
  t.deepEqual(copilot.sessionsFor([top], {COPILOT_HOME: join(home, 'none')}), []);
  removeAll(home);
});

test('Copilot: what a run cost, by who spent it, and the model a session runs on', t => {
  const {home, env, put} = homeOf();
  t.equal(copilot.lastModelOf(env), null, 'no session, no model');
  t.equal(copilot.usageSince(CREATED, env), null);
  const child = 'e5a9834a-c332-45fe-adb3-f300e82482af';
  const agent = {agentId: AGENT};
  put(ROOT, [
    onModel('09:00:00', 'stub/gpt-5.6-terra'),
    spent('09:01:00', ROOT, 1, 'gpt-5.6-terra', [900, 0, 9]),
    spent('10:00:01', ROOT, 2, 'gpt-5.6-terra', [100, 60, 5]),
    onModel('10:00:02', 'stub/gpt-5.6-luna', agent),
    spent('10:00:03', child, 1, 'gpt-5.6-luna', [50, 10, 4], agent),
    spent('10:00:04', child, 2, 'gpt-5.6-luna', [70, 50, 2], agent),
    spent('10:00:04', child, 2, 'gpt-5.6-luna', [70, 50, 2], agent)
  ]);
  const zero = {cacheWrite: 0};
  t.deepEqual(copilot.usageSince(at('10:00:00'), env), [
    {
      who: 'session',
      model: 'gpt-5.6-terra',
      calls: 1,
      input: 100,
      ...zero,
      cacheRead: 60,
      output: 5
    },
    {
      who: 'agents',
      model: 'gpt-5.6-luna',
      calls: 2,
      input: 120,
      ...zero,
      cacheRead: 60,
      output: 6,
      agents: 1
    }
  ]);
  t.deepEqual(copilot.lastModelOf(env), {model: 'stub/gpt-5.6-terra', at: at('09:00:00')});
  const fromAgent = {...env, COPILOT_AGENT_SESSION_ID: AGENT};
  t.equal(
    copilot.lastModelOf(fromAgent)?.model,
    'stub/gpt-5.6-terra',
    "in an agent's shell, the session's"
  );
  put(ROOT, [onModel('09:00:00', 'stub/gpt-5.6-terra')], {name: 'events.1.jsonl'});
  put(ROOT, [row(at('09:06:00'), 'session.journal_link', {previousFile: 'events.1.jsonl'})]);
  t.equal(
    copilot.lastModelOf(env)?.model,
    'stub/gpt-5.6-terra',
    'named before the log went on in a new file'
  );
  removeAll(home);
});

test("Copilot: the model in the command, then the person's own for that agent, then the account's", async t => {
  const {home, env, put} = homeOf();
  const models = {copilot: {reflect: 'gpt-6-luna'}, codex: {reflect: 'gpt-5.5'}};
  const items = [{path: '_admin/settings.md', frontmatter: {models}}];
  const ask = async () => ({status: 200, text: JSON.stringify({items})});
  const harness = callerOf([], env);
  const named = (name, job = 'reflect') =>
    modelFor(ask, {harness, job, named: name, env, inherits: true});
  const settings = agents =>
    writeFileSync(
      join(env.COPILOT_HOME, 'settings.json'),
      `// mine\n${JSON.stringify({subagents: {agents}}, null, 2)}`
    );
  put(ROOT, [onModel('09:00:00', 'gpt-6.1-terra')]);
  t.equal(harness.name, 'copilot');
  t.deepEqual(await named(), {model: 'gpt-6-luna', from: 'account'});
  t.deepEqual(await named('gpt-5.5'), {model: 'gpt-5.5', from: 'command'});
  t.deepEqual(await named('current'), {model: '', from: 'command'}, 'its agents inherit it');
  settings({'program-clerk:sweep': {model: 'gpt-5.5'}});
  t.equal((await named()).from, 'account', "another agent's is not this one's");
  t.deepEqual(await named(undefined, 'sweep'), {model: '', from: 'person'});
  settings({'program-clerk:reflect': {model: 'inherit'}});
  t.deepEqual(await named(), {model: '', from: 'person'}, "their own choice of the session's");
  t.deepEqual(await named('current'), {model: 'gpt-6.1-terra', from: 'command'});
  writeFileSync(join(env.COPILOT_HOME, 'settings.json'), '{');
  t.equal((await named()).from, 'account', 'a file that does not parse');
  removeAll(home);
});

test("Copilot: a sweep's agents write in the temp folder, which abandoned runs do not fill", async t => {
  const {home, top, env} = homeOf();
  const mine = agentFolder(join(home, 'x'), {...env, TMPDIR: tmpdir()});
  t.equal(dirname(mine), tmpdir());
  t.notOk(existsSync(join(home, 'x')));
  const old = agentFolder(join(home, 'x'), env);
  const past = new Date(Date.now() - 2 * DAY);
  utimesSync(old, past, past);
  const next = agentFolder(join(home, 'x'), env);
  t.deepEqual([existsSync(old), existsSync(mine)], [false, true], 'a day old, it goes');
  for (const folder of [mine, next]) dropAgentFolder(folder);
  t.notOk(existsSync(mine) || existsSync(next));
  const server = await fakeServer({
    'GET /system/lint': {body: {ok: true, coverage: {enrichment: {}}, checks: {}}},
    'GET /suggestions/summary': {body: {byKind: {duplicate: 1}}},
    'GET /system/status': {body: {ok: true}},
    'POST /notes/query': {body: {items: []}},
    'POST /maintenance/cleanup-lint': {body: {removed: 0}},
    'POST /maintenance/embed-pending': {body: {embedded: 0}},
    'POST /maintenance/expire-logs': {body: {removed: []}},
    'POST /maintenance/gc-tags': {body: {tags: []}}
  });
  Object.assign(env, {PROGRAM_CLERK_URL: server.base, PROGRAM_CLERK_KEY: 'test-key'});
  try {
    const printed = [];
    await sweep(['begin'], {env, cwd: top, out: text => printed.push(text)});
    const {dispatch} = JSON.parse(printed[0]);
    const scratches = dispatch.flatMap(entry => entry.agents ?? []).map(agent => agent.scratch);
    t.equal(scratches.length, 1);
    const made = dirname(scratches[0]);
    t.equal(dirname(made), tmpdir());
    dropAgentFolder(made);
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('/pc reflect in Copilot: its sessions and rules, its pages in the temp folder, no words for the team', async t => {
  const {home, top, env, put} = homeOf();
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
  try {
    const quote = 'From: a customer. My order is late.';
    put(ids[1], [
      typed('09:01:00', 'hello'),
      replied('09:01:30', 'Which port?'),
      typed('09:02:00', `${quote} what do others do?`)
    ]);
    put(ids[2], [typed('09:03:00', 'go on')]);
    mkdirSync(join(top, '.github'));
    writeFileSync(join(top, '.github', 'copilot-instructions.md'), 'Use tabs.\n');
    writeFileSync(join(env.COPILOT_HOME, 'copilot-instructions.md'), 'Mine, everywhere.\n');
    writeFileSync(join(top, 'CLAUDE.md'), 'Always lint.\n');
    for (const [folder, text] of [
      [env.COPILOT_HOME, 'Mine, by file.\n'],
      [join(top, '.github'), 'Name each color.\n']
    ]) {
      mkdirSync(join(folder, 'instructions', 'web'), {recursive: true});
      writeFileSync(join(folder, 'instructions', 'web', 'css.instructions.md'), text);
      writeFileSync(join(folder, 'instructions', 'README.md'), 'No instruction.\n');
    }
    const notice = await reflectNotice({
      harness: callerOf([], env),
      tops: [top],
      project: 'shop',
      hasRules: async () => true,
      env,
      now
    });
    t.matchString(
      notice?.text ?? '',
      /^`\/program-clerk:pc reflect` reads/,
      'as it is typed there'
    );

    await run(['start'], {env, cwd: top, now, out});
    const plan = JSON.parse(lines[0]);
    t.deepEqual([plan.status, plan.readers?.length, plan.model], ['read', 1, '']);
    const [{folder, findings: into}] = plan.readers;
    const found = dirname(into);
    t.deepEqual(
      [dirname(folder), dirname(found)],
      [tmpdir(), tmpdir()],
      'outside it, Copilot asks the person about each page'
    );
    t.ok(readFileSync(join(folder, 'page-1.md'), 'utf8').includes('what do others do?'));
    const rules = readFileSync(join(folder, 'rules.md'), 'utf8');
    t.deepEqual(
      [...rules.matchAll(/^# SOURCE (.+)$/gm)].map(match => match[1]),
      [
        'projects/shop/feedback.md',
        '_rules/people/p1.md',
        '~/.copilot/copilot-instructions.md',
        '~/.copilot/instructions/web/css.instructions.md',
        '.github/copilot-instructions.md',
        '.github/instructions/web/css.instructions.md',
        'CLAUDE.md'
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
    const answers = [];
    const list = await fileAfterAnswer(t, {
      file: () => run(['file', plan.run], {env, cwd: top, now: Date.parse(at('10:01:00')), out}),
      answer: text => {
        answers.push(typed(`10:0${answers.length + 5}:00`, text));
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

test('in an app whose sessions the plugin does not read, it names the ones it does', async t => {
  const lines = [];
  const env = {...process.env, CLAUDE_CODE_SESSION_ID: '', ANTIGRAVITY_CONVERSATION_ID: 'x'};
  await run(['start'], {env, cwd: tmpdir(), out: line => lines.push(line)});
  t.equal(
    JSON.parse(lines[0]).said,
    `It reads the sessions of ${new Intl.ListFormat('en').format(READ_NAMES)} alone: run it in one of them.`
  );
});

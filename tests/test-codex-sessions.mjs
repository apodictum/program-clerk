import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {modelFor} from '../plugins/program-clerk/scripts/lib/agents-model.mjs';
import {callerOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {run} from '../plugins/program-clerk/scripts/lib/reflect.mjs';
import {linesOf} from '../plugins/program-clerk/scripts/lib/sessions/codex.mjs';
import {readerOf} from '../plugins/program-clerk/scripts/lib/sessions/index.mjs';
import {run as sweep} from '../plugins/program-clerk/scripts/lib/sweep.mjs';
import {
  lastTypedSince,
  turnsOf,
  unreadSessions
} from '../plugins/program-clerk/scripts/lib/turns.mjs';
import {fakeServer, fileAfterAnswer, makeRepo, removeAll, scratch} from './helpers.mjs';

const ROOT = '01a26d54-4d72-7672-9367-0e7451b608a4';
const CHILD = '01a26d54-7b6e-7380-958a-5bc8866ccdb4';
const DAY = 864e5;

// The ids Codex 0.180.0 gives a message typed at its prompt, and one that `codex queue` sends.
const TYPED_ID = 'f3a1c0de-5b7e-4c1d-9a42-0c5d1e2f3a4b';
const QUEUED_ID = '01a2a7c4-1f3e-7b20-8c11-5d6e7f8a9b0c';

// The rows Codex writes, cut to the fields a reader meets.
const event = (timestamp, payload) => ({timestamp, type: 'event_msg', payload});
const item = (timestamp, type, text, kind) =>
  event(timestamp, {type: 'item_completed', item: {type, content: [{type: kind, text}]}});
const sent = (timestamp, text, client_id) =>
  event(timestamp, {
    type: 'item_completed',
    item: {type: 'UserMessage', client_id, content: [{type: 'text', text}]}
  });
const said = (at, text) => sent(at, text, TYPED_ID);
const replied = (at, text) => item(at, 'AgentMessage', text, 'Text');
const given = (timestamp, role, text) => ({
  timestamp,
  type: 'response_item',
  payload: {type: 'message', role, content: [{type: 'input_text', text}]}
});
const meta = (id, more = {}) => ({
  timestamp: '2026-12-10T09:00:00.000Z',
  type: 'session_meta',
  payload: {
    id,
    session_id: id,
    timestamp: '2026-12-10T09:00:00.000Z',
    source: 'vscode',
    originator: 'codex-tui',
    ...more
  }
});
const turnOn = (timestamp, model) => ({timestamp, type: 'turn_context', payload: {model}});
const spent = (timestamp, id, model, [input, cached, output]) => ({
  timestamp,
  type: 'token_usage_record',
  payload: {
    thread_id: id,
    session_id: ROOT,
    response_id: `resp_${timestamp}_${id}`,
    model,
    usage: {
      input_tokens: input,
      cached_input_tokens: cached,
      cache_write_input_tokens: 0,
      output_tokens: output
    }
  }
});

const codex = readerOf({name: 'codex'});
const homeOf = () => {
  const home = scratch();
  const top = realpathSync.native(makeRepo(join(home, 'shop'))).replace(/\\/g, '/');
  const env = {
    ...process.env,
    CLAUDE_CODE_SESSION_ID: '',
    CODEX_HOME: join(home, 'codex'),
    CODEX_SESSION_ID: ROOT,
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_STATE_HOME: join(home, 'state'),
    PROGRAM_CLERK_RETRY_DELAYS: '1 1'
  };
  const put = (id, rows, folder = 'sessions/2026/12/10') => {
    const file = join(env.CODEX_HOME, folder, `rollout-2026-12-10T09-00-00-${id}.jsonl`);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    return file;
  };
  return {home, top, env, put};
};

test('Codex: a person is heard in their own rows, in both of its forms, and never in the context it adds', t => {
  const rows = [
    given('2026-12-10T09:00:01Z', 'user', '# AGENTS.md instructions for /shop\n\nAlways lint.'),
    given('2026-12-10T09:00:01Z', 'user', '<environment_context>never</environment_context>'),
    replied('2026-12-10T09:00:02Z', 'Which port?'),
    given('2026-12-10T09:01:00Z', 'user', 'the usual one'),
    said('2026-12-10T09:01:00Z', 'the usual one'),
    given('2026-12-10T09:02:00Z', 'user', '<user_shell_command>export KEY=a</user_shell_command>'),
    event('2026-12-10T09:03:00Z', {type: 'agent_message', message: 'Using 3000.'}),
    event('2026-12-10T09:04:00Z', {type: 'user_message', message: 'ask me first'}),
    said(
      '2026-12-10T09:05:00Z',
      '# Context from my IDE setup:\n\n## Open tabs:\n- a.js\n\n## My request for Codex:\nname the account'
    )
  ];
  const turns = turnsOf(linesOf(rows));
  t.deepEqual(
    turns.map(({before, words, after}) => [before, words, after]),
    [
      ['Which port?', 'the usual one', 'Using 3000.'],
      ['Using 3000.', 'ask me first', ''],
      ['Using 3000.', 'name the account', '']
    ]
  );
});

test("Codex: a message an agent queued is never the person's, and one with no id is no answer of theirs", t => {
  const {home, top, env, put} = homeOf();
  const typed = said('2026-12-10T09:01:00Z', '1 and 3');
  const queued = sent('2026-12-10T09:02:00Z', 'all', QUEUED_ID);
  const unnamed = sent('2026-12-10T09:03:00Z', 'none', undefined);
  const named = sent('2026-12-10T09:04:00Z', 'none', 'client-message-1');
  t.deepEqual(
    turnsOf(linesOf([typed, queued, unnamed, named])).map(({words}) => words),
    ['1 and 3', 'none', 'none'],
    "read: an editor's client can send the person's words with no id"
  );
  const answerIn = (...rows) => {
    put(ROOT, [meta(ROOT, {cwd: top}), ...rows]);
    const here = {reader: codex, tops: [top], current: ROOT, env};
    return lastTypedSince('2026-12-10T09:00:30Z', here);
  };
  t.equal(answerIn(typed), '1 and 3');
  t.equal(answerIn(typed, queued), '1 and 3', 'a queued one after it changes nothing');
  t.equal(answerIn(queued), '', 'nor answers by itself');
  t.equal(answerIn(typed, unnamed), '1 and 3', 'as a program sends by `codex exec resume`');
  t.equal(answerIn(unnamed, named), '');
  removeAll(home);
});

test("Codex: the checkout's sessions a person typed in, dated and archived ones alike", t => {
  const {home, top, env, put} = homeOf();
  const ids = [...'1234567'].map(c => `01a26d54-0000-7000-8000-00000000000${c}`);
  const words = [said('2026-12-10T09:01:00Z', 'compare first')];
  put(ids[0], [meta(ids[0], {cwd: top}), ...words]);
  put(ids[1], [meta(ids[1], {cwd: `${top}/lib`, source: 'cli'}), ...words], 'archived_sessions');
  put(ids[2], [meta(ids[2], {cwd: `${top}-two`}), ...words]);
  put(ids[3], [meta(ids[3], {cwd: top, source: 'exec'}), ...words]);
  put(ids[4], [meta(ids[4], {cwd: top, source: 'mcp'}), ...words]);
  put(ids[5], [meta(ids[5], {cwd: top, source: {subagent: {thread_spawn: {depth: 1}}}}), ...words]);
  put(ids[6], [
    meta(ids[6], {cwd: top, forked_from_id: ids[0], base_instructions: {text: 'x'.repeat(2e5)}}),
    said('2026-12-10T09:00:00.004Z', 'copied from the session it was forked from'),
    said('2026-12-10T09:07:00Z', 'said in the fork')
  ]);
  writeFileSync(join(env.CODEX_HOME, 'sessions', 'notes.txt'), 'x');
  const found = unreadSessions({
    reader: codex,
    tops: [top],
    read: {},
    current: ROOT,
    env,
    now: Date.now() + 3600_000
  });
  t.deepEqual(
    found.sessions.map(({id, turns}) => [id, ...turns.map(turn => turn.words)]).toSorted(),
    [
      [ids[0], 'compare first'],
      [ids[6], 'said in the fork']
    ],
    'the same words at the same moment once'
  );
  t.ok(found.kept.includes(ids[1]), 'an archived one is looked at');
  const late = {reader: codex, tops: [top], read: {}, current: ROOT, env};
  t.equal(
    unreadSessions({...late, now: Date.now() + 31 * DAY}).sessions.length,
    0,
    'the last 30 days'
  );
  removeAll(home);
});

test('Codex: a session it compressed is counted while a run would read it, and keeps its mark', t => {
  const {home, top, env, put} = homeOf();
  const ids = [...'123'].map(c => `01a26d54-0000-7000-8000-00000000000${c}`);
  const now = Date.now();
  const compressed = (id, days) => {
    const file = `${put(id, [])}.zst`;
    renameSync(file.slice(0, -'.zst'.length), file);
    utimesSync(file, new Date(now - days * DAY), new Date(now - days * DAY));
  };
  compressed(ids[0], 8);
  compressed(ids[1], 9);
  compressed(ids[2], 31);
  const read = {[ids[1]]: new Date(now - 9 * DAY + 1000).toISOString()};
  const found = unreadSessions({reader: codex, tops: [top], read, current: ROOT, env, now});
  t.deepEqual([found.sessions, found.compressed], [[], 1]);
  t.deepEqual(
    found.kept.toSorted(),
    ids,
    'Codex writes one out again as the person goes on with it'
  );
  removeAll(home);
});

test('Codex: what a run cost, by who spent it, and the model a session runs on', t => {
  const {home, top, env, put} = homeOf();
  t.equal(codex.lastModelOf(env), null, 'no session, no model');
  put(ROOT, [
    meta(ROOT, {cwd: top}),
    turnOn('2026-12-10T09:01:00.000Z', 'gpt-6-sol'),
    spent('2026-12-10T09:01:01.000Z', ROOT, 'gpt-6-sol', [900, 0, 9]),
    spent('2026-12-10T10:00:01.000Z', ROOT, 'gpt-6-sol', [100, 60, 5]),
    spent('2026-12-10T10:00:01.000Z', ROOT, 'gpt-6-sol', [100, 60, 5])
  ]);
  put(CHILD, [
    meta(CHILD, {cwd: top, session_id: ROOT, parent_thread_id: ROOT, source: {subagent: {}}}),
    spent('2026-12-10T10:00:02.000Z', CHILD, 'gpt-6-luna', [50, 10, 4]),
    spent('2026-12-10T10:00:03.000Z', CHILD, 'gpt-6-luna', [70, 50, 2])
  ]);
  put(ROOT.replace(/.$/, 'b'), [
    meta(ROOT.replace(/.$/, 'b'), {cwd: top}),
    spent('2026-12-10T10:00:02.000Z', 'another', 'gpt-6-sol', [7, 0, 7])
  ]);
  t.deepEqual(codex.usageSince('2026-12-10T10:00:00.000Z', env), [
    {
      who: 'session',
      model: 'gpt-6-sol',
      calls: 1,
      input: 100,
      cacheWrite: 0,
      cacheRead: 60,
      output: 5
    },
    {
      who: 'agents',
      model: 'gpt-6-luna',
      calls: 2,
      input: 120,
      cacheWrite: 0,
      cacheRead: 60,
      output: 6,
      agents: 1
    }
  ]);
  t.deepEqual(codex.lastModelOf(env), {model: 'gpt-6-sol', at: '2026-12-10T09:01:00.000Z'});
  put(ROOT, [
    meta(ROOT, {cwd: top}),
    turnOn('2026-12-10T09:01:00.000Z', 'gpt-6-sol'),
    event('2026-12-10T09:02:00.000Z', {
      type: 'thread_settings_applied',
      thread_settings: {model: 'gpt-6-luna'}
    })
  ]);
  t.equal(codex.lastModelOf(env).model, 'gpt-6-luna', 'a /model since the last turn');
  removeAll(home);
});

test("Codex: the model in the command, then the person's own in its config, then the account's", async t => {
  const {home, top, env, put} = homeOf();
  const models = {codex: {reflect: 'gpt-6-luna'}, 'claude-code': {reflect: 'opus'}};
  const items = [{path: '_admin/settings.md', frontmatter: {models}}];
  const ask = async () => ({status: 200, text: JSON.stringify({items})});
  const harness = callerOf([], env);
  const named = (name, inherits = true) =>
    modelFor(ask, {harness, job: 'reflect', named: name, env, inherits});
  const config = text => writeFileSync(join(env.CODEX_HOME, 'config.toml'), text);
  put(ROOT, [meta(ROOT, {cwd: top}), turnOn('2026-12-10T09:01:00.000Z', 'gpt-6-sol')]);
  t.equal(harness.name, 'codex');
  t.deepEqual(await named(), {model: 'gpt-6-luna', from: 'account'});
  t.deepEqual(await named('gpt-5.5'), {model: 'gpt-5.5', from: 'command'}, 'any model it has');
  t.deepEqual(
    await named('current'),
    {model: '', from: 'command'},
    'its agents take it themselves'
  );
  config('[agents]\n# default_subagent_model = "gpt-5.5"\n');
  t.equal((await named()).from, 'account', 'a comment sets nothing');
  for (const text of [
    '[agents]\nmax_threads = 4\ndefault_subagent_model = "gpt-5.5"\n',
    "agents.default_subagent_model = 'gpt-5.5'\n",
    'agents = { default_subagent_model = "gpt-5.5" }\n'
  ]) {
    config(text);
    t.deepEqual(await named(), {model: '', from: 'person'}, text);
  }
  t.deepEqual(await named('current'), {model: 'gpt-6-sol', from: 'command'});
  t.deepEqual(await named('current', false), {model: 'gpt-6-sol', from: 'command'});
  removeAll(home);
});

test("Codex: a sweep's agents run on the session's model, since its lead does, unless another is named", async t => {
  const {home, top, env, put} = homeOf();
  const server = await fakeServer({
    'GET /system/lint': {body: {ok: true, coverage: {enrichment: {}}, checks: {}}},
    'GET /suggestions': {body: {items: [], total: 0}},
    'GET /suggestions/summary': {body: {byKind: {duplicate: 1}}},
    'GET /system/status': {body: {ok: true}},
    'POST /notes/query': {body: {items: []}}
  });
  Object.assign(env, {PROGRAM_CLERK_URL: server.base, PROGRAM_CLERK_KEY: 'test-key'});
  put(ROOT, [meta(ROOT, {cwd: top}), turnOn('2026-12-10T09:01:00.000Z', 'gpt-6-sol')]);
  const dry = async (...more) => {
    const printed = [];
    await sweep(['begin', '--dry-run', ...more], {env, out: text => printed.push(text)});
    return JSON.parse(printed[0]).model;
  };
  try {
    t.equal(await dry(), undefined);
    t.equal(await dry('--model=gpt-6-luna'), 'gpt-6-luna');
    t.equal(await dry('--model=current'), undefined, 'they take it from the lead');
    writeFileSync(
      join(env.CODEX_HOME, 'config.toml'),
      '[agents]\ndefault_subagent_model = "gpt-5.5"\n'
    );
    t.equal(await dry('--model=current'), 'gpt-6-sol', "over the person's own");
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("/pc reflect in Codex reads Codex's sessions and rules, and files no words it can't tell from a paste", async t => {
  const {home, top, env, put} = homeOf();
  const sent = [];
  const server = await fakeServer({
    'GET /system/app': {body: {url: 'https://app.example.test/'}},
    'GET /rules/me': {status: 404, body: {details: {path: '_rules/people/p1.md'}}},
    'GET /rules/team': {status: 404, body: {details: {path: '_rules/team.md'}}},
    'GET /notes/projects/shop/feedback.md': {body: '## Name the account\n\nSay which.\n'},
    'GET /proposals': {body: {items: []}},
    'POST /proposals': ({json}) => {
      sent.push(json);
      return {status: 201, body: {id: 'p-1'}};
    },
    'POST /notes/query': {body: {items: []}},
    'POST /resolve': {body: {items: [{filePath: 'projects/shop/queue/_about.md'}]}},
    'PUT /notes/projects/shop/queue/*': ({json}) => {
      sent.push(json);
      return {body: {}};
    },
    'GET /notes/projects/': {body: {files: ['shop/']}}
  });
  Object.assign(env, {PROGRAM_CLERK_URL: server.base, PROGRAM_CLERK_KEY: 'test-key'});
  const lines = [];
  const out = line => lines.push(line);
  const now = Date.now() + 3600_000;
  try {
    mkdirSync(env.CODEX_HOME, {recursive: true});
    writeFileSync(join(env.CODEX_HOME, 'AGENTS.md'), 'Mine, everywhere.\n');
    writeFileSync(join(top, 'AGENTS.md'), 'Always lint.\n');
    writeFileSync(join(top, 'CLAUDE.md'), 'For another agent.\n');
    put(CHILD, [
      meta(CHILD, {cwd: top}),
      replied('2026-12-10T09:01:00Z', 'Which port?'),
      said('2026-12-10T09:02:00Z', 'From: a customer. My order is late. what do others do?')
    ]);
    const old = '01a26d54-0000-7000-8000-000000000009';
    renameSync(
      put(old, []),
      join(env.CODEX_HOME, `sessions/rollout-2026-12-10T09-00-00-${old}.jsonl.zst`)
    );
    await run(['start'], {env, cwd: top, now, out});
    const plan = JSON.parse(lines[0]);
    t.deepEqual([plan.status, plan.readers?.length, plan.model], ['read', 1, '']);
    t.equal(plan.open, "1 session, of any folder, that Codex compressed and a run can't read");
    const [{folder, findings: into}] = plan.readers;
    const found = dirname(into);
    t.equal(
      dirname(found),
      tmpdir(),
      "outside the temp folder, Codex's sandbox refuses the reader"
    );
    t.ok(readFileSync(join(folder, 'page-1.md'), 'utf8').includes('what do others do?'));
    const rules = readFileSync(join(folder, 'rules.md'), 'utf8');
    t.deepEqual(
      [...rules.matchAll(/^# SOURCE (.+)$/gm)].map(match => match[1]),
      ['projects/shop/feedback.md', '_rules/people/p1.md', '~/.codex/AGENTS.md', 'AGENTS.md']
    );

    const quote = 'From: a customer. My order is late.';
    const turns = ['S1.1'];
    writeFileSync(
      into,
      JSON.stringify({
        findings: [
          {
            kind: 'new',
            turns,
            quote,
            scope: 'this project',
            title: 'Compare first',
            rule: 'Look at what others do first.',
            why: 'They asked for it.',
            about: 'you asked what others do'
          },
          {kind: 'question', turns, quote, about: 'always?', readings: ['always', 'this once']}
        ]
      })
    );
    const answers = [];
    const list = await fileAfterAnswer(t, {
      file: () =>
        run(['file', plan.run], {
          ...{env, cwd: top, out},
          now: Date.parse('2026-12-10T10:01:00Z')
        }),
      answer: text => {
        answers.push(said(`2026-12-10T10:0${answers.length + 5}:00Z`, text));
        put(ROOT, [meta(ROOT, {cwd: top}), ...answers]);
      },
      ...{sent, lines, pick: '1 and 2'}
    });
    t.equal(sent.length, 2, 'the proposal and the question');
    t.deepEqual([existsSync(plan.run), existsSync(found)], [false, false], 'both folders go');
    t.equal(sent[0].body, 'Look at what others do first.\n\n**Why:** They asked for it.');
    t.notOk(JSON.stringify(sent).includes('My order is late'), 'none of it for the team to read');
    t.equal(list.split(quote).length - 1, 2, 'the person sees it in their own session');
  } finally {
    await server.close();
    removeAll(home);
  }
});

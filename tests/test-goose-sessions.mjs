// Goose's sessions, read for `/pc reflect`. The tables and the rows are cut from those the Goose CLI
// 1.63.0 wrote.

import {mkdirSync, realpathSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {modelFor} from '../plugins/program-clerk/scripts/lib/agents-model.mjs';
import {callerOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {readerOf} from '../plugins/program-clerk/scripts/lib/sessions/index.mjs';
import {sessions as goose} from '../plugins/program-clerk/scripts/lib/sessions/goose.mjs';
import {hasSqlite} from '../plugins/program-clerk/scripts/lib/sqlite.mjs';
import {SETTINGS_PATH} from '../plugins/program-clerk/scripts/lib/settings.mjs';
import {lastTypedSince, unreadSessions} from '../plugins/program-clerk/scripts/lib/turns.mjs';
import {makeRepo, removeAll, scratch} from './helpers.mjs';

// Node 22 has it without a flag since 22.13.
const SQLITE = {skip: !hasSqlite()};
const DAY = 864e5;
const CURRENT = '20261210_9';
const seconds = time => Date.parse(`2026-12-10T${time}Z`) / 1000;

const TABLES = `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, session_type TEXT NOT NULL DEFAULT 'user', working_dir TEXT NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, parent_session_id TEXT);
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT, session_id TEXT NOT NULL REFERENCES sessions(id),
    role TEXT NOT NULL, content_json TEXT NOT NULL, created_timestamp INTEGER NOT NULL, metadata_json TEXT);
  CREATE TABLE usage_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id),
    created_timestamp INTEGER NOT NULL, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
    cache_read_tokens INTEGER, cache_write_tokens INTEGER);`;

const SHOWN = {userVisible: true, agentVisible: true};
const HIDDEN = {userVisible: false, agentVisible: true};

const homeOf = () => {
  const home = scratch();
  const top = realpathSync.native(makeRepo(join(home, 'shop')));
  const root = join(home, 'goose');
  for (const folder of ['config', 'data/sessions', 'state'])
    mkdirSync(join(root, folder), {recursive: true});
  const env = {
    ...process.env,
    CLAUDE_CODE_SESSION_ID: '',
    GOOSE_SUBAGENT_MODEL: '',
    GOOSE_PATH_ROOT: root,
    AGENT_SESSION_ID: CURRENT
  };
  const {DatabaseSync} = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(join(root, 'data', 'sessions', 'sessions.db'));
  db.exec(TABLES);
  const open = (id, time, {type = 'user', directory = top, parent = null} = {}) =>
    db
      .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)')
      .run(id, type, directory, `2026-12-10 ${time}`, parent);
  const add = (session, time, role, content, metadata = SHOWN) =>
    db
      .prepare(
        'INSERT INTO messages (session_id, role, content_json, created_timestamp, metadata_json) VALUES (?, ?, ?, ?, ?)'
      )
      .run(
        session,
        role,
        JSON.stringify(typeof content === 'string' ? [{type: 'text', text: content}] : content),
        seconds(time),
        JSON.stringify(metadata)
      );
  return {
    home,
    root,
    top,
    env,
    open,
    add,
    // What Goose's terminal leaves as it opens a session, with the lines a start hook shows or none.
    opened: (session, time, banner = '') =>
      add(session, time, 'assistant', banner ? banner : [], {
        userVisible: banner !== '',
        agentVisible: false,
        operations: {entry_hook: {session_start: true}}
      }),
    used: (session, time, model, [input, read, write, output]) =>
      db
        .prepare(
          'INSERT INTO usage_ledger (session_id, created_timestamp, model, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .run(session, seconds(time), model, input, read, write, output),
    history: lines =>
      writeFileSync(join(root, 'state', 'history.txt'), ['#V2', ...lines, ''].join('\n')),
    done: () => {
      db.close();
      removeAll(home);
    }
  };
};

const found = ({top, env}, more = {}) =>
  unreadSessions({
    ...{reader: goose, tops: [top], read: {}, current: CURRENT, env},
    now: Date.parse('2026-12-10T12:00:00Z') + DAY,
    ...more
  });
const wordsOf = home =>
  found(home)
    .sessions.map(({id, turns}) => [id, ...turns.map(({before, words}) => [before, words])])
    .toSorted();

test("Goose: a person's words, and none of Goose's own, a program's, or an agent's", SQLITE, t => {
  const home = homeOf();
  const {top, env, open, opened, add, history, done} = home;
  try {
    open(CURRENT, '09:50:00');
    t.equal(readerOf(callerOf([], env), env), goose);

    open('20261210_1', '09:10:00');
    opened('20261210_1', '09:00:30', '[pc] lint ok');
    add('20261210_1', '09:01:00', 'user', 'compare first');
    add('20261210_1', '09:01:00', 'user', '<turn-context>\n</turn-context>', {
      ...HIDDEN,
      turnContext: true
    });
    add('20261210_1', '09:01:01', 'assistant', [
      {type: 'text', text: 'Which port?'},
      {type: 'toolRequest', id: 'c4', toolCall: {value: {name: 'shell'}}}
    ]);
    add('20261210_1', '09:01:02', 'user', [{type: 'toolResponse', id: 'c4', toolResult: {}}]);
    add('20261210_1', '09:02:00', 'user', '!echo from-the-shell');
    // A command the person types stays as typed, and the skill's text follows it, hidden.
    add('20261210_1', '09:03:00', 'user', '/program-clerk:wrap keep it short', {
      userVisible: true,
      agentVisible: false
    });
    add('20261210_1', '09:03:00', 'user', '# Loaded Skill: program-clerk:wrap (skill)', HIDDEN);
    add(
      '20261210_1',
      '09:04:00',
      'user',
      'Use the load_skill tool to load the following skills: "program-clerk:notes".'
    );
    add('20261210_1', '09:05:00', 'user', 'Subagent 20261210_2 completed: {}', HIDDEN);
    open('20261210_2', '09:06:00', {type: 'sub_agent', parent: '20261210_1'});
    add('20261210_2', '09:05:00', 'user', 'Subagent ID: 20261210_2\n\nRead the pages.');

    // After a `/new`, and in a headless run, nothing in the database says who spoke.
    open('20261210_3', '09:20:00');
    add('20261210_3', '09:20:00', 'user', 'ask me with it in hand\nin C:\\new');
    open('20261210_4', '09:30:00');
    add('20261210_4', '09:30:00', 'user', 'by a program');
    history(['compare first', '/new', 'ask me with it in hand\\nin C:\\\\new', 'this session']);
    // A person goes on in a program's session.
    open('20261210_5', '09:40:00');
    add('20261210_5', '09:35:00', 'user', 'by a program too');
    opened('20261210_5', '09:39:00');
    add('20261210_5', '09:40:00', 'user', 'now by me');

    open('20261210_6', '09:41:00', {directory: `${top}-two`});
    opened('20261210_6', '09:41:00');
    add('20261210_6', '09:41:00', 'user', 'elsewhere');
    open('20261210_7', '09:42:00', {directory: join(top, 'lib')});
    opened('20261210_7', '09:42:00');
    add('20261210_7', '09:42:00', 'user', 'in a folder');
    // Another client's session, with the words of one typed here.
    open('20261210_8', '09:43:00', {type: 'acp'});
    add('20261210_8', '09:43:00', 'user', 'compare first');
    // A message with no text is in no history.
    open('20261210_20', '09:44:00');
    add('20261210_20', '09:44:00', 'user', '');
    opened(CURRENT, '09:50:00');
    add(CURRENT, '09:50:00', 'user', 'this session');

    t.deepEqual(wordsOf(home), [
      ['20261210_1', ['', 'compare first'], ['Which port?', '/program-clerk:wrap keep it short']],
      ['20261210_3', ['', 'ask me with it in hand in C:\\new']],
      ['20261210_5', ['', 'now by me']],
      ['20261210_7', ['', 'in a folder']]
    ]);
    const isPersons = id => goose.isPersons({id}, [top], env);
    t.deepEqual(['20261210_1', '20261210_3', '20261210_4', '20261210_20'].map(isPersons), [
      true,
      true,
      false,
      false
    ]);
    const last = since =>
      lastTypedSince(since, {reader: goose, tops: [top], current: CURRENT, env});
    t.equal(last('2026-12-10T09:49:00Z'), 'this session');
    t.equal(last('2026-12-10T09:51:00Z'), '');
    add(CURRENT, '09:52:00', 'user', 'all');
    t.equal(last('2026-12-10T09:49:00Z'), 'this session', "a program's answers nothing");
    t.equal(last('2026-12-10T09:51:00Z'), '');
    const inAgent = {...env, AGENT_SESSION_ID: '20261210_2'};
    t.equal(readerOf(callerOf([], inAgent), inAgent), goose, "an agent's shell is its session's");
    const inClient = {...env, AGENT_SESSION_ID: '20261210_8'};
    t.equal(readerOf(callerOf([], inClient), inClient), null, 'not in the Desktop app');
  } finally {
    done();
  }
});

test('Goose: a session read to its end is not read again', SQLITE, t => {
  const home = homeOf();
  const {open, opened, add, done} = home;
  try {
    open('20261210_1', '09:01:00');
    opened('20261210_1', '09:00:30');
    add('20261210_1', '09:01:00', 'user', 'compare first');
    const [{id, changed}] = found(home).sessions;
    t.equal(
      changed,
      '2026-12-10T09:01:00.999Z',
      'Goose keeps whole seconds, and the message came in it'
    );
    t.deepEqual(found(home, {read: {[id]: changed}}).sessions, []);
  } finally {
    done();
  }
});

test('Goose: what a run used, the agents apart, and the last model', SQLITE, t => {
  const home = homeOf();
  const {env, open, add, used, done} = home;
  try {
    const answered = (time, requestedModel) =>
      add(CURRENT, time, 'assistant', 'ok', {
        ...SHOWN,
        inference: {provider: 'openai', requestedModel}
      });
    open(CURRENT, '10:01:00');
    t.equal(goose.lastModelOf(env), null);
    used(CURRENT, '10:00:05', null, [9, 9, 9, 9]);
    used(CURRENT, '09:50:00', 'gpt-6-sol', [5, 5, 0, 5]);
    answered('10:00:10', 'gpt-6-luna');
    answered('10:00:20', 'gpt-6-sol');
    add(CURRENT, '10:00:30', 'assistant', 'Compaction complete');
    used(CURRENT, '10:00:20', 'gpt-6-sol', [1000, 900, 60, 10]);
    for (const agent of ['20261210_10', '20261210_11']) {
      open(agent, '10:00:40', {type: 'sub_agent', parent: CURRENT});
      used(agent, '10:00:30', 'gpt-6-luna', [100, 60, null, 4]);
      used(agent, '10:00:40', 'gpt-6-luna', [100, 90, null, 6]);
    }
    open('20261210_12', '10:00:40');
    used('20261210_12', '10:00:40', 'gpt-6-luna', [7, 7, 7, 7]);
    t.deepEqual(
      goose.usageSince('2026-12-10T10:00:00.000Z', env).map(row => ({...row})),
      [
        {
          ...{who: 'session', model: 'gpt-6-sol', calls: 1},
          ...{input: 1000, cacheWrite: 60, cacheRead: 900, output: 10}
        },
        {
          ...{who: 'agents', model: 'gpt-6-luna', calls: 4},
          ...{input: 400, cacheWrite: 0, cacheRead: 300, output: 20, agents: 2}
        }
      ]
    );
    t.deepEqual(goose.lastModelOf(env), {model: 'gpt-6-sol', at: '2026-12-10T10:00:20.000Z'});
    t.equal(goose.usageSince('', {...env, AGENT_SESSION_ID: 'none'}), null, 'no record of it');
  } finally {
    done();
  }
});

test("Goose: no database, the readers' model, and the person's rules", SQLITE, async t => {
  const home = homeOf();
  const {root, top, env, open, done} = home;
  try {
    open(CURRENT, '10:00:00');
    const none = {...env, GOOSE_PATH_ROOT: join(home.home, 'none')};
    t.deepEqual(goose.sessionsFor([top], none), []);
    t.equal(readerOf(callerOf([], none), none), goose, 'a session on no record is not another app');
    const frontmatter = {models: {goose: {reflect: 'gpt-6-terra'}}};
    const ask = async () => ({
      status: 200,
      text: JSON.stringify({items: [{path: SETTINGS_PATH, frontmatter}]})
    });
    const harness = callerOf([], env);
    const chosen = (named, own = env) =>
      modelFor(ask, {harness, job: 'reflect', named, env: own, inherits: true});
    t.deepEqual(await chosen(undefined), {model: 'gpt-6-terra', from: 'account'});
    t.deepEqual(await chosen('openai/gpt-6-sol'), {model: 'openai/gpt-6-sol', from: 'command'});
    t.deepEqual(await chosen('current'), {model: '', from: 'command'}, "the session's by itself");
    writeFileSync(
      join(root, 'config', 'config.yaml'),
      'GOOSE_MODEL: gpt-6-sol\r\nGOOSE_SUBAGENT_MODEL: "gpt-6-luna"\r\n'
    );
    t.deepEqual(await chosen(undefined), {model: '', from: 'person'});
    t.deepEqual(await chosen('gpt-6-sol'), {model: 'gpt-6-sol', from: 'command'});
    const inShell = {...env, GOOSE_SUBAGENT_MODEL: 'gpt-6-luna'};
    t.deepEqual(await chosen(undefined, inShell), {model: '', from: 'person'});
    await t.rejects(chosen('gpt-6-sol', inShell), /GOOSE_SUBAGENT_MODEL/);
    t.deepEqual(
      goose.ruleFiles(top, env).map(([name]) => name),
      [
        ...['~/.config/goose/.goosehints', '~/.config/goose/AGENTS.md', '~/.agents/AGENTS.md'],
        ...['.goosehints', 'AGENTS.md']
      ]
    );
  } finally {
    done();
  }
});

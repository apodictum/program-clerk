// Devin's sessions, read for `/pc reflect`. The tables and the rows are cut from those the Devin CLI
// 3000.17.20 wrote.

import {mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {modelFor} from '../plugins/program-clerk/scripts/lib/agents-model.mjs';
import {callerOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {readerOf} from '../plugins/program-clerk/scripts/lib/sessions/index.mjs';
import {sessions as devin} from '../plugins/program-clerk/scripts/lib/sessions/devin.mjs';
import {hasSqlite} from '../plugins/program-clerk/scripts/lib/sqlite.mjs';
import {lastTypedSince, unreadSessions} from '../plugins/program-clerk/scripts/lib/turns.mjs';
import {devinAgent} from '../devin-agents.mjs';
import {makeRepo, removeAll, scratch} from './helpers.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
// Node 22 has it without a flag since 22.13.
const SQLITE = {skip: !hasSqlite()};
const DAY = 864e5;
const CURRENT = 'noon-ladybug';
const at = time => `2026-12-10T${time}.132306024Z`;
const seconds = time => Date.parse(`2026-12-10T${time}Z`) / 1000;

const TABLES = `
  CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, last_activity_at INTEGER NOT NULL);
  CREATE TABLE message_nodes (
    row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL,
    parent_node_id INTEGER, chat_message TEXT NOT NULL, created_at INTEGER NOT NULL);`;

const homeOf = () => {
  const home = scratch();
  const top = realpathSync.native(makeRepo(join(home, 'shop')));
  mkdirSync(join(home, 'cli'));
  const env = {
    ...process.env,
    CLAUDE_CODE_SESSION_ID: '',
    DEVIN_SESSION_ID: CURRENT,
    CHISEL_SESSION_DB: join(home, 'cli', 'sessions.db')
  };
  const {DatabaseSync} = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(env.CHISEL_SESSION_DB);
  db.exec(TABLES);
  let count = 0;
  const open = (id, time, directory = top) =>
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(id, directory, seconds(time));
  // A message after the node `parent`; its node. The same `id` again is Devin's copy of it.
  const add = (
    session,
    time,
    role,
    content,
    {parent = null, id, source = role, ...metadata} = {}
  ) => {
    const node = ++count;
    const message = {
      message_id: id ?? `message-${node}`,
      role,
      content,
      metadata: {created_at: at(time), telemetry: {source, operation: 'unknown'}, ...metadata}
    };
    db.prepare(
      'INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(session, node, parent, JSON.stringify(message), seconds(time));
    return node;
  };
  const typed = (session, time, text, more = {}) =>
    add(session, time, 'user', text, {
      extensions: {'chisel/client-message-id': '6a4b0c5f-1caf-4ea7-91e3-98cad4b0ede6'},
      is_user_input: true,
      ...more
    });
  const answer = (session, time, text, [input, read, output] = [1, 0, 1], more = {}) =>
    add(session, time, 'assistant', text, {
      request_id: `request-${count}`,
      generation_model: 'swe-2-flash-medium',
      metrics: {
        input_tokens: input,
        cache_read_tokens: read,
        cache_creation_tokens: null,
        context_input_tokens: input + read,
        output_tokens: output
      },
      ...more
    });
  const done = () => {
    db.close();
    removeAll(home);
  };
  return {home, top, env, open, add, typed, answer, done};
};

const found = ({top, env}, more = {}) =>
  unreadSessions({
    ...{reader: devin, tops: [top], read: {}, current: CURRENT, env},
    now: Date.parse('2026-12-10T12:00:00Z') + DAY,
    ...more
  });
const wordsOf = home =>
  found(home)
    .sessions.map(({id, turns}) => [id, ...turns.map(({before, words}) => [before, words])])
    .toSorted();

test("Devin: a person's words, and none of a program's, an agent's, or a hook's", SQLITE, t => {
  const home = homeOf();
  const {top, env, open, add, typed, answer, done} = home;
  try {
    t.equal(readerOf(callerOf([], env), env), devin);
    open('cliff-unicorn', '09:10:00');
    add('cliff-unicorn', '09:00:30', 'system', '[pc] lint ok', {source: 'hooks'});
    const first = typed('cliff-unicorn', '09:01:00', 'compare first', {id: 'one'});
    const reply = answer('cliff-unicorn', '09:01:01', 'Which port?', undefined, {parent: first});
    const task = add('cliff-unicorn', '09:01:30', 'user', 'Read the pages.', {
      source: 'subagent_task',
      is_user_input: true,
      id: 'task'
    });
    answer('cliff-unicorn', '09:01:40', "an agent's own reply", undefined, {parent: task});
    // A command the person types is stored as the skill's whole text, and as typed beside it.
    const typedAs = blocks => ({
      'chisel/client-message-id': 'b1',
      'chisel/acp-content-blocks': blocks
    });
    typed('cliff-unicorn', '09:02:00', '# /wrap\n\nWhat the skill says. keep it short', {
      parent: reply,
      extensions: typedAs([
        {type: 'text', text: '/program-clerk:wrap keep it short'},
        {type: 'image'}
      ])
    });
    add('cliff-unicorn', '09:03:00', 'user', 'echo typed with !', {is_user_input: true});
    add('cliff-unicorn', '09:04:00', 'user', 'added by devin -c -p', {is_user_input: true});
    // Devin stores the context again: the same messages in new nodes.
    const again = typed('cliff-unicorn', '09:01:00', 'compare first', {id: 'one'});
    typed(
      'cliff-unicorn',
      '09:05:00',
      [{type: 'text', text: 'as in this picture'}, {type: 'image'}],
      {
        parent: again
      }
    );
    open('zany-stove', '09:20:00');
    add('zany-stove', '09:20:00', 'user', 'by a program', {is_user_input: true});
    open('polar-meal', '09:30:00', `${top}-two`);
    typed('polar-meal', '09:30:00', 'elsewhere');
    open('grape-brownie', '09:40:00', join(top, 'lib'));
    typed('grape-brownie', '09:40:00', 'in a folder');
    open(CURRENT, '09:50:00');
    typed(CURRENT, '09:50:00', 'this session');

    t.deepEqual(wordsOf(home), [
      [
        'cliff-unicorn',
        ['', 'compare first'],
        ['Which port?', '/program-clerk:wrap keep it short'],
        ['Which port?', 'as in this picture']
      ],
      ['grape-brownie', ['', 'in a folder']]
    ]);
    const isPersons = id => devin.isPersons({id}, [top], env);
    t.deepEqual(['cliff-unicorn', 'zany-stove'].map(isPersons), [true, false]);
    const last = since =>
      lastTypedSince(since, {reader: devin, tops: [top], current: CURRENT, env});
    t.equal(last('2026-12-10T09:49:00Z'), 'this session');
    t.equal(last('2026-12-10T09:51:00Z'), '');
  } finally {
    done();
  }
});

test('Devin: a session read to its end is not read again', SQLITE, t => {
  const home = homeOf();
  const {open, typed, done} = home;
  try {
    open('cliff-unicorn', '09:01:00');
    typed('cliff-unicorn', '09:01:00', 'compare first');
    const [{id, changed}] = found(home).sessions;
    t.equal(
      changed,
      '2026-12-10T09:01:00.999Z',
      'Devin keeps whole seconds, and the message came in it'
    );
    t.deepEqual(found(home, {read: {[id]: changed}}).sessions, []);
  } finally {
    done();
  }
});

test('Devin: what a run used, each request once, the agents apart', SQLITE, t => {
  const home = homeOf();
  const {env, open, add, typed, answer, done} = home;
  try {
    open(CURRENT, '10:00:00');
    const first = typed(CURRENT, '09:50:00', 'before');
    answer(CURRENT, '09:50:10', 'early', [5, 5, 5], {parent: first});
    const next = typed(CURRENT, '10:00:00', 'go', {parent: first});
    answer(CURRENT, '10:00:10', 'a', [100, 900, 10], {parent: next, request_id: 'r1'});
    answer(CURRENT, '10:00:11', 'a', [100, 900, 10], {parent: next, request_id: 'r1'});
    for (const agent of ['one', 'two']) {
      const task = add(CURRENT, '10:00:20', 'user', 'read', {source: 'subagent_task', id: agent});
      const used = answer(CURRENT, '10:00:30', '', [40, 60, 4], {
        parent: task,
        generation_model: 'swe-1-6-slow'
      });
      answer(CURRENT, '10:00:40', 'done', [10, 90, 6], {
        parent: used,
        generation_model: 'swe-1-6-slow'
      });
    }
    add(CURRENT, '10:00:50', 'assistant', 'it failed', {request_id: null, metrics: null});
    t.deepEqual(devin.usageSince('2026-12-10T10:00:00.000Z', env), [
      {
        ...{who: 'session', model: 'swe-2-flash-medium', calls: 1},
        ...{input: 1000, cacheWrite: 0, cacheRead: 900, output: 10}
      },
      {
        ...{who: 'agents', model: 'swe-1-6-slow', calls: 4},
        ...{input: 400, cacheWrite: 0, cacheRead: 300, output: 20, agents: 2}
      }
    ]);
    t.equal(devin.usageSince('', {...env, DEVIN_SESSION_ID: 'no-such'}), null, 'no record of it');
  } finally {
    done();
  }
});

test("Devin: no database, a model for one run, and the person's rules", SQLITE, async t => {
  const home = homeOf();
  const {top, env, done} = home;
  try {
    const none = {...env, CHISEL_SESSION_DB: join(home.home, 'none.db')};
    t.deepEqual(devin.sessionsFor([top], none), []);
    const ask = () => t.fail("the account's default can't be passed on, so it is not read");
    const harness = callerOf([], env);
    const chosen = named => modelFor(ask, {harness, job: 'reflect', named, env});
    t.deepEqual(await chosen(undefined), {model: '', from: 'person'});
    t.deepEqual(await chosen('current'), {model: '', from: 'person'});
    await t.rejects(chosen('swe-2-high'), /agent\.subagent_model/);
    const put = (folder, name) => {
      mkdirSync(folder, {recursive: true});
      writeFileSync(join(folder, name), 'x\n');
    };
    put(join(home.home, '.devin', 'rules'), 'mine.md');
    for (const tool of ['.devin', '.windsurf']) {
      put(join(top, tool), 'global_rules.md');
      put(join(top, tool, 'rules'), 'api.md');
    }
    put(join(top, '.cursor', 'rules'), 'ui.mdc');
    const own = {...env, HOME: home.home, USERPROFILE: home.home};
    const names = () => devin.ruleFiles(top, own).map(([name]) => name);
    t.deepEqual(names(), [
      ...['~/.config/devin/AGENTS.md', '~/.claude/CLAUDE.md'],
      ...['~/.devin/global_rules.md', '~/.devin/rules/mine.md'],
      ...['AGENTS.md', 'AGENTS.local.md', 'AGENT.md', 'CLAUDE.md', '.windsurfrules'],
      ...['.devin/global_rules.md', '.devin/rules/api.md', '.windsurf/rules/api.md'],
      '.cursor/rules/ui.mdc'
    ]);
    removeAll(join(top, '.devin'));
    t.ok(names().includes('.windsurf/global_rules.md'), "with none of Devin's own");
  } finally {
    done();
  }
});

test("Devin's package has the plugin's agents in Devin's form, and no lead for a sweep", t => {
  // A checkout on Windows has its own line ends.
  const textOf = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  const folder = join(ROOT, 'devin/program-clerk/agents');
  t.deepEqual(readdirSync(folder).sort(), ['reflect.md', 'sweep-tools.md', 'sweep.md']);
  const tools = {};
  for (const name of readdirSync(folder)) {
    const source = textOf(join(ROOT, 'plugins/program-clerk/agents', name));
    const agent = devinAgent(source);
    t.equal(textOf(join(folder, name)), agent, `${name}: run npm run packages`);
    t.equal(devinAgent(source.replaceAll('\n', '\r\n')), agent, 'whatever its line ends');
    const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(agent);
    t.doesNotMatchString(
      head,
      /^(?:model|effort|omitClaudeMd|tools):/m,
      "nothing of Claude Code's"
    );
    t.ok(source.endsWith(body), 'its rules as they are');
    tools[name] = /^allowed-tools:\n((?:  - .+\n?)+)$/m.exec(head)?.[1].match(/\w+(?=\n|$)/g);
  }
  t.deepEqual(tools['reflect.md'], ['read', 'write']);
  t.deepEqual(tools['sweep.md'], ['exec', 'read', 'write']);
  t.equal(tools['sweep-tools.md'], undefined, "a list would cost it the account's tools");
});

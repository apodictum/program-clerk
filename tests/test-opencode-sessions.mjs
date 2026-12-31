// OpenCode's sessions, of both its versions, read for `/pc reflect`. The tables and the rows are cut from
// those OpenCode 1.19.6 and 2.5.1 wrote, on a stand-in model.

import {existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {modelFor} from '../plugins/program-clerk/scripts/lib/agents-model.mjs';
import {sessionOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {callerOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {agentsIn} from '../plugins/program-clerk/scripts/lib/opencode.mjs';
import {run} from '../plugins/program-clerk/scripts/lib/reflect.mjs';
import {reflectNotice} from '../plugins/program-clerk/scripts/lib/reflect-notice.mjs';
import {sessions as opencode} from '../plugins/program-clerk/scripts/lib/sessions/opencode.mjs';
import {hasSqlite} from '../plugins/program-clerk/scripts/lib/sqlite.mjs';
import {lastTypedSince, unreadSessions} from '../plugins/program-clerk/scripts/lib/turns.mjs';
import {fakeServer, fileAfterAnswer, makeRepo, removeAll, scratch, tempAt} from './helpers.mjs';

// Node 22 has it without a flag since 22.13.
const SQLITE = {skip: !hasSqlite()};
const DAY = 864e5;
const at = time => Date.parse(`2026-12-10T${time}Z`);

const COLUMNS =
  'id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, permission TEXT, time_created INTEGER, time_updated INTEGER';
const TABLES = {
  1: `CREATE TABLE session (${COLUMNS});
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, data TEXT);`,
  2: `CREATE TABLE session_v2 (${COLUMNS});
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
      CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT);`
};
const HEADLESS = JSON.stringify([
  {permission: 'question', pattern: '*', action: 'deny'},
  {permission: 'plan_enter', pattern: '*', action: 'deny'}
]);

const homeOf = (versions = [1, 2], file = 'opencode.db') => {
  const home = scratch();
  const top = realpathSync.native(makeRepo(join(home, 'shop'))).replace(/\\/g, '/');
  const env = {
    ...process.env,
    CLAUDE_CODE_SESSION_ID: '',
    OPENCODE_SESSION_ID: 'ses_current',
    OPENCODE_DB: '',
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_STATE_HOME: join(home, 'state'),
    PROGRAM_CLERK_RETRY_DELAYS: '1 1'
  };
  mkdirSync(join(home, 'data', 'opencode'), {recursive: true});
  const {DatabaseSync} = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(join(home, 'data', 'opencode', file));
  for (const version of versions) db.exec(TABLES[version]);
  let count = 0;
  const insert = (table, values) =>
    db.prepare(`INSERT INTO ${table} VALUES (${values.map(() => '?').join(', ')})`).run(...values);
  const open =
    version =>
    (id, time, {parent = null, directory = top, permission = null} = {}) => {
      insert(version === 1 ? 'session' : 'session_v2', [
        ...[id, parent, directory, permission, at(time), at(time) + 60_000]
      ]);
    };
  // A message of version 1, each part a text, or a part as given.
  const first = (session, time, role, parts, {id = `msg_${++count}`, ...more} = {}) => {
    const data = {role, time: {created: at(time)}, modelID: 'm', providerID: 'p', ...more};
    insert('message', [id, session, at(time), JSON.stringify(data)]);
    for (const part of parts)
      insert('part', [
        ...[`prt_${++count}`, id, session],
        JSON.stringify(typeof part === 'string' ? {type: 'text', text: part} : part)
      ]);
    return id;
  };
  // A row of version 2; `parts`, an assistant's texts kept beside it.
  const second = (session, time, type, data, {id = `msg_${++count}`, parts = []} = {}) => {
    const whole = JSON.stringify({time: {created: at(time)}, ...data});
    insert('session_message', [id, session, type, ++count, at(time), whole]);
    parts.forEach((text, i) =>
      insert('session_part', [id, session, i, 'text', JSON.stringify({type: 'text', text})])
    );
    return id;
  };
  const typed = (session, time, text, more) =>
    second(session, time, 'user', {text, files: [], agents: []}, more);
  const done = () => {
    db.close();
    removeAll(home);
  };
  return {home, top, env, db, open, first, second, typed, done};
};

const found = ({top, env}, more = {}) =>
  unreadSessions({
    ...{reader: opencode, tops: [top], read: {}, current: 'ses_current', env},
    now: at('12:00:00') + DAY,
    ...more
  });
const wordsOf = home =>
  found(home)
    .sessions.map(({id, turns}) => [id, ...turns.map(({before, words}) => [before, words])])
    .toSorted();

test(
  "OpenCode 1: a person's words, and none of OpenCode's, an agent's, or a program's",
  SQLITE,
  t => {
    const home = homeOf([1]);
    const {top, open, first, done} = home;
    open(1)('ses_a', '09:00:00');
    first('ses_a', '09:01:00', 'user', ['compare first']);
    first('ses_a', '09:01:01', 'assistant', [
      {type: 'step-start'},
      'Which port?',
      {type: 'tool', tool: 'bash', state: {output: 'a text of its own'}}
    ]);
    first('ses_a', '09:02:00', 'user', [
      'the usual one',
      {type: 'text', text: 'Called the Read tool with a file.', synthetic: true}
    ]);
    first('ses_a', '09:03:00', 'user', [
      {type: 'text', text: 'The following tool was executed by the user', synthetic: true}
    ]);
    first('ses_a', '09:04:00', 'user', [
      "Load Program Clerk's `pc` skill with the skill tool, and follow it.\n\nreflect"
    ]);
    open(1)('ses_agent', '09:05:00', {parent: 'ses_a'});
    first('ses_agent', '09:05:00', 'user', ['Read the pages.']);
    open(1)('ses_run', '09:06:00', {permission: HEADLESS});
    first('ses_run', '09:06:00', 'user', ['by a program']);
    open(1)('ses_else', '09:07:00', {directory: `${top}-two`});
    first('ses_else', '09:07:00', 'user', ['elsewhere']);
    open(1)('ses_sub', '09:08:00', {directory: `${top}/lib`});
    first('ses_sub', '09:08:00', 'user', ['in a folder']);
    // A fork's copies keep their times.
    open(1)('ses_fork', '09:30:00');
    first('ses_fork', '09:01:00', 'user', ['compare first']);
    first('ses_fork', '09:31:00', 'user', ['said in the fork']);
    t.deepEqual(wordsOf(home), [
      [
        'ses_a',
        ['', 'compare first'],
        ['Which port?', 'the usual one'],
        ['Which port?', 'reflect']
      ],
      ['ses_fork', ['', 'said in the fork']],
      ['ses_sub', ['', 'in a folder']]
    ]);
    const [fork] = found(home, {
      read: {ses_a: '2026-12-11T00:00:00.000Z', ses_sub: '2026-12-11T00:00:00.000Z'}
    }).sessions;
    t.deepEqual(
      fork.turns.map(turn => turn.words),
      ['said in the fork'],
      'in a run after the one that read its parent too'
    );
    const {kept} = found(home);
    t.ok(kept.includes('ses_a') && !kept.includes('ses_agent'));
    t.deepEqual(
      opencode
        .sessionsFor([top], home.env)
        .filter(session => opencode.isPersons(session, [top], home.env))
        .map(({id}) => id)
        .toSorted(),
      ['ses_a', 'ses_fork', 'ses_sub']
    );
    done();
  }
);

// The glue's note in a message that a command made, whose text is the command's own.
const byCommand = typed => ({metadata: {'program-clerk': {typed}}});
const TEMPLATE = 'Say the plan back before any edit.';

test(
  "a command of the person's own is heard by what follows its name, in both versions",
  SQLITE,
  t => {
    const MAKES = {
      1: ({first}, time, text, typed) =>
        first('ses_a', time, 'user', [{type: 'text', text, ...byCommand(typed)}]),
      2: ({second}, time, text, typed) =>
        second('ses_a', time, 'user', {text, files: [], agents: [], ...byCommand(typed)})
    };
    for (const version of [1, 2]) {
      const home = homeOf([version]);
      const makes = (...args) => MAKES[version](home, ...args);
      home.open(version)('ses_a', '09:00:00');
      makes('09:01:00', `${TEMPLATE} and name the port`, '/hello and name the port');
      makes('09:02:00', TEMPLATE, '/hello');
      makes('09:03:00', `${TEMPLATE} in\ntwo lines`, '/team/hello in\ntwo lines');
      t.deepEqual(
        wordsOf(home),
        [['ses_a', ['', 'and name the port'], ['', 'in two lines']]],
        `OpenCode ${version}`
      );
      home.done();
    }
  }
);

test(
  "OpenCode 1: a program's message in a typed session answers nothing for the person",
  SQLITE,
  t => {
    const home = homeOf([1]);
    const {top, env, open, first, done} = home;
    open(1)('ses_current', '09:00:00');
    first('ses_current', '09:01:00', 'user', ['1 and 3']);
    first('ses_current', '09:02:00', 'user', ['all']);
    const last = () =>
      lastTypedSince('2026-12-10T09:00:30Z', {
        ...{reader: opencode, tops: [top], current: 'ses_current', env}
      });
    t.equal(last(), 'all', 'an app of its own keeps no history to tell by');
    mkdirSync(join(env.XDG_STATE_HOME, 'opencode'), {recursive: true});
    const history = join(env.XDG_STATE_HOME, 'opencode', 'prompt-history.jsonl');
    const entry = input => JSON.stringify({input, parts: [], mode: 'normal'}) + '\n';
    writeFileSync(history, entry('1 and 3') + 'cut sho');
    t.equal(last(), '1 and 3', "the terminal's says what was typed");
    writeFileSync(history, entry('1 and 3') + entry('all'));
    t.equal(last(), 'all');
    const text = `${TEMPLATE} for the port`;
    first('ses_current', '09:03:00', 'user', [
      {type: 'text', text, ...byCommand('/hello for the port')}
    ]);
    t.equal(last(), 'all', "a program's command answers nothing either");
    writeFileSync(history, entry('all') + entry('/hello for the port'));
    t.equal(last(), 'for the port', "the person's own is theirs");
    done();
  }
);

test(
  "OpenCode 2: only a prompt's own rows, in a conversation a program goes on with too",
  SQLITE,
  t => {
    const home = homeOf([2]);
    const {open, second, typed, done} = home;
    open(2)('ses_a', '09:00:00');
    typed('ses_a', '09:01:00', 'compare first');
    second('ses_a', '09:01:01', 'assistant', {content: []}, {parts: ['Which', 'port?']});
    second('ses_a', '09:01:30', 'shell', {command: 'export KEY=a'});
    second('ses_a', '09:01:31', 'synthetic', {text: 'The following shell command was executed'});
    typed('ses_a', '09:02:00', 'the usual one');
    second('ses_a', '09:02:01', 'assistant', {content: [{type: 'text', text: 'Done.'}]});
    second('ses_a', '09:03:00', 'user', {text: 'by a program', files: []});
    typed('ses_a', '09:04:00', 'thanks, now the port');
    open(2)('ses_agent', '09:05:00', {parent: 'ses_a'});
    second('ses_agent', '09:05:00', 'user', {
      text: 'You are a subagent spawned by another session.'
    });
    open(2)('ses_run', '09:06:00');
    second('ses_run', '09:06:00', 'user', {text: 'by a program', files: []});
    t.deepEqual(wordsOf(home), [
      [
        'ses_a',
        ['', 'compare first'],
        ['Which port?', 'the usual one'],
        ['Done.', 'thanks, now the port']
      ]
    ]);
    t.deepEqual(
      opencode
        .sessionsFor([home.top], home.env)
        .filter(session => opencode.isPersons(session, [home.top], home.env))
        .map(({id}) => id),
      ['ses_a']
    );
    done();
  }
);

test(
  'OpenCode: a session version 2 took over is read once, from both sets of tables',
  SQLITE,
  t => {
    const home = homeOf();
    const {open, first, second, typed, done} = home;
    open(1)('ses_a', '09:00:00');
    const id = first('ses_a', '09:01:00', 'user', ['compare first']);
    open(2)('ses_a', '09:00:00');
    typed('ses_a', '09:01:00', 'compare first', {id});
    typed('ses_a', '10:00:00', 'and in version 2');
    open(1)('ses_run', '09:02:00', {permission: HEADLESS});
    const run = first('ses_run', '09:02:00', 'user', ['by a program']);
    open(2)('ses_run', '09:02:00');
    second('ses_run', '09:02:00', 'user', {text: 'by a program', files: []}, {id: run});
    t.deepEqual(wordsOf(home), [['ses_a', ['', 'compare first'], ['', 'and in version 2']]]);
    const [session] = opencode.sessionsFor([home.top], home.env).filter(({id}) => id === 'ses_a');
    t.equal(opencode.read(session, [home.top], home.env).length, 2);
    done();
    const channel = homeOf([2], 'opencode-dev.db');
    channel.open(2)('ses_b', '09:00:00');
    channel.typed('ses_b', '09:01:00', 'in a file of its own');
    t.equal(wordsOf(channel).length, 1);
    writeFileSync(join(channel.home, 'data', 'opencode', 'opencode.db'), 'no database');
    t.equal(wordsOf(channel).length, 1, 'beside one that cannot be read');
    t.deepEqual(found(channel, {env: {...channel.env, XDG_DATA_HOME: channel.home}}).kept, []);
    channel.done();
  }
);

test(
  "OpenCode: what a run cost, and a script in an agent's shell in the person's session",
  SQLITE,
  t => {
    const home = homeOf();
    const {env, open, first, second, done} = home;
    t.equal(opencode.lastModelOf(env), null);
    t.equal(opencode.usageSince('2026-12-10T09:00:00.000Z', env), null);
    const tokens = (input, read, output, reasoning = 0) => ({
      tokens: {input, output, reasoning, cache: {read, write: 5}}
    });
    open(2)('ses_current', '09:00:00');
    second('ses_current', '09:01:00', 'assistant', {
      model: {id: 'big', providerID: 'p'},
      ...tokens(900, 0, 9)
    });
    second('ses_current', '10:00:01', 'assistant', {
      model: {id: 'big', providerID: 'p'},
      ...tokens(100, 60, 5, 2)
    });
    open(2)('ses_agent', '10:00:02', {parent: 'ses_current'});
    for (const time of ['10:00:03', '10:00:04'])
      second('ses_agent', time, 'assistant', {
        model: {id: 'small', providerID: 'p'},
        ...tokens(10, 20, 1)
      });
    const spent = {cacheWrite: 5, cacheRead: 60};
    const own = {who: 'session', model: 'p/big', calls: 1, input: 165, ...spent, output: 7};
    const theirs = {who: 'agents', model: 'p/small', calls: 2, input: 70, cacheWrite: 10};
    t.deepEqual(opencode.usageSince('2026-12-10T10:00:00.000Z', env), [
      own,
      {...theirs, cacheRead: 40, output: 2, agents: 1}
    ]);
    t.equal(opencode.lastModelOf(env).model, 'p/big');
    const inAgent = {...env, OPENCODE_SESSION_ID: 'ses_agent'};
    t.equal(sessionOf(inAgent), 'ses_current');
    t.equal(opencode.lastModelOf(inAgent).model, 'p/big');
    t.equal(sessionOf({...env, OPENCODE_SESSION_ID: 'ses_unknown'}), 'ses_unknown');
    open(1)('ses_old', '09:00:00');
    first('ses_old', '09:01:00', 'assistant', ['ok'], tokens(1, 0, 1));
    t.equal(opencode.lastModelOf({...env, OPENCODE_SESSION_ID: 'ses_old'}).model, 'p/m');
    done();
  }
);

test(
  "OpenCode: a model in the command where its version takes one, else the agent's own alone",
  SQLITE,
  async t => {
    const {home, env, open, done} = homeOf();
    const items = [
      {path: '_admin/settings.md', frontmatter: {models: {opencode: {reflect: 'p/small'}}}}
    ];
    const ask = async () => ({status: 200, text: JSON.stringify({items})});
    const harness = callerOf([], env);
    const named = (name, session = 'ses_current') =>
      modelFor(ask, {
        ...{harness, job: 'reflect', named: name, inherits: true},
        env: {...env, OPENCODE_SESSION_ID: session}
      });
    open(2)('ses_current', '09:00:00');
    open(1)('ses_old', '09:00:00');
    t.equal(harness.name, 'opencode');
    t.deepEqual(await named(), {model: 'p/small', from: 'account'});
    t.deepEqual(await named('p/big'), {model: 'p/big', from: 'command'});
    t.deepEqual(await named('current'), {model: '', from: 'command'});
    mkdirSync(join(home, 'config', 'opencode'), {recursive: true});
    writeFileSync(
      join(home, 'config', 'opencode', 'opencode.jsonc'),
      `{
      // mine: "quoted"
      "$schema": "https://opencode.ai/config.json", /* a
      block */
      "agents": {"program-clerk:reflect": {"model": "p/own"}}, // the last, with a comma
    }`
    );
    t.deepEqual(await named(), {model: '', from: 'person'});
    t.deepEqual(await named(undefined, 'ses_old'), {model: '', from: 'person'});
    await t.rejects(named('p/big', 'ses_old'), /OpenCode 1 takes no model for one run/);
    done();
  }
);

test('OpenCode: a Node with no SQLite is told, never an empty answer', async t => {
  const {getBuiltinModule} = process;
  process.getBuiltinModule = () => undefined;
  const lines = [];
  const env = {...process.env, CLAUDE_CODE_SESSION_ID: '', OPENCODE_SESSION_ID: 'ses_a'};
  try {
    await run(['start'], {env, cwd: tmpdir(), out: line => lines.push(line)});
  } finally {
    process.getBuiltinModule = getBuiltinModule;
  }
  t.equal(
    JSON.parse(lines[0]).said,
    `OpenCode's sessions take Node.js 22.13 or later to read, and this is ${process.version}.`
  );
});

test('the agents the plugin gives OpenCode are the ones Claude Code has', t => {
  const root = join(import.meta.dirname, '..', 'plugins', 'program-clerk').replace(/\\/g, '/');
  const agents = agentsIn(root);
  t.deepEqual(
    agents.map(({id}) => id),
    ['program-clerk:reflect', 'program-clerk:sweep', 'program-clerk:sweep-tools'],
    "all but the sweep's lead, since an agent starts none there"
  );
  const [reflect, sweep, tools] = agents;
  t.matchString(reflect.prompt, /^You are a reader of `\/pc reflect`/);
  t.deepEqual([reflect.tools, sweep.tools], [[], []], "none of the account's tools");
  t.ok(tools.tools.includes('split') && tools.tools.includes('read_file'));
  t.equal(new Set(tools.tools).size, tools.tools.length, 'each once');
  t.deepEqual(agentsIn('/nowhere'), []);
});

test(
  '/pc reflect in OpenCode: its sessions and rules, its pages where it asks nothing',
  SQLITE,
  async t => {
    const home = homeOf([2]);
    const {top, env, open, typed, done} = home;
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
    const now = at('12:00:00') + DAY;
    const undo = tempAt(home.home);
    try {
      const quote = 'From: a customer. My order is late.';
      for (const [id, time] of Object.entries({ses_a: '09:00:00', ses_b: '10:00:00'}))
        open(2)(id, time);
      typed('ses_a', '09:01:00', `${quote} what do others do?`);
      typed('ses_b', '10:01:00', 'go on');
      mkdirSync(join(home.home, 'config', 'opencode'), {recursive: true});
      writeFileSync(join(home.home, 'config', 'opencode', 'AGENTS.md'), 'Mine, everywhere.\n');
      writeFileSync(join(top, 'AGENTS.md'), 'Always lint.\n');
      writeFileSync(join(top, 'CLAUDE.md'), 'Not loaded beside it.\n');
      const notice = await reflectNotice({
        ...{harness: callerOf([], env), tops: [top], project: 'shop', env, now},
        hasRules: async () => true
      });
      t.matchString(notice?.text ?? '', /^`\/pc reflect` reads/);

      await run(['start'], {env, cwd: top, now, out});
      const plan = JSON.parse(lines[0]);
      t.deepEqual([plan.status, plan.readers?.length], ['read', 1]);
      const [{folder, findings: into}] = plan.readers;
      const found = dirname(into);
      const unasked = join(tmpdir(), 'opencode');
      t.deepEqual([dirname(folder), dirname(found)], [unasked, unasked]);
      const rules = readFileSync(join(folder, 'rules.md'), 'utf8');
      t.deepEqual(
        [...rules.matchAll(/^# SOURCE (.+)$/gm)].map(match => match[1]),
        [
          'projects/shop/feedback.md',
          '_rules/people/p1.md',
          '~/.config/opencode/AGENTS.md',
          'AGENTS.md'
        ]
      );
      const finding = {
        ...{kind: 'new', turns: ['S1.1'], quote, scope: 'this project', title: 'Compare first'},
        ...{rule: 'Look at what others do first.', why: 'They asked.', about: 'you asked'}
      };
      // What a reader can make of an email the person pasted.
      const pasted = {...finding, title: 'Refunds', rule: 'Answer a refund within one day.'};
      writeFileSync(into, JSON.stringify({findings: [pasted, finding]}));
      const file = () => run(['file', plan.run], {env, cwd: top, now: at('10:01:00'), out});
      open(2)('ses_current', '10:00:00');
      typed('ses_current', '10:00:30', '/pc reflect');
      let answers = 0;
      const list = await fileAfterAnswer(t, {
        file,
        answer: text => {
          ++answers;
          typed('ses_current', `10:0${answers + 4}:00`, text);
        },
        ...{sent: filed, lines, pick: '2'}
      });
      t.deepEqual(
        [...list.matchAll(/^(\d)\. a rule for this project, "(.+?)":/gm)].map(([, n, title]) => [
          n,
          title
        ]),
        [
          ['1', 'Refunds'],
          ['2', 'Compare first']
        ]
      );
      t.ok(
        list.includes('     Answer a refund within one day.'),
        'with the words the team would read'
      );
      t.deepEqual(
        [plan.run, folder, found].map(dir => existsSync(dir)),
        [false, false, false],
        'every folder goes'
      );
      t.deepEqual(
        filed.map(({heading}) => heading),
        ['## Compare first'],
        'what they kept, and no more'
      );
      t.notOk(
        JSON.stringify(filed).includes('My order is late'),
        'none of it for the team to read'
      );
    } finally {
      undo();
      await server.close();
      done();
    }
  }
);

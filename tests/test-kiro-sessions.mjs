// Kiro's sessions, read for `/pc reflect`. The rows are cut from those Kiro CLI 3.11.1 wrote.

import {mkdirSync, realpathSync, renameSync, utimesSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {modelFor} from '../plugins/program-clerk/scripts/lib/agents-model.mjs';
import {callerOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {readerOf} from '../plugins/program-clerk/scripts/lib/sessions/index.mjs';
import {sessions as kiro} from '../plugins/program-clerk/scripts/lib/sessions/kiro.mjs';
import {lastTypedSince, unreadSessions} from '../plugins/program-clerk/scripts/lib/turns.mjs';
import {makeRepo, removeAll, scratch} from './helpers.mjs';

const CURRENT = 'sess_9dc311b2-7a5e-4ef6-ae11-1834f0612eeb';
const idOf = n => `sess_59b4b5cd-e989-49cb-a168-32db24a3cb5${n}`;
const timeOf = time => `2026-12-10T${time}.000Z`;
const NOW = Date.parse('2026-12-11T12:00:00Z');

const put = (file, text) => {
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, text);
};

// Kiro's note that a job ended, a message from another agent, what it says once it gave a steered one to
// the model, and the mark that it did.
const notice = (content, more = {}) => ({
  content,
  source: 'steer',
  _meta: {kiro: {notification: {kind: 'system-notification', status: 'success', ...more}}}
});
const injected = content => ({
  content: `[LIVE STEERING - New message from user]\n\n${content}`,
  _meta: {
    kiro: {syntheticUserMessageReason: 'steering-injection', steeringConsumedIds: ['steer-1']}
  }
});
const cleared = {content: '', source: 'steer', _meta: {kiro: {steeringClearedIds: ['steer-1']}}};

const homeOf = () => {
  const home = scratch();
  const top = realpathSync.native(makeRepo(join(home, 'shop')));
  const root = join(home, '.kiro');
  const env = {
    ...process.env,
    ...{CLAUDE_CODE_SESSION_ID: '', HOME: home, USERPROFILE: home, KIRO_HOME: ''},
    KIRO_SESSION_ID: CURRENT
  };
  const folderOf = id => join(root, 'sessions', 'b2a49bf0f826ea47', id);
  return {
    home,
    top,
    root,
    env,
    folderOf,
    open: (id, rows, about = {}) => {
      const file = join(folderOf(id), 'messages.jsonl');
      const lines = rows.map(([time, type, more]) =>
        JSON.stringify({
          id: 'r',
          timestamp: timeOf(time),
          payload: {type, ...(typeof more === 'string' ? {content: more} : more)}
        })
      );
      put(file, lines.join('\n') + '\n');
      const last = new Date(timeOf(rows.at(-1)[0]));
      utimesSync(file, last, last);
      put(
        join(folderOf(id), 'session.json'),
        JSON.stringify({id, workspacePaths: [top], rootPaths: [top], ...about}, null, 2)
      );
    },
    typed: (id, ...entries) =>
      put(join(root, 'sessions', 'cli', `${id}.history`), entries.join('\n')),
    done: () => removeAll(home)
  };
};

const unread = ({top, env}) =>
  unreadSessions({reader: kiro, tops: [top], read: {}, current: CURRENT, env, now: NOW});
const wordsOf = home =>
  unread(home)
    .sessions.map(({id, turns}) => [id, ...turns.map(({before, words}) => [before, words])])
    .toSorted();

test("Kiro: a person's words, and none of Kiro's own, a program's, or an agent's", t => {
  const home = homeOf();
  const {top, env, root, open, typed, done} = home;
  try {
    t.equal(readerOf(callerOf([], env), env), null, 'a session with no history of its prompt');
    open(CURRENT, [['10:00:00', 'user', '/pc reflect']]);
    typed(CURRENT, '/pc reflect');
    t.equal(readerOf(callerOf([], env), env), kiro);

    open(idOf(1), [
      ['09:00:00', 'session_start', 'the system prompt'],
      ['09:01:00', 'user', 'compare first\nin C:\\new\\table'],
      ['09:01:01', 'turn_start', {turnId: 't'}],
      ['09:01:02', 'assistant', 'Which port?'],
      ['09:01:03', 'tool_call', {toolName: 'execute_bash', args: {command: 'ls'}}],
      ['09:01:04', 'tool_result', 'a.txt'],
      ['09:01:05', 'user', notice('[JOB NOTIFICATION]\n\nIt ended.')],
      ['09:01:06', 'user', notice('yes', {sender: 'parent', callerSessionId: idOf(2)})],
      ['09:01:07', 'user', {content: 'no Python for that', source: 'steer'}],
      [
        ...['09:01:08', 'user'],
        {
          content: 'and name the port\n\n<HOOK_INSTRUCTION>\na\n</HOOK_INSTRUCTION>',
          source: 'steer',
          _meta: {kiro: {displayText: 'and name the port'}}
        }
      ],
      ['09:01:09', 'user', injected('no Python for that')],
      ['09:01:10', 'user', cleared],
      ['09:02:01', 'assistant', 'Done.'],
      ['09:03:00', 'user', 'yes']
    ]);
    typed(idOf(1), 'compare first\\nin C:\\new\\table', '/usage', 'yes', 'compare firsthand');
    open(idOf(2), [['09:10:00', 'user', 'Read the pages.']], {parentSessionId: idOf(1)});
    typed(idOf(2), 'Read the pages.');
    open(idOf(3), [
      ['09:20:00', 'user', 'by a program'],
      ['09:20:01', 'user', {content: 'and by it again', source: 'steer'}]
    ]);
    open(idOf(4), [['09:30:00', 'user', 'elsewhere']], {workspacePaths: [join(top, '..')]});
    typed(idOf(4), 'elsewhere');
    open(idOf(5), [['09:40:00', 'user', 'further in']], {workspacePaths: [join(top, 'src')]});
    typed(idOf(5), 'further in');
    mkdirSync(join(root, 'sessions', 'b2a49bf0f826ea47', idOf(6)));
    // A message with no text is in no history.
    open(idOf(7), [
      ['09:50:00', 'user', ''],
      ['09:50:01', 'user', {content: 'and by it again', source: 'steer'}]
    ]);

    t.deepEqual(wordsOf(home), [
      [
        idOf(1),
        ['', 'compare first in C:\\new\\table'],
        ['Which port?', 'no Python for that'],
        ['Which port?', 'and name the port'],
        ['Done.', 'yes']
      ],
      [idOf(5), ['', 'further in']]
    ]);
    const isPersons = new Map(
      kiro.sessionsFor([top], env).map(s => [s.id, kiro.isPersons(s, [top], env)])
    );
    t.deepEqual(
      [1, 2, 3, 4, 5, 6, 7].map(n => isPersons.get(idOf(n))),
      [true, undefined, false, undefined, true, undefined, false]
    );
  } finally {
    done();
  }
});

test("Kiro: one history for every session, and a folder of the person's own", t => {
  const home = homeOf();
  const {top, env, root, open, done} = home;
  try {
    open(idOf(1), [['09:00:00', 'user', 'typed']]);
    open(idOf(2), [['09:10:00', 'user', 'by a program']]);
    put(join(root, '.cli_bash_history'), 'typed\n/chat new\n/pc reflect\n');
    t.equal(readerOf(callerOf([], env), env), kiro);
    t.deepEqual(wordsOf(home), [[idOf(1), ['', 'typed']]]);
    const own = join(home.home, 'work');
    renameSync(root, own);
    t.deepEqual(wordsOf(home), []);
    t.deepEqual(wordsOf({top, env: {...env, KIRO_HOME: own}}), [[idOf(1), ['', 'typed']]]);
  } finally {
    done();
  }
});

test("Kiro: the person's latest message, the model, and the files of rules", async t => {
  const home = homeOf();
  const {top, root, env, open, typed, done} = home;
  try {
    const picked = since =>
      lastTypedSince(timeOf(since), {reader: kiro, tops: [top], current: CURRENT, env});
    open(CURRENT, [
      ['10:00:00', 'user', '/pc reflect'],
      ['10:01:00', 'assistant', 'Which?'],
      ['10:02:00', 'user', '1, 3'],
      ['10:03:00', 'user', notice('all')]
    ]);
    typed(CURRENT, '/pc reflect', '1, 3');
    t.equal(picked('10:00:30'), '1, 3');
    t.equal(picked('10:02:30'), '', "Kiro's own note is no pick");

    const harness = callerOf([], env);
    const model = named => modelFor(null, {harness, job: 'reflect', named, env});
    t.deepEqual(await model(), {model: '', from: 'person'});
    await t.rejects(model('auto'), 'no call names a model');
    t.equal(kiro.usageSince(timeOf('10:00:00'), env), null, 'Kiro keeps no tokens');

    for (const file of ['b.md', 'a/c.md', 'notes.txt']) put(join(root, 'steering', file), 'x');
    put(join(top, '.kiro', 'steering', 'tech.md'), 'x');
    t.deepEqual(
      kiro.ruleFiles(top, env).map(([name]) => name),
      ['~/.kiro/steering/a/c.md', '~/.kiro/steering/b.md', '.kiro/steering/tech.md', 'AGENTS.md']
    );
  } finally {
    done();
  }
});

// grok's sessions, read for `/pc reflect`. The files and their rows are cut from those that grok 2.0.25 wrote.

import {mkdirSync, realpathSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {modelFor} from '../plugins/program-clerk/scripts/lib/agents-model.mjs';
import {sessionOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {callerOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {readerOf} from '../plugins/program-clerk/scripts/lib/sessions/index.mjs';
import {isIdle, sessions as grok} from '../plugins/program-clerk/scripts/lib/sessions/grok.mjs';
import {SETTINGS_PATH} from '../plugins/program-clerk/scripts/lib/settings.mjs';
import {lastTypedSince, unreadSessions} from '../plugins/program-clerk/scripts/lib/turns.mjs';
import {makeRepo, removeAll, scratch} from './helpers.mjs';

const idOf = n => `927f0df0-382a-45c9-9f21-4ce30faa80a${n}`;
const CURRENT = idOf(9);
const at = time => `2026-12-22T${time}.779559799Z`;

const homeOf = () => {
  const home = scratch();
  const top = realpathSync.native(makeRepo(join(home, 'shop')));
  const root = join(home, 'grok');
  const prompts = new Map();
  const env = {
    ...process.env,
    ...{CLAUDE_CODE_SESSION_ID: '', GROK_HOME: root, GROK_SESSION_ID: CURRENT}
  };
  const put = (file, text) => {
    mkdirSync(join(file, '..'), {recursive: true});
    writeFileSync(file, text);
  };
  return {
    home,
    root,
    top,
    env,
    // A session none of whose turns has finished has no `updatedAtMs`.
    open: (id, time, {directory = top, files = {}, answered = true} = {}) => {
      const folder = join(root, 'agent-host', 'sessions', id);
      const about = {
        ...{schemaVersion: 1, sessionId: id, origin: 'host-native', title: 'a title'},
        ...{createdAtMs: Date.parse(at('09:00:00')), workspacePaths: [directory]},
        ...(answered && {updatedAtMs: Date.parse(at(time))})
      };
      put(join(folder, 'meta.json'), JSON.stringify(about));
      for (const [name, text] of Object.entries(files)) put(join(folder, name), text);
    },
    sent: (session_id, time, prompt, {is_bash = false, folder = '%2Fshop'} = {}) => {
      const rows = [
        ...(prompts.get(folder) ?? []),
        {timestamp: at(time), session_id, prompt, is_bash}
      ];
      prompts.set(folder, rows);
      put(
        join(root, 'sessions', folder, 'prompt_history.jsonl'),
        rows.map(row => JSON.stringify(row) + '\n').join('')
      );
    },
    // Each row's role, and its text or its parts.
    transcript: (id, rows, project = 'home-tester-shop') =>
      put(
        join(root, 'agent-host', 'projects', project, 'agent-transcripts', id, `${id}.jsonl`),
        rows
          .map(([role, text]) => {
            const content = typeof text === 'string' ? [{type: 'text', text}] : text;
            return JSON.stringify({role, message: {content}}) + '\n';
          })
          .join('')
      ),
    // grok files an agent under what started it, the session or another agent.
    agent: (parent, id, rows) =>
      put(
        join(
          ...[root, 'agent-host', 'projects', 'home-tester-shop', 'agent-transcripts'],
          ...[parent, 'subagents', `${id}.jsonl`]
        ),
        rows.map(row => JSON.stringify(row) + '\n').join('')
      ),
    done: () => removeAll(home)
  };
};
const LINUX = {skip: process.platform !== 'linux'};
const asked = text => ['user', `<user_query>\n${text}\n</user_query>`];

const found = ({top, env}, more = {}) =>
  unreadSessions({
    ...{reader: grok, tops: [top], read: {}, current: CURRENT, env},
    now: Date.parse('2026-12-23T12:00:00Z'),
    ...more
  });
const wordsOf = home =>
  found(home)
    .sessions.map(({id, turns}) => [id, ...turns.map(({before, words}) => [before, words])])
    .toSorted();

test(
  'grok: a prompt is found in its place whatever spaces it holds, and one cut short takes little time',
  LINUX,
  t => {
    const home = homeOf();
    const {open, sent, transcript, done} = home;
    try {
      const wide = `a${' '.repeat(65_536)}b`;
      open(idOf(1), '09:09:00');
      sent(idOf(1), '09:01:00', `  ${wide}\n`);
      sent(idOf(1), '09:02:00', 'the second');
      transcript(idOf(1), [
        ['user', `<user_query>\n${' '.repeat(4096)}`],
        ['assistant', 'First.'],
        asked(`  ${wide}\n`),
        ['assistant', 'Second.'],
        asked('the second')
      ]);
      const from = performance.now();
      const [[, ...turns]] = wordsOf(home);
      t.ok(performance.now() - from < 2000);
      t.deepEqual(
        turns.map(([before]) => before),
        ['First.', 'Second.']
      );
    } finally {
      done();
    }
  }
);

test("grok: a person's words, and none of grok's own, a program's, or an agent's", t => {
  const home = homeOf();
  const {top, env, open, sent, transcript, done} = home;
  try {
    t.equal(readerOf(callerOf([], env), env), grok);
    open(idOf(1), '09:09:00');
    sent(idOf(1), '09:01:00', 'compare first');
    sent(idOf(1), '09:02:00', 'echo from-bang', {is_bash: true});
    sent(idOf(1), '09:03:00', 'typed while it works\nin two lines');
    transcript(idOf(1), [
      asked('compare first'),
      ['assistant', 'Which port?'],
      ['assistant', [{type: 'tool_use', id: 't1', name: 'Shell', input: {command: 'ls'}}]],
      ['user', 'Run the following command: echo from-bang'],
      ['user', '<system_reminder>\nThe helper is done: go on.\n</system_reminder>'],
      ['assistant', 'The helper is done.'],
      asked('typed while it works\nin two lines'),
      ['assistant', 'ok']
    ]);
    // Its transcript is gone, or was emptied.
    open(idOf(2), '09:20:00');
    sent(idOf(2), '09:19:00', 'ask me with it in hand');
    transcript(idOf(2), []);

    open(idOf(3), '09:30:00', {files: {'grok-headless': ''}});
    sent(idOf(3), '09:30:00', 'by a program');
    // An agent's, which nobody typed in.
    open(idOf(4), '09:31:00');
    open(idOf(5), '09:41:00', {directory: `${top}-two`});
    sent(idOf(5), '09:41:00', 'elsewhere', {folder: '%2Fshop-two'});
    open(idOf(6), '09:42:00', {directory: join(top, 'lib')});
    sent(idOf(6), '09:42:00', 'in a folder', {folder: '%2Fshop%2Flib'});
    open(CURRENT, '09:50:00');
    sent(CURRENT, '09:50:00', '1 and 3');

    t.deepEqual(wordsOf(home), [
      [
        idOf(1),
        ['', 'compare first'],
        ['The helper is done.', 'typed while it works in two lines']
      ],
      [idOf(2), ['', 'ask me with it in hand']],
      [idOf(6), ['', 'in a folder']]
    ]);
    const isPersons = n => {
      const session = grok.sessionsFor([top], env).find(({id}) => id === idOf(n));
      return session !== undefined && grok.isPersons(session, [top], env);
    };
    t.deepEqual([1, 2, 3, 4, 5].map(isPersons), [true, true, false, false, false]);
    const last = since => lastTypedSince(since, {reader: grok, tops: [top], current: CURRENT, env});
    t.equal(last('2026-12-22T09:49:00Z'), '1 and 3', 'before grok wrote any transcript');
    t.equal(last('2026-12-22T09:51:00Z'), '');
  } finally {
    done();
  }
});

test('grok: a session read to its end is not read again, and no folder of its own is no session', t => {
  const home = homeOf();
  const {root, top, env, open, sent, done} = home;
  try {
    open(idOf(1), '09:01:00');
    sent(idOf(1), '09:01:00', 'compare first');
    const [{id, changed}] = found(home).sessions;
    t.equal(changed, '2026-12-22T09:01:00.779Z');
    t.deepEqual(found(home, {read: {[id]: changed}}).sessions, []);
    mkdirSync(join(root, 'agent-host', 'sessions', idOf(2)));
    t.equal(grok.sessionsFor([top], env).length, 1, 'a folder with no record of a session');
    t.deepEqual(grok.sessionsFor([top], {...env, GROK_HOME: join(root, 'none')}), []);
  } finally {
    done();
  }
});

test('grok: a session whose first message got no answer, and one with no message', t => {
  const home = homeOf();
  const {open, sent, done} = home;
  try {
    open(idOf(1), '', {answered: false});
    sent(idOf(1), '09:01:00', 'compare first');
    open(idOf(2), '', {answered: false});
    open(idOf(3), '09:03:00');
    sent(idOf(3), '09:02:00', 'ask me after');
    t.deepEqual(wordsOf(home), [
      [idOf(1), ['', 'compare first']],
      [idOf(3), ['', 'ask me after']]
    ]);
    const {id, changed} = found(home).sessions.find(session => session.id === idOf(1));
    t.equal(changed, '2026-12-22T09:01:00.779Z');
    const read = {[id]: changed};
    t.equal(found(home, {read}).sessions.length, 1, 'read once');
    open(id, '09:05:00');
    sent(id, '09:04:00', 'and name the port');
    const [again] = found(home, {read}).sessions.filter(session => session.id === id);
    t.deepEqual(
      again.turns.map(({words}) => words),
      ['and name the port'],
      'taken up again'
    );
  } finally {
    done();
  }
});

test('grok: a prompt typed after the last turn that ended is read once', t => {
  const home = homeOf();
  const {open, sent, done} = home;
  try {
    open(idOf(1), '09:05:00');
    sent(idOf(1), '09:04:00', 'first');
    sent(idOf(1), '09:10:00', 'typed after it');
    const [{id, changed}] = found(home).sessions;
    t.equal(changed, '2026-12-22T09:10:00.779Z');
    open(id, '09:20:00');
    t.deepEqual(found(home, {read: {[id]: changed}}).sessions, [], 'its turn ended since');
    sent(id, '09:30:00', 'and after that one');
    t.deepEqual(
      found(home, {read: {[id]: '2026-12-22T09:20:00.779Z'}}).sessions.flatMap(({turns}) =>
        turns.map(({words}) => words)
      ),
      ['and after that one'],
      'with no turn that ended after it'
    );
  } finally {
    done();
  }
});

test("grok: a session with a turn's tally and no prompt to be found says nothing", t => {
  const home = homeOf();
  const {env, open, done} = home;
  try {
    open(idOf(1), '09:01:00');
    t.equal(isIdle(idOf(1), env), true, 'nobody typed in it');
    open(idOf(2), '09:01:00', {files: {'grok-session-tally': '{}'}});
    t.equal(isIdle(idOf(2), env), undefined, 'the history is elsewhere, or in another form');
  } finally {
    done();
  }
});

test("grok: an agent's agents are the session's, whose turn lasts until they end", t => {
  const home = homeOf();
  const {env, open, transcript, agent, done} = home;
  const [session, lead, nested] = [1, 2, 3].map(idOf);
  const ended = {type: 'turn_ended', status: 'success'};
  const said = {role: 'assistant', message: {content: [{type: 'text', text: 'at work'}]}};
  const shellOf = id => sessionOf({...env, GROK_SESSION_ID: id});
  try {
    open(session, '09:01:00');
    transcript(session, []);
    agent(session, lead, [said]);
    t.equal(shellOf(lead), session, 'the lead, before it starts any');
    agent(lead, nested, [said]);
    t.deepEqual([session, lead, nested].map(shellOf), [session, session, session]);
    t.equal(shellOf(idOf(4)), idOf(4), 'one on no record');
    agent(session, lead, [said, ended]);
    t.equal(isIdle(session, env), false, "an agent's agent is at work");
    agent(lead, nested, [said, ended]);
    t.equal(isIdle(session, env), true);
  } finally {
    done();
  }
});

test("grok: the readers' model, the session's, and the person's rules", async t => {
  const home = homeOf();
  const {root, top, env, open, done} = home;
  try {
    t.equal(grok.lastModelOf(env), null);
    open(CURRENT, '10:00:00', {files: {'grok-session-model': 'grok-4.7'}});
    t.equal(grok.lastModelOf(env).model, 'grok-4.7');
    t.equal(grok.usageSince('', env), null, 'an agent has no count there');
    const frontmatter = {models: {grok: {reflect: 'grok-4.6'}}};
    const ask = async () => ({
      status: 200,
      text: JSON.stringify({items: [{path: SETTINGS_PATH, frontmatter}]})
    });
    const harness = callerOf([], env);
    const chosen = named => modelFor(ask, {harness, job: 'reflect', named, env, inherits: true});
    t.deepEqual(await chosen(undefined), {model: 'grok-4.6', from: 'account'});
    t.deepEqual(await chosen('grok-4.5'), {model: 'grok-4.5', from: 'command'});
    t.deepEqual(await chosen('current'), {model: '', from: 'command'}, "the session's by itself");
    const config = join(root, 'config.toml');
    writeFileSync(
      config,
      '[subagents.models]\r\nexplore = "grok-4.6"\r\n[models]\r\n"program-clerk:reflect" = "x"\r\n'
    );
    t.equal((await chosen(undefined)).from, 'account', 'one set for another agent, or elsewhere');
    const mine = '"program-clerk:reflect" = "grok-4.5"\r\n';
    for (const others of ['', 'explore = "grok-4.6"\r\n', 'a = "b"\r\n\r\nexplore = "c"\r\n']) {
      writeFileSync(config, `[subagents.models]\r\n${others}${mine}`);
      t.deepEqual(await chosen(undefined), {model: '', from: 'person'}, 'on whatever line');
    }
    const own = {...env, HOME: root, USERPROFILE: root};
    for (const folder of [root, top].map(at => join(at, '.claude', 'rules'))) {
      mkdirSync(join(folder, 'inner'), {recursive: true});
      writeFileSync(join(folder, 'style.md'), 'Single quotes.\n');
      writeFileSync(join(folder, 'inner', 'css.md'), 'It reads no subfolder.\n');
    }
    for (const [tool, name] of [
      ['.grok', 'own.md'],
      ['.cursor', 'ui.mdc']
    ]) {
      mkdirSync(join(top, tool, 'rules'), {recursive: true});
      writeFileSync(join(top, tool, 'rules', name), 'x\n');
    }
    t.deepEqual(
      grok.ruleFiles(top, own).map(([name]) => name),
      [
        ...['~/.grok/AGENTS.md', '~/.claude/CLAUDE.md', '~/.claude/rules/style.md'],
        ...['AGENTS.md', 'CLAUDE.md', '.grok/rules/own.md', '.claude/rules/style.md'],
        '.cursor/rules/ui.mdc'
      ]
    );
  } finally {
    done();
  }
});

test('grok: the prompts are read once for all the sessions', t => {
  const home = homeOf();
  const {top, env, open, sent, transcript, done} = home;
  try {
    for (const n of [1, 2]) {
      open(idOf(n), `09:0${n}:30`);
      sent(idOf(n), `09:0${n}:00`, `said in ${n}`);
      transcript(idOf(n), [asked(`said in ${n}`), ['assistant', 'ok']]);
    }
    const sessions = grok.sessionsFor([top], env);
    rmSync(join(env.GROK_HOME, 'sessions'), {recursive: true});
    t.deepEqual(
      sessions
        .filter(session => grok.isPersons(session, [top], env))
        .map(session => grok.read(session, [top], env).map(({said, replied}) => said ?? replied))
        .toSorted(),
      [
        ['said in 1', 'ok'],
        ['said in 2', 'ok']
      ],
      'with the files gone meanwhile'
    );
  } finally {
    done();
  }
});

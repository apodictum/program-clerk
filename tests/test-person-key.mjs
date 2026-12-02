// The person's own key, kept between sessions for a harness whose shell carries no session's key
// file: where the hooks and scripts find it, and `scripts/key.mjs`, which sets, shows, and removes it.

import {chmodSync, existsSync, mkdirSync, statSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {Readable} from 'node:stream';
import test from 'tape-six';
import {
  connectionOf,
  keyFileOf,
  keysDiffer,
  personKeyFileOf
} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {run} from '../plugins/program-clerk/scripts/lib/key-cli.mjs';
import {fakeServer, hookEnv, removeAll, scratch} from './helpers.mjs';

const SESSION = 'a1b2c3d4e5f6a7b8';
// Windows keeps no Unix mode, so a file's mode reads 666 whatever was asked.
const WINDOWS = process.platform === 'win32';

const save = (file, text) => {
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, `${text}\n`, {mode: 0o600});
};

test("the person's key is found last: after the option, the variable, and the session's file", t => {
  const home = scratch();
  try {
    const env = hookEnv(home, null, {CLAUDE_CODE_SESSION_ID: SESSION});
    t.equal(connectionOf(env), null, 'none anywhere');
    save(personKeyFileOf(env), 'pck_person');
    t.equal(connectionOf(env)?.key, 'pck_person', 'the person file alone');
    save(keyFileOf(SESSION, env), 'pck_session');
    t.equal(connectionOf(env).key, 'pck_session', "the session's file first");
    t.equal(
      connectionOf({...env, PROGRAM_CLERK_KEY: 'pck_var'}).key,
      'pck_var',
      'the variable before it'
    );
    t.equal(
      connectionOf({...env, CLAUDE_PLUGIN_OPTION_KEY: 'pck_opt'}).key,
      'pck_opt',
      'the option first'
    );
    t.notEqual(
      dirname(personKeyFileOf(env)),
      dirname(keyFileOf(SESSION, env)),
      "outside the sessions' folder"
    );
  } finally {
    removeAll(home);
  }
});

test('a connection names where its key lives, the session file being the option kept', t => {
  const home = scratch();
  try {
    const env = hookEnv(home, null, {CLAUDE_CODE_SESSION_ID: SESSION});
    save(personKeyFileOf(env), 'pck_person');
    t.equal(connectionOf(env).source, 'file', 'the person file');
    save(keyFileOf(SESSION, env), 'pck_session');
    t.equal(connectionOf(env).source, 'option', "the session's file, written from the option");
    t.equal(connectionOf({...env, PROGRAM_CLERK_KEY: 'pck_var'}).source, 'variable');
    t.equal(connectionOf({...env, CLAUDE_PLUGIN_OPTION_KEY: 'pck_opt'}).source, 'option');
    t.equal(connectionOf.length, 0, 'still called with no arguments');
  } finally {
    removeAll(home);
  }
});

test('the option and the variable differ only when both hold a key and the keys are not one', t => {
  t.equal(keysDiffer({CLAUDE_PLUGIN_OPTION_KEY: 'a', PROGRAM_CLERK_KEY: 'b'}), true);
  t.equal(keysDiffer({CLAUDE_PLUGIN_OPTION_KEY: 'a', PROGRAM_CLERK_KEY: 'a'}), false, 'one key');
  t.equal(keysDiffer({CLAUDE_PLUGIN_OPTION_KEY: 'a'}), false, 'the option alone');
  t.equal(keysDiffer({PROGRAM_CLERK_KEY: 'b'}), false, 'the variable alone');
  t.equal(keysDiffer({CLAUDE_PLUGIN_OPTION_KEY: '', PROGRAM_CLERK_KEY: 'b'}), false, 'empty');
});

const setup = async status => {
  const home = scratch();
  const server = await fakeServer({'GET /system/resume-brief': {status, body: {}}});
  const env = hookEnv(home, server.base);
  delete env.PROGRAM_CLERK_KEY;
  const lines = [];
  const key = (argv, input) =>
    run(argv, {env, out: line => lines.push(line), stdin: Readable.from([input ?? ''])});
  const done = async () => {
    await server.close();
    removeAll(home);
  };
  return {home, server, env, lines, key, done};
};

test('key.mjs set writes the key where only the person reads it, and asks the server once', async t => {
  const s = await setup(200);
  try {
    await s.key(['set'], 'pck_ABCdef12_3456\n');
    const file = personKeyFileOf(s.env);
    t.ok(existsSync(file));
    if (!WINDOWS) t.equal(statSync(file).mode & 0o777, 0o600, 'mode 600');
    t.equal(connectionOf(s.env)?.key, 'pck_ABCdef12_3456');
    t.equal(s.server.requests.at(-1).auth, 'Bearer pck_ABCdef12_3456', 'checked with the key');
    t.matchString(s.lines.join('\n'), /saved .*key/);
    t.matchString(s.lines.join('\n'), /Program Clerk accepts it/);
    t.notOk(s.lines.join('\n').includes('pck_ABCdef12_3456'), 'the key is never printed');
    writeFileSync(file, 'pck_old\n', {mode: 0o644});
    chmodSync(file, 0o644);
    await s.key(['set'], 'pck_new\n');
    if (!WINDOWS)
      t.equal(statSync(file).mode & 0o777, 0o600, 'a looser file left there is made 600');
    t.matchString(s.lines.join('\n'), /replaced the key/);
  } finally {
    await s.done();
  }
});

test('key.mjs set refuses a malformed key and says when the server refuses one', async t => {
  const s = await setup(401);
  try {
    await t.rejects(s.key(['set'], 'not a key\n'), /a key holds letters, digits/);
    t.notOk(existsSync(personKeyFileOf(s.env)), 'nothing written');
    await s.key(['set'], 'pck_refused\n');
    t.matchString(s.lines.join('\n'), /refused it \(HTTP 401\)/);
  } finally {
    await s.done();
  }
});

test('key.mjs show says whether a key is set, and remove deletes it', async t => {
  const s = await setup(200);
  try {
    await s.key(['show']);
    t.matchString(s.lines.at(-1), /no key saved/);
    await s.key(['set'], 'pck_shown\n');
    s.lines.length = 0;
    await s.key(['show']);
    t.matchString(
      s.lines[0],
      WINDOWS ? /^a key is saved at [^,]+$/ : /^a key is saved at .*mode 600$/
    );
    t.matchString(s.lines.join('\n'), /Program Clerk accepts it/);
    t.notOk(s.lines.join('\n').includes('pck_shown'), 'never the key');
    await s.key(['remove']);
    t.notOk(existsSync(personKeyFileOf(s.env)));
    await s.key(['remove']);
    t.matchString(s.lines.at(-1), /no key saved/);
  } finally {
    await s.done();
  }
});

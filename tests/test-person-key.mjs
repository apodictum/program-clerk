import {spawnSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {
  connectionOf,
  personKeyFileOf,
  sessionKeysDirOf
} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {run} from '../plugins/program-clerk/scripts/lib/key-cli.mjs';
import {fakeServer, hookEnv, removeAll, scratch} from './helpers.mjs';

// Windows keeps no Unix mode, so a file's mode reads 666 whatever was asked.
const WINDOWS = process.platform === 'win32';

const save = (file, text) => {
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, `${text}\n`, {mode: 0o600});
};

test("the person's key file comes first, then the variable", t => {
  const home = scratch();
  try {
    const env = hookEnv(home, null);
    t.equal(connectionOf(env), null, 'none anywhere');
    t.match(connectionOf({...env, PROGRAM_CLERK_KEY: 'pck_var'}), {
      key: 'pck_var',
      source: 'variable'
    });
    save(personKeyFileOf(env), 'pck_person');
    t.match(connectionOf(env), {key: 'pck_person', source: 'file'}, 'the file alone');
    t.match(
      connectionOf({...env, PROGRAM_CLERK_KEY: 'pck_var'}),
      {key: 'pck_person', source: 'file'},
      'the file before the variable, since the MCP tools read it alone'
    );
    t.notEqual(
      dirname(personKeyFileOf(env)),
      sessionKeysDirOf(env),
      'outside the folder of the session key files an earlier version kept'
    );
    save(personKeyFileOf(env), 'pck_person\nthe laptop key');
    t.equal(connectionOf(env), null, 'a file with more than a key in it holds none');
    t.match(connectionOf({...env, PROGRAM_CLERK_KEY: 'pck_var'}), {
      key: 'pck_var',
      source: 'variable'
    });
    t.equal(connectionOf.length, 0, 'still called with no arguments');
  } finally {
    removeAll(home);
  }
});

const HELPER = fileURLToPath(
  new URL('../plugins/program-clerk/scripts/mcp-headers.mjs', import.meta.url)
);

test("the MCP tools' helper prints the key file as a bearer header, and {} with none", t => {
  const home = scratch();
  try {
    // Claude Code runs it with no credential-named variable, from the plugin's folder.
    const env = hookEnv(home, null);
    const headers = () => {
      const r = spawnSync(process.execPath, [HELPER], {env, encoding: 'utf8'});
      return [r.status, JSON.parse(r.stdout)];
    };
    t.deepEqual(headers(), [0, {}], 'no key: Claude Code keeps its own sign-in');
    save(personKeyFileOf(env), 'pck_person');
    t.deepEqual(headers(), [0, {Authorization: 'Bearer pck_person'}]);
    save(personKeyFileOf(env), 'pck_person\nthe laptop key');
    t.deepEqual(headers(), [0, {}], 'more than a key: none, so no header is refused by its text');
  } finally {
    removeAll(home);
  }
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

test('key.mjs show says when the key file holds more than a key, and sends nothing', async t => {
  const s = await setup(200);
  try {
    save(personKeyFileOf(s.env), 'pck_two\nthe laptop key');
    await s.key(['show']);
    t.matchString(s.lines.at(-1), /holds no key, so nothing reads it/);
    t.equal(s.server.requests.length, 0, 'nothing is sent');
    t.notOk(s.lines.join('\n').includes('pck_two'));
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
    const state = join(s.home, 'state', 'program-clerk');
    mkdirSync(join(state, 'renewing'));
    const kept = ['renewing/0123.json', 'renewal.json', 'renewal-said.json', 'pairing.json'];
    for (const name of kept) writeFileSync(join(state, name), '{"next":"pck_next"}');
    await s.key(['remove']);
    t.notOk(existsSync(personKeyFileOf(s.env)));
    t.deepEqual(
      kept.filter(name => existsSync(join(state, name))),
      [],
      "nor the key's next secret, its renewals, or a pairing begun"
    );
    await s.key(['remove']);
    t.matchString(s.lines.at(-1), /no key saved/);
  } finally {
    await s.done();
  }
});

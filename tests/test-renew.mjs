// Never against a real key: the key here is made up, in a scratch state folder, on a fake server.

import test from 'tape-six';
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {
  connectionOf,
  connectionTag,
  personKeyFileOf,
  stateDir
} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {
  RENEW_EVERY_MS,
  checksumOf,
  computerOf,
  machineIdOf,
  renewKey,
  renewsUntilOf,
  saidLine
} from '../plugins/program-clerk/scripts/lib/renew.mjs';
import {fakeServer, hookEnv, removeAll, runHook, scratch, waitFor} from './helpers.mjs';

const KEY_ID = 'pck_AbCdEfGh';
const MACHINE = '0123456789abcdef0123456789abcdef';
const SYSTEM = {linux: 'linux', darwin: 'macos', win32: 'windows'}[process.platform];

// Built here, so no file holds a key-shaped text for a secret scan to stop.
const keyWith = secret => {
  const body = `${KEY_ID}_${secret}`;
  return body + checksumOf(body);
};
const FIRST = keyWith('23456789ABCDEFGHJKLMNPQR');

// Past the 2 s that a hook's call gives one try.
const SLOW_MS = 2300;

const RENEWED = {
  body: {id: 'AbCdEfGh', name: 'laptop', expiresAt: '2027-01-05T00:00:00Z', renewsUntil: null}
};

const setup = async (routes = {}) => {
  const home = scratch();
  const server = await fakeServer({'GET /keys/me': {body: {keyId: 'AbCdEfGh'}}, ...routes});
  const env = {
    XDG_STATE_HOME: join(home, 'state'),
    XDG_CACHE_HOME: join(home, 'cache'),
    PROGRAM_CLERK_URL: server.base,
    PROGRAM_CLERK_RETRY_DELAYS: '20 20'
  };
  mkdirSync(join(home, 'state', 'program-clerk'), {recursive: true});
  writeFileSync(personKeyFileOf(env), `${FIRST}\n`);
  const keyNow = () => readFileSync(personKeyFileOf(env), 'utf8').trim();
  const pendingNow = () => {
    const dir = join(home, 'state', 'program-clerk', 'renewing');
    return existsSync(dir) ? readdirSync(dir) : [];
  };
  const renew = (opts = {}) =>
    renewKey(connectionOf(env), {env, machineId: MACHINE, deadline: Date.now() + 3000, ...opts});
  const renewals = () => server.requests.filter(r => r.path === '/keys/renew');
  const done = async () => {
    await server.close();
    removeAll(home);
  };
  return {home, server, env, keyNow, pendingNow, renew, renewals, done};
};

test("the account system's checksum and the computer's code, pinned", t => {
  // The checksum as the account system's own `functions/lib/keys.js` computes it.
  t.equal(checksumOf(`${KEY_ID}_23456789ABCDEFGHJKLMNPQR`), '6uhXUp');
  // A key keeps the first code it renews with, so this formula never changes.
  t.equal(computerOf(MACHINE, KEY_ID), 'LS6RrK3r9lV5HcNY9Xea3fftwXZGtJfdNYf1b8H4hUc');
});

test('a key renews at its first start on this machine, and the key file takes the next one', async t => {
  const s = await setup({'POST /keys/renew': RENEWED});
  try {
    t.equal(await s.renew(), 'renewed');
    const check = s.server.requests.find(r => r.path === '/keys/me');
    t.equal(check.auth, `Bearer ${FIRST}`, 'the key is checked first');
    const [sent] = s.renewals();
    t.equal(sent.auth, undefined, 'the renewal carries no bearer');
    t.deepEqual(
      {...sent.json, next: undefined},
      {
        key: FIRST,
        next: undefined,
        computer: computerOf(MACHINE, KEY_ID),
        ...(SYSTEM && {system: SYSTEM})
      }
    );
    const {next} = sent.json;
    t.ok(next.startsWith(`${KEY_ID}_`) && next.length === FIRST.length && next !== FIRST);
    t.equal(checksumOf(next.slice(0, -6)), next.slice(-6), "the next key's checksum holds");
    t.equal(s.keyNow(), next, 'the key file holds the next key');
    t.deepEqual(s.pendingNow(), [], 'no next secret is left waiting');
    t.equal(
      connectionTag({base: s.server.base, key: next}),
      connectionTag({base: s.server.base, key: FIRST}),
      'the per-key files keep their names across a renewal'
    );

    const sentBefore = s.server.requests.length;
    t.equal(await s.renew(), 'not due', 'renewed here this week');
    t.equal(s.server.requests.length, sentBefore, 'and nothing is sent');
    t.equal(await s.renew({now: Date.now() + RENEW_EVERY_MS + 60000}), 'renewed', 'a week on');
  } finally {
    await s.done();
  }
});

test("a renewal keeps the approval's end it answered, for the brief's expiry line", async t => {
  const until = '2027-03-01T00:00:00.000Z';
  const s = await setup({'POST /keys/renew': {body: {...RENEWED.body, renewsUntil: until}}});
  try {
    t.equal(renewsUntilOf(FIRST, s.env), null, 'none before a renewal here');
    t.equal(await s.renew(), 'renewed');
    t.equal(renewsUntilOf(s.keyNow(), s.env), until, 'the next key, the same id');
  } finally {
    await s.done();
  }
});

test("a renewal record written in the old names still gives its approval's end", async t => {
  const until = '2027-03-01T00:00:00.000Z';
  const s = await setup({'POST /keys/renew': {body: {...RENEWED.body, renewsUntil: until}}});
  try {
    t.equal(await s.renew(), 'renewed');
    const file = join(stateDir(s.env), 'renewal.json');
    const {renewsUntil, ...rest} = JSON.parse(readFileSync(file, 'utf8'));
    t.equal(renewsUntil, until, 'written in the new name');
    writeFileSync(file, JSON.stringify({...rest, renews_until: until}));
    t.equal(renewsUntilOf(s.keyNow(), s.env), until, 'read in the old one');
  } finally {
    await s.done();
  }
});

test('a lost answer sends the same pair again at the next start', async t => {
  let answered = 0;
  const s = await setup({
    'POST /keys/renew': () => (++answered === 1 ? {status: 502, body: {}} : RENEWED)
  });
  try {
    t.equal(await s.renew(), 'waits');
    t.equal(s.keyNow(), FIRST, 'the key file keeps the key');
    t.equal(s.pendingNow().length, 1, 'the next secret waits');
    t.equal(await s.renew(), 'renewed');
    const [one, two] = s.renewals();
    t.equal(two.json.next, one.json.next, 'the same next secret, so no recall');
    t.equal(s.keyNow(), one.json.next);
  } finally {
    await s.done();
  }
});

test('a renewal waits for its answer as long as its deadline lets it', async t => {
  const s = await setup({
    'POST /keys/renew': async () => {
      await sleep(SLOW_MS);
      return RENEWED;
    }
  });
  try {
    t.equal(await s.renew({deadline: Date.now() + 15_000}), 'renewed');
    t.equal(s.renewals().length, 1, 'sent once');
    t.equal(s.keyNow(), s.renewals()[0].json.next, 'the key file has the live secret');
  } finally {
    await s.done();
  }
});

test('a refused key whose next secret waits sends the pair; with none waiting, nothing', async t => {
  let refused = false;
  let answered = 0;
  const s = await setup({
    'GET /keys/me': () => (refused ? {status: 401, body: {}} : {body: {}}),
    'POST /keys/renew': () => (++answered === 1 ? {status: 502, body: {}} : RENEWED)
  });
  try {
    t.equal(await s.renew(), 'waits');
    refused = true;
    t.equal(await s.renew(), 'renewed', 'the account system may have taken the pair already');
    const [one, two] = s.renewals();
    t.equal(two.json.next, one.json.next);

    const another = `pck_BcDeFgHj_3456789ABCDEFGHJKLMNPQRS`;
    writeFileSync(personKeyFileOf(s.env), `${another + checksumOf(another)}\n`);
    const before = s.renewals().length;
    t.equal(await s.renew(), 'not checked', 'a refused key with nothing waiting');
    t.equal(s.renewals().length, before, 'spends no try');
  } finally {
    await s.done();
  }
});

test('nothing is sent for a key from the environment, of another form, or with no machine ID', async t => {
  const r = await setup();
  try {
    const base = r.server.base;
    const opts = {env: r.env, machineId: MACHINE, deadline: Date.now() + 3000};
    t.equal(await renewKey({base, key: FIRST, source: 'variable'}, opts), 'not the key file');
    t.equal(await renewKey({base, key: 'test-key', source: 'file'}, opts), 'not a renewable key');
    t.equal(await r.renew({machineId: null}), 'no machine ID');
    t.equal(r.server.requests.length, 0);
  } finally {
    await r.done();
  }
});

test('a refusal is said once at the next start, and a defect or a dead key drops the next secret', async t => {
  let refusal = {};
  const s = await setup({'POST /keys/renew': () => refusal});
  try {
    refusal = {
      status: 409,
      body: {code: 'otherMachine', error: 'This key belongs to another computer.'}
    };
    t.equal(await s.renew(), 'refused');
    t.equal(
      saidLine(s.env),
      '[pc] The key in the key file was not renewed: This key belongs to another computer.'
    );
    t.equal(saidLine(s.env), null, 'said once');
    t.equal(s.pendingNow().length, 1, 'the pair is sent again at the next start');

    refusal = {
      status: 403,
      body: {
        code: 'termsNotAccepted',
        error:
          'The key renews once its person accepts the current terms at https://example.test/terms.'
      }
    };
    t.equal(await s.renew(), 'refused');
    t.ok(saidLine(s.env).endsWith('at https://example.test/terms.'), 'the terms name their page');
    t.equal(s.pendingNow().length, 1);

    refusal = {status: 400, body: {code: 'badNext', error: "The next key is not this key's."}};
    t.equal(await s.renew(), 'refused');
    t.ok(saidLine(s.env).includes('a defect'), 'our defect says so');
    t.deepEqual(s.pendingNow(), [], 'a refused next secret is made again');

    refusal = {status: 404, body: {code: 'notFound', error: 'no such key'}};
    t.equal(await s.renew(), 'refused');
    t.deepEqual(s.pendingNow(), [], 'a dead key leaves nothing to send');
    t.equal(saidLine(s.env), null, "the brief's refused key says the rest");
    t.equal(s.keyNow(), FIRST, 'no refusal touches the key file');
  } finally {
    await s.done();
  }
});

test('a session whose key file moved on sends nothing, and drops the secret it made', async t => {
  const s = await setup({
    'GET /keys/me': () => {
      writeFileSync(personKeyFileOf(s.env), `${keyWith('3456789ABCDEFGHJKLMNPQRS')}\n`);
      return {body: {}};
    }
  });
  try {
    t.equal(await s.renew(), 'moved on');
    t.equal(s.renewals().length, 0);
    t.deepEqual(s.pendingNow(), []);
  } finally {
    await s.done();
  }
});

(machineIdOf() ? test : test.skip)(
  'two sessions that start at once send one next secret',
  async t => {
    const s = await setup({
      'POST /keys/renew': async () => {
        await new Promise(resolve => setTimeout(resolve, 200));
        return RENEWED;
      }
    });
    try {
      const env = hookEnv(s.home, s.server.base);
      await Promise.all([
        runHook('key-renew.mjs', {session_id: 'deadbeef-0001'}, env),
        runHook('key-renew.mjs', {session_id: 'deadbeef-0002'}, env)
      ]);
      const nexts = new Set(s.renewals().map(r => r.json.next));
      t.equal(nexts.size, 1, 'one next secret');
      t.equal(s.keyNow(), [...nexts][0]);
      const agy = await setup({'POST /keys/renew': RENEWED});
      try {
        const started = Date.now();
        const r = await runHook(
          'key-renew.mjs',
          {session_id: 'deadbeef-0003'},
          hookEnv(agy.home, agy.server.base),
          ['--harness=antigravity']
        );
        t.equal(r.code, 0);
        t.ok(Date.now() - started < 3_000, 'the hook returns at once, the renewal detached');
        await waitFor(() => agy.renewals().length > 0, 10_000);
        t.equal(agy.renewals().length, 1, 'Antigravity renews its key in a process of its own');
        const {next} = agy.renewals()[0].json;
        // Its last step clears `renewing/`, so the folder is removed after the process is done with it.
        await waitFor(() => agy.keyNow() === next && agy.pendingNow().length === 0);
        t.equal(agy.keyNow(), next, 'and saves the next secret');
        t.deepEqual(agy.pendingNow(), []);
      } finally {
        await agy.done();
      }
    } finally {
      await s.done();
    }
  }
);

// Each Node.js process that starts adds a line to a file.
test('a start with nothing to renew, and an agent, start no second process', async t => {
  const s = await setup({'POST /keys/renew': RENEWED});
  try {
    const log = join(s.home, 'started');
    const counter = join(s.home, 'counter.mjs');
    writeFileSync(
      counter,
      `import {appendFileSync} from 'node:fs';\nappendFileSync(${JSON.stringify(log)}, '+');\n`
    );
    const env = hookEnv(s.home, s.server.base, {
      NODE_OPTIONS: `--import=${pathToFileURL(counter).href}`
    });
    const start = async agent => {
      writeFileSync(log, '');
      const payload = {conversationId: agent ?? 'aaaa1111', rootConversationId: 'aaaa1111'};
      await runHook('key-renew.mjs', payload, env, ['--harness=antigravity']);
      // Longer than a detached process takes to start.
      await sleep(1000);
      return readFileSync(log, 'utf8').length;
    };
    t.equal(await start('bbbb2222'), 1, "an agent's start, though the key is due");
    t.equal(await s.renew(), 'renewed');
    t.equal(await s.renew({machineId: null}), 'not due', "and the machine's ID is not read");
    s.server.requests.length = 0;
    t.equal(await start(), 1, 'a start once the key is renewed');
    t.equal(s.server.requests.length, 0);
  } finally {
    await s.done();
  }
});

test("the brief says the last renewal's refusal", async t => {
  const s = await setup({
    'GET /system/resume-brief': {status: 401, body: {}},
    'GET /system/app': {body: {}}
  });
  try {
    writeFileSync(
      join(s.home, 'state', 'program-clerk', 'renewal-said.json'),
      JSON.stringify({message: 'This key belongs to another computer.'})
    );
    const r = await runHook('brief.mjs', {cwd: s.home}, hookEnv(s.home, s.server.base));
    t.ok(r.stdout.includes('was not renewed: This key belongs to another computer.'));
  } finally {
    await s.done();
  }
});

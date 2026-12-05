// Pairing a machine with `key.mjs pair`: the Keys page's address, the code handed to `127.0.0.1` or
// typed back, the claim sent once, the key saved before the old one is recalled, and the old one
// recalled only where this machine renewed it. On a fake server, with made-up keys.

import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {Readable} from 'node:stream';
import test from 'tape-six';
import {personKeyFileOf, shortHost} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {run} from '../plugins/program-clerk/scripts/lib/key-cli.mjs';
import {challengeOf, looksLocal} from '../plugins/program-clerk/scripts/lib/pair.mjs';
import {checksumOf} from '../plugins/program-clerk/scripts/lib/renew.mjs';
import {fakeServer, hookEnv, removeAll, scratch} from './helpers.mjs';

const APP = 'https://app.example.test';
// Built here, so no file holds a key-shaped text for a secret scan to stop.
const OLD_BODY = ['pck', 'AbCdEfGh', '23456789ABCDEFGHJKLMNPQR'].join('_');
const OLD = OLD_BODY + checksumOf(OLD_BODY);
const NEW = 'pck_new-key';
const REMOTE = {SSH_CONNECTION: '192.0.2.1 50000 192.0.2.2 22'};
const LOCAL = process.platform === 'linux' ? {DISPLAY: ':0'} : {};

const pairingFile = env => join(env.XDG_STATE_HOME, 'program-clerk', 'pairing.json');

const setup = async (routes = {}, where = LOCAL) => {
  const home = scratch();
  const server = await fakeServer({
    'GET /system/app': {body: {url: APP}},
    'POST /pairings/claim': {
      status: 201,
      body: {id: 'NwKeyId1', key: NEW, name: 'laptop', expires_at: '2027-01-04T00:00:00Z'}
    },
    'POST /keys/recall': {status: 204},
    ...routes
  });
  const env = hookEnv(home, server.base, where);
  for (const name of [
    'SSH_CONNECTION',
    'SSH_TTY',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'WSL_DISTRO_NAME'
  ]) {
    if (!(name in where)) delete env[name];
  }
  delete env.PROGRAM_CLERK_KEY;
  const lines = [];
  const pages = [];
  const opened = [];
  let browser = Promise.resolve();
  // The browser: the page hands the code over, first with a state that is not this pairing's.
  const open = url => {
    opened.push(url);
    const address = new URL(url);
    const port = address.searchParams.get('port');
    const state = address.searchParams.get('state');
    const hand = async (code, given) => {
      const response = await fetch(`http://127.0.0.1:${port}/?code=${code}&state=${given}`);
      pages.push({status: response.status, text: await response.text()});
    };
    browser = (async () => {
      await hand('WRONGSTATE', 'not-the-state');
      await hand('BCDFG-HJKLM', state);
    })();
  };
  const tabs = async () => {
    await browser;
    return pages;
  };
  const pair = (args = [], stdin = Readable.from([])) =>
    run(['pair', ...args], {env, out: line => lines.push(line), stdin, ask: () => {}, open});
  const keyNow = () => readFileSync(personKeyFileOf(env), 'utf8').trim();
  const saveOld = ({renewed = true} = {}) => {
    mkdirSync(dirname(personKeyFileOf(env)), {recursive: true});
    writeFileSync(personKeyFileOf(env), `${OLD}\n`);
    if (!renewed) return;
    const record = join(env.XDG_STATE_HOME, 'program-clerk', 'renewal.json');
    writeFileSync(record, JSON.stringify({id: 'pck_AbCdEfGh', at: new Date().toISOString()}));
  };
  const sent = path => server.requests.filter(r => r.path === path);
  const done = async () => {
    await server.close();
    removeAll(home);
  };
  return {env, server, lines, tabs, opened, pair, keyNow, saveOld, sent, done};
};

test('a machine with a browser pairs through the page, and its old key is recalled after', async t => {
  let keyAtRecall = null;
  const s = await setup({
    'POST /keys/recall': () => {
      keyAtRecall = readFileSync(personKeyFileOf(s.env), 'utf8').trim();
      return {status: 204};
    }
  });
  try {
    s.saveOld();
    await s.pair();
    const [opened] = s.opened;
    const address = new URL(opened);
    t.equal(address.origin + address.pathname, `${APP}/ui/keys`, "the app's Keys page");
    const challenge = address.searchParams.get('pair');
    t.ok(/^[A-Za-z0-9_-]{43}$/.test(challenge), 'a SHA-256 in base64url');
    t.equal(address.searchParams.get('machine'), shortHost());
    t.ok(/^[A-Za-z0-9_-]{16,128}$/.test(address.searchParams.get('state')));
    const printed = s.lines.find(line => line.startsWith('  '))?.trim();
    t.equal(
      printed,
      `${APP}/ui/keys?pair=${challenge}&machine=${encodeURIComponent(shortHost())}`,
      'the printed address carries no port'
    );

    const pages = await s.tabs();
    t.deepEqual(
      pages.map(p => p.status),
      [400, 200],
      "a state not this pairing's is refused, then the page's is taken"
    );
    t.ok(pages[1].text.includes('This machine is paired'), "the browser's tab says so");
    const claims = s.sent('/pairings/claim');
    t.equal(claims.length, 1);
    t.equal(claims[0].json.code, 'BCDFG-HJKLM');
    t.equal(challengeOf(claims[0].json.verifier), challenge, 'the verifier proves the challenge');
    t.equal(claims[0].auth, undefined, 'the claim carries no key');
    t.equal(s.keyNow(), NEW);
    t.equal(keyAtRecall, NEW, 'the new key is saved before the old one is recalled');
    const [recall] = s.sent('/keys/recall');
    t.deepEqual(recall.json, {key: OLD});
    t.equal(recall.auth, undefined);
    t.ok(s.lines.includes('This machine is paired: its key "laptop" is saved.'));
    t.ok(s.lines.includes('Recalled the key this machine held before.'));
    t.notOk(existsSync(pairingFile(s.env)), 'the verifier served once');
  } finally {
    await s.done();
  }
});

test('over SSH the address is printed, and the code the page shows finishes the pairing', async t => {
  const s = await setup({}, REMOTE);
  try {
    await s.pair();
    t.deepEqual(s.opened, [], 'no browser here');
    t.ok(s.lines.at(-1).trim().startsWith(`${APP}/ui/keys?pair=`), 'the address');
    t.ok(s.lines[0].includes('pair <code>'), 'and the command that takes the code');
    t.equal(s.sent('/pairings/claim').length, 0);
    const {verifier} = JSON.parse(readFileSync(pairingFile(s.env), 'utf8'));

    await s.pair(['bcdfg hjklm']);
    const [claim] = s.sent('/pairings/claim');
    t.deepEqual(
      claim.json,
      {code: 'bcdfg hjklm', verifier},
      'the code as typed, the kept verifier'
    );
    t.equal(s.keyNow(), NEW);
    t.equal(s.sent('/keys/recall').length, 0, 'no key before, so none to recall');
  } finally {
    await s.done();
  }
});

test('a claim is sent once, whatever it answers, and a refused one leaves the key file', async t => {
  const s = await setup({
    'POST /pairings/claim': {
      status: 503,
      body: {
        code: 'verification_unavailable',
        error: 'the account system did not answer, so the code may be used up'
      }
    }
  });
  try {
    s.saveOld();
    await s.pair([], Readable.from([]));
    t.fail('a failed pairing throws');
  } catch (error) {
    t.ok(error.message.includes('the code may be used up'), "the server's words");
    t.equal(s.sent('/pairings/claim').length, 1, 'never sent again');
    t.equal(s.keyNow(), OLD, 'the key file keeps its key');
    t.equal(s.sent('/keys/recall').length, 0);
    t.ok((await s.tabs()).at(-1).text.includes('may be used up'), "and the browser's tab");
    const before = s.server.requests.length;
    await t.rejects(s.pair(['BCDFG-HJKLM']), 'the verifier is gone with its code');
    t.equal(s.server.requests.length, before, 'so nothing is sent');
  } finally {
    await s.done();
  }
});

test('a key this machine never renewed stays, since another machine may hold it', async t => {
  const s = await setup({}, REMOTE);
  try {
    s.saveOld({renewed: false});
    await s.pair();
    await s.pair(['BCDFG-HJKLM']);
    t.equal(s.keyNow(), NEW);
    t.equal(s.sent('/keys/recall').length, 0, 'no recall');
    t.ok(s.lines.at(-1).startsWith('The key this machine held before stays'), 'and says so');
  } finally {
    await s.done();
  }
});

test("an old key already ended, and a full account's refusal", async t => {
  const s = await setup({'POST /keys/recall': {status: 404, body: {code: 'not_found'}}}, REMOTE);
  try {
    s.saveOld();
    await s.pair();
    await s.pair(['BCDFG-HJKLM']);
    t.equal(s.keyNow(), NEW);
    t.ok(s.lines.includes('The key this machine held before had ended already.'));
  } finally {
    await s.done();
  }
  const r = await setup(
    {
      'POST /pairings/claim': {
        status: 409,
        body: {code: 'key_limit', error: "Your account's keys are all in use."}
      }
    },
    REMOTE
  );
  try {
    await r.pair();
    await t.rejects(r.pair(['BCDFG-HJKLM']));
    t.notOk(existsSync(personKeyFileOf(r.env)), 'no key saved');
  } finally {
    await r.done();
  }
});

test('where a browser opened is one the person sees', t => {
  t.notOk(looksLocal({env: {...REMOTE, DISPLAY: ':0'}, platform: 'linux'}), 'over SSH');
  t.notOk(looksLocal({env: {SSH_TTY: '/dev/pts/1'}, platform: 'darwin'}), 'over SSH, a Mac too');
  t.ok(looksLocal({env: {}, platform: 'darwin'}));
  t.ok(looksLocal({env: {}, platform: 'win32'}));
  t.ok(looksLocal({env: {WAYLAND_DISPLAY: 'wayland-0'}, platform: 'linux'}));
  t.ok(looksLocal({env: {WSL_DISTRO_NAME: 'Ubuntu'}, platform: 'linux'}), "Windows' browser");
  t.notOk(looksLocal({env: {}, platform: 'linux'}), 'no display');
});

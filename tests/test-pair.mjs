import {createHash} from 'node:crypto';
import {chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {delimiter, dirname, join} from 'node:path';
import {Readable} from 'node:stream';
import {setTimeout as sleep} from 'node:timers/promises';
import test from 'tape-six';
import {personKeyFileOf, shortHost} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {run} from '../plugins/program-clerk/scripts/lib/key-cli.mjs';
import {challengeOf, looksLocal} from '../plugins/program-clerk/scripts/lib/pair.mjs';
import {checksumOf} from '../plugins/program-clerk/scripts/lib/renew.mjs';
import {fakeServer, hookEnv, removeAll, runHook, scratch, waitFor} from './helpers.mjs';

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
      body: {id: 'NwKeyId1', key: NEW, name: 'laptop', expiresAt: '2027-01-04T00:00:00Z'}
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
  const asked = [];
  const pages = [];
  const opened = [];
  let browser = Promise.resolve();
  // The browser: the page hands the code over, after a program that looks what the port is, and a page
  // whose state is not this pairing's.
  const open = url => {
    opened.push(url);
    const address = new URL(url);
    const port = address.searchParams.get('port');
    const state = address.searchParams.get('state');
    const probe = async () => {
      const response = await fetch(`http://127.0.0.1:${port}//`);
      pages.push({status: response.status, text: await response.text()});
    };
    const hand = async (code, given) => {
      const response = await fetch(`http://127.0.0.1:${port}/?code=${code}&state=${given}`);
      pages.push({status: response.status, text: await response.text()});
    };
    browser = (async () => {
      await probe();
      await hand('WRONGSTATE', 'not-the-state');
      await hand('BCDFG-HJKLM', state);
    })();
  };
  const tabs = async () => {
    await browser;
    return pages;
  };
  const pair = (args = [], stdin = Readable.from([])) =>
    run(['pair', ...args], {
      env,
      out: line => lines.push(line),
      stdin,
      ask: text => asked.push(text),
      open
    });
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
  return {env, server, lines, asked, tabs, opened, pair, keyNow, saveOld, sent, done};
};

// A terminal the person types in, line by line.
const typed = (...texts) =>
  Object.assign(Readable.from(texts.map(text => `${text}\n`)), {isTTY: true});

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
      [404, 400, 200],
      "a request that is no hand-over and a state not this pairing's are refused, then the page's is taken"
    );
    t.ok(pages[2].text.includes('This machine is paired'), "the browser's tab says so");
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

test('a pairing that another command finishes ends the one that waits for the page', async t => {
  const s = await setup();
  const said = [];
  const waits = () =>
    run(['pair'], {
      env: s.env,
      out: line => said.push(line),
      stdin: Readable.from([]),
      ask: () => {},
      open: () => {}
    }).then(
      () => 'ended',
      error => error.message
    );
  try {
    const first = waits();
    await waitFor(() => existsSync(pairingFile(s.env)));
    await s.pair(['BCDFG-HJKLM']);
    t.equal(s.keyNow(), NEW);
    t.equal(await Promise.race([first, sleep(5000, 'still waiting', {ref: false})]), 'ended');
    t.matchString(said.at(-1), /^Another command finished this pairing/);
  } finally {
    await s.done();
  }
});

test('a key that the machine cannot save is said, in the terminal and in the tab', async t => {
  const s = await setup();
  try {
    mkdirSync(personKeyFileOf(s.env), {recursive: true});
    const error = await Promise.race([
      s.pair().then(
        () => null,
        error => error
      ),
      sleep(5000, null, {ref: false})
    ]);
    t.matchString(
      error?.message ?? '',
      /made the key "laptop", but this machine could not save it/
    );
    t.matchString(error?.message ?? '', /Recall it on the Keys page/);
    t.notOk(error?.message.includes(NEW), 'the key itself is never shown');
    const tab = (await s.tabs()).at(-1);
    t.equal(tab.status, 400);
    t.matchString(tab.text, /could not save it/);
  } finally {
    await s.done();
  }
});

test('a recall waits for its answer as long as its budget lets it', async t => {
  const s = await setup(
    {
      'POST /keys/recall': async () => {
        await sleep(2300);
        return {status: 204};
      }
    },
    REMOTE
  );
  try {
    s.saveOld();
    await s.pair();
    await s.pair(['BCDFG-HJKLM']);
    t.equal(s.lines.at(-1), 'Recalled the key this machine held before.');
    t.equal(s.sent('/keys/recall').length, 1);
  } finally {
    await s.done();
  }
});

test('a key given for the code is never sent, and the pairing waits for its code', async t => {
  const s = await setup({}, REMOTE);
  try {
    await s.pair();
    await t.rejects(s.pair([OLD]), 'refused');
    await t.rejects(s.pair([`"${OLD}".`]), 'with more around it too');
    t.equal(s.sent('/pairings/claim').length, 0, 'nothing sent');
    t.ok(existsSync(pairingFile(s.env)), 'the pairing kept');
    await s.pair(['BCDFG-HJKLM']);
    t.equal(s.sent('/pairings/claim')[0].json.code, 'BCDFG-HJKLM', 'then the code finishes it');
    t.equal(s.keyNow(), NEW);
  } finally {
    await s.done();
  }
  const r = await setup({}, REMOTE);
  try {
    await r.pair([], typed(OLD, `<${OLD}>`, 'BCDFG-HJKLM'));
    const claims = r.sent('/pairings/claim');
    t.deepEqual(
      claims.map(c => c.json.code),
      ['BCDFG-HJKLM'],
      'the prompt sends the code alone'
    );
    const prompts = r.asked.join('');
    t.ok(prompts.includes("not this pairing's code"), 'says why');
    t.ok(prompts.includes('Recall it on the Keys page'), 'and to recall the key');
    t.equal(prompts.split('Code: ').length - 1, 3, 'and asks again each time');
    t.notOk((r.lines.join('\n') + prompts).includes(OLD), 'never prints the key');
    t.equal(r.keyNow(), NEW);
  } finally {
    await r.done();
  }
});

test('a claim is sent once, whatever it answers, and a refused one leaves the key file', async t => {
  const s = await setup({
    'POST /pairings/claim': {
      status: 503,
      body: {
        code: 'verificationUnavailable',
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

test('a renewal whose answer was lost left its next secret live, and the pairing recalls by it', async t => {
  const NEXT = 'pck_next-secret';
  const pairedOver = async (live, saved) => {
    const s = await setup(
      {
        'POST /keys/recall': ({json}) =>
          typeof live === 'function' ? live(json) : {status: json.key === live ? 204 : 404}
      },
      REMOTE
    );
    try {
      s.saveOld(saved);
      const renewing = join(s.env.XDG_STATE_HOME, 'program-clerk', 'renewing');
      mkdirSync(renewing, {recursive: true});
      const name = `${createHash('sha256').update(OLD).digest('hex').slice(0, 32)}.json`;
      writeFileSync(join(renewing, name), JSON.stringify({next: NEXT}));
      await s.pair();
      await s.pair(['BCDFG-HJKLM']);
      t.equal(s.keyNow(), NEW);
      t.deepEqual(readdirSync(renewing), [], 'no secret of the old key is left');
      return {keys: s.sent('/keys/recall').map(r => r.json.key), line: s.lines.at(-1)};
    } finally {
      await s.done();
    }
  };
  const RECALLED = 'Recalled the key this machine held before.';
  for (const renewed of [true, false])
    t.deepEqual(
      await pairedOver(NEXT, {renewed}),
      {keys: [NEXT], line: RECALLED},
      renewed ? 'a weekly renewal' : "this machine's first one"
    );
  t.deepEqual(
    await pairedOver(OLD),
    {keys: [NEXT, OLD], line: RECALLED},
    'one that never landed leaves the old text live'
  );
  t.deepEqual(await pairedOver(null), {
    keys: [NEXT, OLD],
    line: 'The key this machine held before had ended already.'
  });
  const shared = await pairedOver(OLD, {renewed: false});
  t.deepEqual(
    shared.keys,
    [NEXT],
    'a key that other machines may hold is never recalled by its text'
  );
  t.ok(shared.line.startsWith('The key this machine held before stays'));
  const down = await pairedOver(() => ({status: 500, body: {code: 'internal', error: 'it broke'}}));
  t.deepEqual(down.keys, [NEXT]);
  t.ok(
    down.line.startsWith('The key this machine held before was not recalled (it broke): recall it')
  );
});

test("an old key already ended, and a full account's refusal", async t => {
  const s = await setup({'POST /keys/recall': {status: 404, body: {code: 'notFound'}}}, REMOTE);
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
        body: {code: 'keyLimit', error: "Your account's keys are all in use."}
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

const hookAnswer = r => {
  const answer = JSON.parse(r.stdout || '{}');
  return {
    shown: answer.systemMessage ?? '',
    context: answer.hookSpecificOutput?.additionalContext ?? ''
  };
};

const refuses = port =>
  fetch(`http://127.0.0.1:${port}/`).then(
    () => false,
    () => true
  );

test('/pc pair over SSH names the address, and /pc pair with the code finishes', async t => {
  const s = await setup({}, REMOTE);
  try {
    let r = await runHook('pair.mjs', {prompt: 'hello', session_id: 'deadbeef-0001'}, s.env);
    t.deepEqual([r.code, r.stdout], [0, ''], 'any other prompt passes');
    r = await runHook('pair.mjs', {prompt: '/pc pairing', session_id: 'deadbeef-0001'}, s.env);
    t.equal(r.stdout, '', 'nor a longer word');

    r = await runHook('pair.mjs', {prompt: '/pc pair', session_id: 'deadbeef-0001'}, s.env);
    const {shown, context} = hookAnswer(r);
    t.ok(shown.startsWith('To pair this machine as '), 'shown to the person');
    t.ok(shown.includes('type `/pc pair <code>` with the code it shows'));
    t.ok(shown.includes(`  ${APP}/ui/keys?pair=`), 'the address');
    t.ok(context.startsWith('[pc] /pc pair ran in a hook'), 'and the agent told to run nothing');
    t.ok(context.includes('never run key.mjs'));
    const {verifier} = JSON.parse(readFileSync(pairingFile(s.env), 'utf8'));

    r = await runHook('pair.mjs', {prompt: `/pc pair ${OLD}`, session_id: 'deadbeef-0001'}, s.env);
    // A blocked prompt reaches no model; the person sees the reason.
    const blocked = JSON.parse(r.stdout || '{}');
    t.equal(blocked.decision, 'block', 'a key blocks the prompt');
    t.ok(blocked.reason?.includes("not this pairing's code"), 'and says why');
    t.equal(blocked.hookSpecificOutput, undefined, 'giving the model no context');
    t.notOk(r.stdout.includes(OLD), 'nor the key');
    t.equal(s.sent('/pairings/claim').length, 0, 'and never sent');
    for (const [typed, how] of [
      [`<${OLD}>`, 'in angle brackets'],
      [`"${OLD}"`, 'in quotes'],
      [`${OLD}.`, 'with a period'],
      [`${OLD} please`, 'with a word after it'],
      [`bcdfg ${OLD}`, 'with a word before it'],
      [`bcdfg\n${OLD}\nthanks`, 'on a line of its own']
    ]) {
      r = await runHook(
        'pair.mjs',
        {prompt: `/pc pair ${typed}`, session_id: 'deadbeef-0001'},
        s.env
      );
      t.equal(JSON.parse(r.stdout || '{}').decision, 'block', how);
    }
    t.equal(s.sent('/pairings/claim').length, 0, 'in no form is it sent');

    r = await runHook(
      'pair.mjs',
      {prompt: '/program-clerk:pc pair bcdfg hjklm', session_id: 'deadbeef-0001'},
      s.env
    );
    t.deepEqual(s.sent('/pairings/claim')[0].json, {code: 'bcdfg hjklm', verifier});
    t.equal(s.keyNow(), NEW);
    t.ok(hookAnswer(r).shown.includes('This machine is paired: its key "laptop" is saved.'));
  } finally {
    await s.done();
  }
});

// A browser that records the address it was given, in place of the system's own opener.
const fakeBrowser = (env, home) => {
  const bin = join(home, 'bin');
  const opened = join(home, 'opened.txt');
  mkdirSync(bin, {recursive: true});
  for (const name of ['xdg-open', 'open']) {
    writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "$1" > "${opened}"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  env.PATH = `${bin}${delimiter}${env.PATH}`;
  return async () => {
    const text = await waitFor(() => existsSync(opened) && readFileSync(opened, 'utf8').trim());
    writeFileSync(opened, '');
    const url = new URL(text);
    return {port: url.searchParams.get('port'), state: url.searchParams.get('state')};
  };
};

// Windows opens a browser through rundll32, which no stand-in on the PATH replaces.
(process.platform === 'win32' ? test.skip : test)(
  'the listener /pc pair leaves running takes the hand-over after the hook ended',
  async t => {
    const s = await setup();
    const home = dirname(s.env.XDG_STATE_HOME);
    const opened = fakeBrowser(s.env, home);
    try {
      const r = await runHook('pair.mjs', {prompt: '/pc pair', session_id: 'deadbeef-0002'}, s.env);
      t.ok(
        hookAnswer(r).shown.startsWith('Opened the Keys page in your browser'),
        'the hook ended'
      );
      const {port, state} = await opened();
      const response = await fetch(`http://127.0.0.1:${port}/?code=BCDFG-HJKLM&state=${state}`);
      t.equal(response.status, 200);
      t.ok((await response.text()).includes('This machine is paired'), "the browser's tab");
      t.equal(s.sent('/pairings/claim').length, 1);
      t.equal(s.keyNow(), NEW, 'the key saved by the listener');
      t.ok(await waitFor(() => refuses(port)), 'and the listener ends');
    } finally {
      await s.done();
    }
  }
);

(process.platform === 'win32' ? test.skip : test)(
  'a new pairing ends the listener of the one before, and so does the code typed back',
  async t => {
    const s = await setup();
    const home = dirname(s.env.XDG_STATE_HOME);
    const opened = fakeBrowser(s.env, home);
    try {
      await runHook('pair.mjs', {prompt: '/pc pair', session_id: 'deadbeef-0003'}, s.env);
      const first = await opened();
      await runHook('pair.mjs', {prompt: '/pc pair', session_id: 'deadbeef-0003'}, s.env);
      const second = await opened();
      t.ok(await waitFor(() => refuses(first.port)), 'the first ends');
      t.notOk(await refuses(second.port), 'the second waits');
      await runHook(
        'pair.mjs',
        {prompt: '/pc pair BCDFG-HJKLM', session_id: 'deadbeef-0003'},
        s.env
      );
      t.equal(s.keyNow(), NEW, 'the code typed back');
      t.ok(await waitFor(() => refuses(second.port)), 'ends the second');
    } finally {
      await s.done();
    }
  }
);

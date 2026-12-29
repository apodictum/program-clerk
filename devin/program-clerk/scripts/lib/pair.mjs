// The claim proves the code is this machine's with the verifier its challenge was made from, so a
// code read anywhere else makes nothing.

import {spawn} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  baseOf,
  holdsKey,
  personKeyFileOf,
  readText,
  saveKey,
  shortHost,
  stateDir
} from './common.mjs';
import {USER_AGENT, appOf, call, jsonOf} from './http.mjs';
import {renewedHere, takeNext} from './renew.mjs';

// A cap on a forgotten terminal: a sign-in, the click, and the code's own 10 minutes. The server
// says when a code has lapsed.
const PAIRING_WAIT_MS = 30 * 60_000;

// The server waits 15 s for the account system, after the 5 s of its own first try.
const CLAIM_TIMEOUT_MS = 30_000;
const RECALL_BUDGET_MS = 10_000;
const APP_BUDGET_MS = 10_000;
const MACHINE_MAX = 64;
// A command that waits for a pairing checks this often whether it still stands.
const WATCH_MS = 1000;
const LISTENER_START_MS = 5000;
const LISTENER = fileURLToPath(new URL('../pair-listener.mjs', import.meta.url));

const LOCAL = 'http://127.0.0.1';

const pairingFileOf = env => join(stateDir(env), 'pairing.json');

/** Drops a pairing begun on this machine, for a key taken off it. */
export const forgetPairing = (env = process.env) => rmSync(pairingFileOf(env), {force: true});

/** The challenge a verifier proves: its SHA-256 in base64url. */
export const challengeOf = verifier => createHash('sha256').update(verifier).digest('base64url');

// Kept in a private file until a code arrives, since a code typed in a later command needs them. A
// new pairing replaces the one before.
export const startPairing = ({env = process.env, now = Date.now()} = {}) => {
  const pairing = {
    verifier: randomBytes(32).toString('base64url'),
    state: randomBytes(24).toString('base64url'),
    machine: shortHost().slice(0, MACHINE_MAX) || 'machine',
    at: new Date(now).toISOString()
  };
  mkdirSync(stateDir(env), {recursive: true, mode: 0o700});
  writeFileSync(pairingFileOf(env), JSON.stringify(pairing), {mode: 0o600});
  return {...pairing, challenge: challengeOf(pairing.verifier)};
};

/** The app whose Keys page pairs a machine, as the server names it; null when it names none. */
export const appForPairing = env =>
  appOf({base: baseOf(env), key: ''}, {env, deadline: Date.now() + APP_BUDGET_MS});

export const NO_APP =
  "Program Clerk did not name its Keys page's address, so no pairing can start: try again in a minute.";

/** A pairing's first line: where the Keys page is, and `then`, what the person does with its code. */
export const pairingIntro = ({machine, opened, then}) =>
  opened
    ? `Opened the Keys page in your browser to pair this machine as "${machine}": select Pair this machine there, and the page hands the key to this machine, and its tab says so. If no page opened, open this address on any computer, select Pair this machine, and ${then}:`
    : `To pair this machine as "${machine}", open this address on any computer, select Pair this machine, and ${then}:`;

export const pairingAddress = (app, {challenge, machine, port, state}) => {
  const url = new URL('/ui/keys', app);
  url.searchParams.set('pair', challenge);
  url.searchParams.set('machine', machine);
  if (port) {
    url.searchParams.set('port', String(port));
    url.searchParams.set('state', state);
  }
  return url.href;
};

// Not over SSH, and on Linux a display, or Windows' own browser under WSL. A wrong guess costs only
// a page nobody sees; the printed address still works.
export const looksLocal = ({env = process.env, platform = process.platform} = {}) => {
  if (env.SSH_CONNECTION || env.SSH_TTY) return false;
  if (platform === 'darwin' || platform === 'win32') return true;
  return Boolean(env.WSL_DISTRO_NAME || env.DISPLAY || env.WAYLAND_DISPLAY);
};

// Each takes the address as one argument, with no shell to read its `&`.
const openerOf = (env, platform) => {
  if (platform === 'darwin') return ['open', []];
  if (platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler']];
  return [env.WSL_DISTRO_NAME ? 'explorer.exe' : 'xdg-open', []];
};

/** Opens the address in the person's browser, without waiting; a failure leaves the printed one. */
export const openBrowser = (url, {env = process.env, platform = process.platform} = {}) => {
  const [command, args] = openerOf(env, platform);
  try {
    const child = spawn(command, [...args, url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    // the printed address still works
  }
};

const escapeHtml = text =>
  text.replace(/[&<>"]/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[ch]);

const page = (res, status, text) => {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'close'
  });
  res.end(
    `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>Program Clerk</title><p>${escapeHtml(text)}</p></html>`
  );
};

// `take` finishes the pairing and answers {ok, lines}, or null when it has finished already; the
// browser's tab shows what it says.
const listen = (state, take) =>
  new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      // Any program here can send a target that is no address, such as `//`.
      const url = URL.canParse(req.url, LOCAL) ? new URL(req.url, LOCAL) : null;
      const code = url?.searchParams.get('code');
      if (req.method !== 'GET' || url?.pathname !== '/' || !code) {
        res.writeHead(404);
        res.end();
        return;
      }
      if (url.searchParams.get('state') !== state) {
        page(res, 400, "This address is not this machine's pairing: pair again.");
        return;
      }
      const result = await take(code);
      if (result === null) {
        page(res, 409, 'This pairing has finished already: see the terminal.');
        return;
      }
      page(res, result.ok ? 200 : 400, `${result.lines.join(' ')} You can close this tab.`);
      server.close();
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () =>
      resolve({port: server.address().port, close: () => server.close()})
    );
  });

// The code is used up by its first claim, which may also have made the key: never sent twice.
const claimOnce = async (base, code, verifier) => {
  try {
    const response = await fetch(`${base}/pairings/claim`, {
      method: 'POST',
      headers: {'user-agent': USER_AGENT, 'content-type': 'application/json'},
      body: JSON.stringify({code, verifier}),
      signal: AbortSignal.timeout(CLAIM_TIMEOUT_MS)
    });
    return {status: response.status, text: await response.text()};
  } catch {
    return null;
  }
};

/** The line for a key given where a pairing's code goes, which is never sent. */
export const KEY_NOT_CODE =
  "That is a key, not this pairing's code, so it was not sent. Recall it on the Keys page, since it has been shown here. The code is the short one the page shows when you select Pair this machine, such as BCDFG-HJKLM.";

const LEFT =
  'The key this machine held before stays: this machine never renewed it, so another may hold it too. Once none uses it, recall it on the Keys page.';

const LATE = 'The pairing waited 30 minutes for the Keys page: pair again.';

const UNANSWERED =
  'Program Clerk did not answer the claim, so its code may be used up and its key made: if a mail names a new key, recall it on the Keys page, then pair again.';

// The key the file held before is recalled only when this machine renewed it, since no other holds it
// then. A next secret that recalls it shows that a renewal landed, though its answer never came.
const recallLine = async (old, env) => {
  const deadline = Date.now() + RECALL_BUDGET_MS;
  const recall = key =>
    call({base: baseOf(env), key: ''}, '/keys/recall', {
      method: 'POST',
      body: {key},
      deadline,
      timeout: RECALL_BUDGET_MS,
      env
    });
  const next = takeNext(old, env);
  let answer = next ? await recall(next) : null;
  if (!next || answer?.status === 404) {
    if (!renewedHere(old, env)) return LEFT;
    answer = await recall(old);
  }
  if (answer?.status === 204) return 'Recalled the key this machine held before.';
  if (answer?.status === 404) return 'The key this machine held before had ended already.';
  const error = jsonOf(answer?.text ?? '')?.error;
  return `The key this machine held before was not recalled${error ? ` (${error})` : ''}: recall it on the Keys page, or it ends at its date.`;
};

export const finishPairing = async (code, {env = process.env} = {}) => {
  if (holdsKey(code)) return {ok: false, lines: [KEY_NOT_CODE]};
  const file = pairingFileOf(env);
  const pairing = jsonOf(readText(file));
  if (typeof pairing?.verifier !== 'string') {
    return {ok: false, lines: ['No pairing was started on this machine: pair again.']};
  }
  rmSync(file, {force: true});
  const answer = await claimOnce(baseOf(env), code, pairing.verifier);
  if (answer === null) return {ok: false, lines: [UNANSWERED]};
  const body = jsonOf(answer.text) ?? {};
  if (answer.status !== 201 || typeof body.key !== 'string' || !body.key) {
    const why = typeof body.error === 'string' ? body.error : `HTTP ${answer.status}`;
    return {ok: false, lines: [`The pairing failed: ${why}`]};
  }
  const old = readText(personKeyFileOf(env)).trim();
  try {
    saveKey(body.key, env);
  } catch (error) {
    return {
      ok: false,
      lines: [
        `Program Clerk made the key "${body.name}", but this machine could not save it (${error.message}). Recall it on the Keys page, and pair again once that file can be written.`
      ]
    };
  }
  const lines = [`This machine is paired: its key "${body.name}" is saved.`];
  if (old && old !== body.key) lines.push(await recallLine(old, env));
  return {ok: true, lines};
};

/**
 * Waits for the code of this machine's pairing `state`: handed over by the browser, where it `listens`, or to
 * `take`. `ended` gives what finishing it said, or null once another command finished or replaced it.
 */
export const awaitPairing = async (state, {env = process.env, listens} = {}) => {
  let taken = false;
  let settle;
  const settled = new Promise(resolve => (settle = resolve));
  const take = async code => {
    if (taken) return null;
    taken = true;
    const result = await finishPairing(code, {env}).catch(error => ({
      ok: false,
      lines: [`The pairing failed: ${error.message}`]
    }));
    settle(result);
    return result;
  };
  const giveUp = result => {
    if (taken) return;
    taken = true;
    settle(result);
  };
  const listener = listens ? await listen(state, take) : null;
  const watch = setInterval(() => {
    if (jsonOf(readText(pairingFileOf(env)))?.state !== state) giveUp(null);
  }, WATCH_MS);
  const timer = setTimeout(giveUp, PAIRING_WAIT_MS, {ok: false, lines: [LATE]});
  const ended = settled.finally(() => {
    clearInterval(watch);
    clearTimeout(timer);
    listener?.close();
  });
  return {port: listener?.port ?? null, take, ended};
};

// Writes its port to `out`.
export const servePairing = async ({
  env = process.env,
  out = text => process.stdout.write(text)
} = {}) => {
  const state = jsonOf(readText(pairingFileOf(env)))?.state;
  if (typeof state !== 'string') return;
  const {port, ended} = await awaitPairing(state, {env, listens: true});
  out(`${port}\n`);
  await ended;
};

// The listener in a process of its own, which outlives the hook that starts it: its port, or null.
const startListener = env =>
  new Promise(resolve => {
    let child;
    try {
      child = spawn(process.execPath, [LISTENER], {
        env,
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true
      });
    } catch {
      resolve(null);
      return;
    }
    let text = '';
    let settled = false;
    const settle = port => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (port === null) child.kill();
      child.stdout.destroy();
      child.unref();
      resolve(port);
    };
    const timer = setTimeout(() => settle(null), LISTENER_START_MS);
    child.on('error', () => settle(null));
    child.on('exit', () => settle(null));
    child.stdout.on('data', chunk => {
      text += chunk;
      const port = /^(\d+)\r?\n/.exec(text)?.[1];
      if (port) settle(Number(port));
    });
  });

const TYPE_BACK = 'type `/pc pair <code>` with the code it shows';

// With a code, finishes this machine's pairing; without one, starts a pairing and leaves a listener
// where a browser here can hand the code over.
export const pairByPrompt = async (code, {env = process.env, open = openBrowser} = {}) => {
  if (code) return (await finishPairing(code, {env})).lines;
  const app = await appForPairing(env);
  if (!app) return [NO_APP];
  const pairing = startPairing({env});
  const port = looksLocal({env}) ? await startListener(env) : null;
  if (port !== null) open(pairingAddress(app, {...pairing, port}), {env});
  return [
    pairingIntro({machine: pairing.machine, opened: port !== null, then: TYPE_BACK}),
    `  ${pairingAddress(app, pairing)}`
  ];
};

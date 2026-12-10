// Pairing a machine: the Keys page makes a key for the machine that asked, and hands its one-time
// code to the machine at `127.0.0.1`, or shows it for the person to type here. The claim proves the
// code is this machine's with the verifier its challenge was made from, so a code read anywhere else
// makes nothing.

import {spawn} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  baseOf,
  keyIdOf,
  personKeyFileOf,
  readText,
  saveKey,
  shortHost,
  stateDir
} from './common.mjs';
import {USER_AGENT, appOf, call, jsonOf} from './http.mjs';
import {renewedHere} from './renew.mjs';

/**
 * How long a terminal waits for the page: a sign-in, the click, and the code's own 10 minutes. A
 * cap on a forgotten terminal; the server says when a code has lapsed.
 */
export const PAIRING_WAIT_MS = 30 * 60_000;

// The server waits 15 s for the account system, after the 5 s of its own first try.
const CLAIM_TIMEOUT_MS = 30_000;
const RECALL_BUDGET_MS = 10_000;
const APP_BUDGET_MS = 10_000;
const MACHINE_MAX = 64;
// The listener `/pc pair` leaves running checks this often whether its pairing still stands.
const WATCH_MS = 1000;
const LISTENER_START_MS = 5000;
const LISTENER = fileURLToPath(new URL('../pair-listener.mjs', import.meta.url));

const pairingFileOf = env => join(stateDir(env), 'pairing.json');

/** The challenge a verifier proves: its SHA-256 in base64url. */
export const challengeOf = verifier => createHash('sha256').update(verifier).digest('base64url');

/**
 * Starts a pairing: its verifier and state, kept in a file only the person can read until a code
 * arrives, since a code typed in a later command needs them. A new pairing replaces the one before.
 */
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

/** The Keys page's address for a pairing; with a port, the page hands the code to it. */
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

/**
 * Whether a browser opened here is one the person sees: not over SSH, and on Linux a display or
 * Windows' own browser under WSL. A wrong guess costs only a page nobody sees; the printed address
 * still works.
 */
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

/**
 * Listens at `127.0.0.1` for the Keys page to hand over the code with this pairing's state. `take`
 * finishes the pairing with the code and answers {ok, lines}, or null when the pairing has finished
 * already; the browser's tab shows what it says. Resolves to {port, close}.
 */
export const listen = (state, take) =>
  new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const code = url.searchParams.get('code');
      if (req.method !== 'GET' || url.pathname !== '/' || !code) {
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

const UNANSWERED =
  'Program Clerk did not answer the claim, so its code may be used up and its key made: if a mail names a new key, recall it on the Keys page, then pair again.';

const recallLine = async (old, env) => {
  const answer = await call({base: baseOf(env), key: ''}, '/keys/recall', {
    method: 'POST',
    body: {key: old},
    deadline: Date.now() + RECALL_BUDGET_MS,
    env
  });
  if (answer?.status === 204) return 'Recalled the key this machine held before.';
  if (answer?.status === 404) return 'The key this machine held before had ended already.';
  const error = jsonOf(answer?.text ?? '')?.error;
  return `The key this machine held before was not recalled${error ? ` (${error})` : ''}: recall it on the Keys page, or it ends at its date.`;
};

const LEFT =
  'The key this machine held before stays: this machine never renewed it, so another may hold it too. Once none uses it, recall it on the Keys page.';

/**
 * Finishes this machine's pairing with the code the page made: claims the key once, saves it, then
 * recalls the key the file held before when this machine renewed it, since no other holds it then.
 * Answers {ok, lines}.
 */
export const finishPairing = async (code, {env = process.env} = {}) => {
  if (keyIdOf(code) !== null) return {ok: false, lines: [KEY_NOT_CODE]};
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
  saveKey(body.key, env);
  const lines = [`This machine is paired: its key "${body.name}" is saved.`];
  if (old && old !== body.key) {
    lines.push(renewedHere(old, env) ? await recallLine(old, env) : LEFT);
  }
  return {ok: true, lines};
};

/**
 * The listener `/pc pair` leaves running (`scripts/pair-listener.mjs`): it waits at `127.0.0.1` for
 * the Keys page to hand over this machine's code and finishes the pairing; it ends then, when its
 * pairing is replaced or finished elsewhere, or after `PAIRING_WAIT_MS`. Writes its port to `out`.
 */
export const servePairing = async ({
  env = process.env,
  out = text => process.stdout.write(text)
} = {}) => {
  const file = pairingFileOf(env);
  const state = jsonOf(readText(file))?.state;
  if (typeof state !== 'string') return;
  let taken = false;
  let end;
  const ended = new Promise(resolve => (end = resolve));
  const take = async code => {
    if (taken) return null;
    taken = true;
    const result = await finishPairing(code, {env});
    end();
    return result;
  };
  const listener = await listen(state, take);
  out(`${listener.port}\n`);
  const watch = setInterval(() => {
    if (!taken && jsonOf(readText(file))?.state !== state) end();
  }, WATCH_MS);
  const timer = setTimeout(end, PAIRING_WAIT_MS);
  await ended;
  clearInterval(watch);
  clearTimeout(timer);
  listener.close();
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

/**
 * `/pc pair` in Claude Code, run by the hook the person's typing starts: with a code, finishes this
 * machine's pairing; without one, starts a pairing, leaves a listener where a browser here can hand
 * the code over, and names the Keys page's address. Answers the lines to show.
 */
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

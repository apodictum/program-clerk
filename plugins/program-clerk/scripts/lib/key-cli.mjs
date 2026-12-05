// `scripts/key.mjs`: the person's own key, saved once in a file only they can read, for a harness
// whose hooks get no plugin option and whose shell gets no session's key file. The key is never
// printed, and the agent never runs `set` or `pair`: the person does, in a terminal of their own.

import {existsSync, rmSync, statSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {KEY_SCRIPT, argsOf, baseOf, personKeyFileOf, readText, saveKey} from './common.mjs';
import {appOf, request} from './http.mjs';
import {
  PAIRING_WAIT_MS,
  finishPairing,
  listen,
  looksLocal,
  openBrowser,
  pairingAddress,
  startPairing
} from './pair.mjs';

const KEY = /^[A-Za-z0-9_-]+$/;

// A line typed in a terminal, read without echo; or everything a pipe sends.
const readKey = (stdin, ask) =>
  new Promise((resolve, reject) => {
    let text = '';
    stdin.setEncoding?.('utf8');
    if (!stdin.isTTY) {
      stdin.on('data', chunk => (text += chunk));
      stdin.on('end', () => resolve(text.trim()));
      stdin.on('error', reject);
      return;
    }
    ask('Key from the Keys page (hidden): ');
    const finish = (error = null) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      ask('\n');
      if (error) reject(error);
      else resolve(text.trim());
    };
    const onData = chunk => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003') return finish(new Error('cancelled'));
        text = ch === '\u007f' || ch === '\b' ? text.slice(0, -1) : text + ch;
      }
    };
    stdin.setRawMode(true);
    stdin.on('data', onData);
    stdin.resume();
  });

// What the server says of a key, in a line that never holds the key.
const verdictOf = async (key, env) => {
  let answer;
  try {
    answer = await request({base: baseOf(env), key}, '/system/resume-brief', {env});
  } catch (error) {
    // a suspended account's line, which says the state of the account, not of the key
    return error.message;
  }
  if (answer === null) return 'Program Clerk did not answer, so the key is unchecked';
  if (answer.status === 200) return 'Program Clerk accepts it';
  return `Program Clerk refused it (HTTP ${answer.status}): make a new one on the account's Keys page`;
};

const finished = ({ok, lines}, out) => {
  if (!ok) throw new Error(lines.join(' '));
  for (const line of lines) out(line);
};

// A code typed in the terminal, each non-empty line handed to `take`.
const readCode = (stdin, ask, take) => {
  const lines = createInterface({input: stdin, terminal: false});
  ask('Code: ');
  lines.on('line', line => {
    const code = line.trim();
    if (!code) {
      ask('Code: ');
      return;
    }
    lines.close();
    take(code);
  });
  return lines;
};

// The Keys page hands the code to the browser's machine, or the person types the one it shows.
const pair = async (code, {env, out, stdin, ask, open}) => {
  if (code) {
    finished(await finishPairing(code, {env}), out);
    return;
  }
  const app = await appOf({base: baseOf(env), key: ''}, {env, deadline: Date.now() + 10_000});
  if (!app) {
    throw new Error(
      "Program Clerk did not name its Keys page's address, so no pairing can start: try again in a minute"
    );
  }
  const pairing = startPairing({env});
  let settle;
  const done = new Promise(resolve => (settle = resolve));
  let taken = false;
  const take = async typed => {
    if (taken) return null;
    taken = true;
    const result = await finishPairing(typed, {env});
    settle(result);
    return result;
  };
  const listener = looksLocal({env}) ? await listen(pairing.state, take) : null;
  const typing = Boolean(stdin.isTTY);
  const then = typing
    ? 'type the code it shows'
    : `run \`node "${KEY_SCRIPT}" pair <code>\` with the code it shows`;
  if (listener) {
    open(pairingAddress(app, {...pairing, port: listener.port}), {env});
    out(
      `Opened the Keys page in your browser to pair this machine as "${pairing.machine}": select Make the key there, and the page hands the key to this machine. If no page opened, open this address on any computer, select Make the key, and ${then}:`
    );
  } else {
    out(
      `To pair this machine as "${pairing.machine}", open this address on any computer, select Make the key, and ${then}:`
    );
  }
  out(`  ${pairingAddress(app, pairing)}`);
  if (!listener && !typing) return;
  const reader = typing ? readCode(stdin, ask, take) : null;
  const timer = setTimeout(() => {
    if (taken) return;
    taken = true;
    settle({ok: false, lines: ['The pairing waited 30 minutes for the Keys page: pair again.']});
  }, PAIRING_WAIT_MS);
  try {
    const result = await done;
    if (reader) ask('\n');
    finished(result, out);
  } finally {
    clearTimeout(timer);
    listener?.close();
    reader?.close();
  }
};

export const run = async (
  argv,
  {
    env = process.env,
    out = line => console.log(line),
    stdin = process.stdin,
    ask = text => process.stderr.write(text),
    open = openBrowser
  } = {}
) => {
  const [command, code] = argsOf(argv)._;
  if (command === 'pair') {
    await pair(code?.trim(), {env, out, stdin, ask, open});
    return;
  }
  const file = personKeyFileOf(env);
  if (command === 'set') {
    const key = await readKey(stdin, ask);
    if (!KEY.test(key)) {
      throw new TypeError(
        'a key holds letters, digits, "_", and "-" only: copy it again from the Keys page'
      );
    }
    const replaced = existsSync(file);
    saveKey(key, env);
    out(`${replaced ? 'replaced' : 'saved'} the key in ${file}`);
    out(await verdictOf(key, env));
    return;
  }
  if (command === 'show') {
    if (!existsSync(file)) {
      out(`no key saved (${file})`);
      return;
    }
    // Windows keeps no Unix mode: the folder's access list guards the file there.
    const mode =
      process.platform === 'win32' ? '' : `, mode ${(statSync(file).mode & 0o777).toString(8)}`;
    out(`a key is saved at ${file}${mode}`);
    out(await verdictOf(readText(file).trim(), env));
    return;
  }
  if (command === 'remove') {
    if (!existsSync(file)) {
      out(`no key saved (${file})`);
      return;
    }
    rmSync(file, {force: true});
    out(`removed the key from ${file}`);
    return;
  }
  throw new TypeError('usage: key.mjs set | show | remove | pair [code]');
};

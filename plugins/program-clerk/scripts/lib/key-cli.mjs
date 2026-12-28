// The key is never printed, and the agent never runs `set` or `pair`: the person does, in a
// terminal of their own.

import {existsSync, rmSync, statSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {argsOf, asksHelp} from './args.mjs';
import {
  KEY_SCRIPT,
  baseOf,
  holdsKey,
  isKeyText,
  personKeyFileOf,
  saveKey,
  savedKeyOf
} from './common.mjs';
import {removeRulesFiles} from './account-rules.mjs';
import {removeKeptRules} from './kept-rules.mjs';
import {request} from './http.mjs';
import {
  KEY_NOT_CODE,
  NO_APP,
  PAIRING_WAIT_MS,
  appForPairing,
  finishPairing,
  forgetPairing,
  listen,
  looksLocal,
  openBrowser,
  pairingAddress,
  pairingIntro,
  startPairing
} from './pair.mjs';
import {forgetRenewals} from './renew.mjs';

const USAGE = 'usage: key.mjs set | show | remove | pair [code]';

/** A line typed in a terminal after `prompt`, read without echo; or everything a pipe sends. */
export const readHidden = (stdin, ask, prompt) =>
  new Promise((resolve, reject) => {
    let text = '';
    stdin.setEncoding?.('utf8');
    if (!stdin.isTTY) {
      stdin.on('data', chunk => (text += chunk));
      stdin.on('end', () => resolve(text.trim()));
      stdin.on('error', reject);
      return;
    }
    ask(prompt);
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

// A code typed in the terminal: the first non-empty line that is not a key, handed to `take`.
const readCode = (stdin, ask, take) => {
  const lines = createInterface({input: stdin, terminal: false});
  ask('Code: ');
  lines.on('line', line => {
    const code = line.trim();
    if (!code) {
      ask('Code: ');
      return;
    }
    if (holdsKey(code)) {
      ask(`${KEY_NOT_CODE}\nCode: `);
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
  const app = await appForPairing(env);
  if (!app) throw new Error(NO_APP);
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
  if (listener) open(pairingAddress(app, {...pairing, port: listener.port}), {env});
  out(pairingIntro({machine: pairing.machine, opened: Boolean(listener), then}));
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
  if (asksHelp(argv)) {
    out(USAGE);
    return;
  }
  // No word is refused, since the refusal would print a key typed here.
  const [command, code] = argsOf(argv, {words: Infinity, usage: USAGE})._;
  if (command === 'pair') {
    await pair(code?.trim(), {env, out, stdin, ask, open});
    return;
  }
  const file = personKeyFileOf(env);
  if (command === 'set') {
    const key = await readHidden(stdin, ask, 'Key from the Keys page (hidden): ');
    if (!isKeyText(key)) {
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
    const key = savedKeyOf(env);
    if (!key) {
      out(
        `${file} holds no key, so nothing reads it: a key is one word of letters, digits, "_", and "-". Pair this machine again, or run set`
      );
      return;
    }
    // Windows keeps no Unix mode: the folder's access list guards the file there.
    const mode =
      process.platform === 'win32' ? '' : `, mode ${(statSync(file).mode & 0o777).toString(8)}`;
    out(`a key is saved at ${file}${mode}`);
    out(await verdictOf(key, env));
    return;
  }
  if (command === 'remove') {
    // A next secret is the live key once its renewal landed, whatever the key file holds.
    forgetRenewals(env);
    forgetPairing(env);
    if (!existsSync(file)) {
      out(`no key saved (${file})`);
      return;
    }
    rmSync(file, {force: true});
    // The rules a key's sessions read go with it, since nothing keeps them current after.
    removeRulesFiles(env);
    removeKeptRules(env);
    out(`removed the key from ${file}`);
    return;
  }
  throw new TypeError(USAGE);
};

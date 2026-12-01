// `scripts/key.mjs`: the person's own key, saved once in a file only they can read, for a harness
// whose hooks get no plugin option and whose shell gets no session's key file. The key is never
// printed, and the agent never runs `set`: the person does, in a terminal of their own.

import {chmodSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {argsOf, baseOf, personKeyFileOf, readText} from './common.mjs';
import {request} from './http.mjs';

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

export const run = async (
  argv,
  {
    env = process.env,
    out = line => console.log(line),
    stdin = process.stdin,
    ask = text => process.stderr.write(text)
  } = {}
) => {
  const [command] = argsOf(argv)._;
  const file = personKeyFileOf(env);
  if (command === 'set') {
    const key = await readKey(stdin, ask);
    if (!KEY.test(key)) {
      throw new TypeError(
        'a key holds letters, digits, "_", and "-" only: copy it again from the Keys page'
      );
    }
    const replaced = existsSync(file);
    mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    writeFileSync(file, `${key}\n`, {mode: 0o600});
    // The mode applies only to a file the write makes; one already there keeps its own.
    chmodSync(file, 0o600);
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
  throw new TypeError('usage: key.mjs set | show | remove');
};

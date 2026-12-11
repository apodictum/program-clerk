// A key renews itself: the machine replaces its secret with one it made, through the server's relay
// to the account system, at a session's start. The account system answers the same pair alike and
// recalls a key whose replaced secret comes with another next one, so every session that holds a key
// sends the one next secret saved for it, and none sends once the key file moved on.

import {execFileSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {linkSync, mkdirSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import * as zlib from 'node:zlib';
import {keyIdOf, personKeyFileOf, readText, saveKey, stateDir} from './common.mjs';
import {call, jsonOf} from './http.mjs';

export const RENEW_EVERY_MS = 7 * 86400000;

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const SECRET_LENGTH = 24;
const CHECKSUM_LENGTH = 6;

// The account system's checksum: the CRC32 of the key's text before it, in six base58 letters.
export const checksumOf = body => {
  let value = zlib.crc32(body);
  let result = '';
  for (let i = 0; i < CHECKSUM_LENGTH; ++i) {
    result = ALPHABET[value % 58] + result;
    value = Math.floor(value / 58);
  }
  return result;
};

const randomBase58 = length => {
  let result = '';
  while (result.length < length) {
    for (const byte of randomBytes(length * 2)) {
      // 232 = 4 * 58: the bytes above it would make some letters likelier
      if (byte >= 232) continue;
      result += ALPHABET[byte % 58];
      if (result.length === length) break;
    }
  }
  return result;
};

/** The same key with a new secret: its prefix and id, 24 random letters, and the checksum. */
export const nextKeyOf = key => {
  const body = `${keyIdOf(key)}_${randomBase58(SECRET_LENGTH)}`;
  return body + checksumOf(body);
};

const run = (command, args) => {
  try {
    return execFileSync(command, args, {encoding: 'utf8', timeout: 3000, windowsHide: true});
  } catch {
    return '';
  }
};

/** The operating system's own ID for this computer, or null when it has none to read. */
export const machineIdOf = (platform = process.platform) => {
  let id = '';
  if (platform === 'linux') {
    // An image built without systemd's first boot holds `uninitialized`, the same on every copy.
    id = [readText('/etc/machine-id'), readText('/var/lib/dbus/machine-id')]
      .map(text => text.trim())
      .find(text => /^[0-9a-f]{32}$/i.test(text));
  } else if (platform === 'darwin') {
    id =
      /"IOPlatformUUID" = "([^"]+)"/.exec(
        run('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])
      )?.[1] ?? '';
  } else if (platform === 'win32') {
    const answer = run('reg', [
      'query',
      'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
      '/v',
      'MachineGuid'
    ]);
    id = /MachineGuid\s+REG_SZ\s+(\S+)/.exec(answer)?.[1] ?? '';
  }
  return id || null;
};

// The account system keeps the first code a key renews with and refuses any other after it, so
// this formula is a contract with every key already renewed.
/** The computer's code: a SHA-256 in base64url over the machine's ID and the key's id. */
export const computerOf = (machineId, keyId) =>
  createHash('sha256').update(`${machineId}\t${keyId}`).digest('base64url');

const SYSTEMS = {linux: 'linux', darwin: 'macos', win32: 'windows'};

const renewingDirOf = env => join(stateDir(env), 'renewing');
const recordFileOf = env => join(stateDir(env), 'renewal.json');
/** Where a renewal's refusal waits for the next session's start to say it. */
export const saidFileOf = env => join(stateDir(env), 'renewal-said.json');

const pendingFileOf = (key, env) =>
  join(renewingDirOf(env), `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`);

const currentKey = env => readText(personKeyFileOf(env)).trim();

// This machine's last renewal of the key, or null when it never renewed it.
const renewalOf = (key, env) => {
  const record = jsonOf(readText(recordFileOf(env)));
  return record?.id === keyIdOf(key) ? record : null;
};

/**
 * Whether this machine renewed the key: its text is then this machine's alone, since the copies
 * elsewhere stopped a minute after.
 */
export const renewedHere = (key, env = process.env) => renewalOf(key, env) !== null;

/**
 * The end of the key's 90-day approval, as its last renewal here answered it, or null. A key renews
 * itself until then, unless its person approves it again with Keep on the Keys page.
 */
export const renewsUntilOf = (key, env = process.env) => {
  const record = renewalOf(key, env);
  // a record written before the camelCase names keeps its old one until the next renewal
  const until = record?.renewsUntil ?? record?.renews_until;
  return typeof until === 'string' ? until : null;
};

/** Whether this machine never renewed the key, or last renewed it a week ago or more. */
export const isDue = (key, {env = process.env, now = Date.now()} = {}) => {
  const record = renewalOf(key, env);
  const renewedLately = record !== null && now - Date.parse(record.at) < RENEW_EVERY_MS;
  return !renewedLately;
};

const nextOf = file => {
  const next = jsonOf(readText(file))?.next;
  return typeof next === 'string' && next ? next : null;
};

/**
 * The next secret saved for `key`, made and saved first when there is none: written whole, then
 * linked into place, so two sessions that try at once read the one that landed. Null when it
 * cannot be read or written. `made` says whether this call made it.
 */
const pendingOf = (key, env) => {
  const file = pendingFileOf(key, env);
  const kept = nextOf(file);
  if (kept) return {next: kept, made: false, file};
  const temp = `${file}.${process.pid}.${randomBase58(8)}.tmp`;
  try {
    mkdirSync(renewingDirOf(env), {recursive: true, mode: 0o700});
    writeFileSync(temp, JSON.stringify({next: nextKeyOf(key)}), {mode: 0o600});
    linkSync(temp, file);
    return {next: nextOf(file), made: true, file};
  } catch (error) {
    if (error?.code !== 'EEXIST') return null;
    const next = nextOf(file);
    return next ? {next, made: false, file} : null;
  } finally {
    rmSync(temp, {force: true});
  }
};

const say = (message, env) => {
  try {
    writeFileSync(saidFileOf(env), JSON.stringify({message}), {mode: 0o600});
  } catch {
    // the refusal comes again at the next renewal
  }
};

// After a renewal the key file names another key, so no session sends what these hold.
const clearPending = env => {
  const dir = renewingDirOf(env);
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) rmSync(join(dir, name), {force: true});
};

const DEFECTS = new Set(['badNext', 'badComputer', 'badSystem']);
const PASSED_ON = new Set(['otherMachine', 'keyRecalled', 'termsNotAccepted', 'notIncluded']);

/**
 * Renews the key in the person's key file when it is due, or when a next secret already waits for
 * it. Resolves to what happened: `renewed`, `refused`, `waits` (try again at the next start), or
 * the reason nothing was sent.
 */
export const renewKey = async (
  conn,
  {env = process.env, deadline, now = Date.now(), machineId = machineIdOf()} = {}
) => {
  if (conn?.source !== 'file') return 'not the key file';
  const {key} = conn;
  const keyId = keyIdOf(key);
  if (!keyId) return 'not a renewable key';
  if (!machineId) return 'no machine ID';
  const waiting = nextOf(pendingFileOf(key, env)) !== null;
  if (!waiting && !isDue(key, {env, now})) return 'not due';
  // A dead key's renewal spends the address's tries, so only a live one goes, or one whose next
  // secret may already have replaced it.
  const check = await call(conn, '/keys/me', {deadline, env});
  if (check === null) return 'waits';
  const live = check.status === 200 || (check.status === 401 && waiting);
  if (!live) return 'not checked';
  const pending = pendingOf(key, env);
  if (pending === null) return 'waits';
  if (currentKey(env) !== key) {
    if (pending.made) rmSync(pending.file, {force: true});
    return 'moved on';
  }
  const system = SYSTEMS[process.platform];
  const answer = await call({base: conn.base, key: ''}, '/keys/renew', {
    method: 'POST',
    body: {
      key,
      next: pending.next,
      computer: computerOf(machineId, keyId),
      ...(system && {system})
    },
    deadline,
    env
  });
  if (answer === null) return 'waits';
  if (answer.status === 200) {
    if (currentKey(env) === key) saveKey(pending.next, env);
    const until = jsonOf(answer.text)?.renewsUntil;
    const record = {
      id: keyId,
      at: new Date(now).toISOString(),
      ...(typeof until === 'string' && {renewsUntil: until})
    };
    writeFileSync(recordFileOf(env), JSON.stringify(record));
    clearPending(env);
    rmSync(saidFileOf(env), {force: true});
    return 'renewed';
  }
  const {code, error} = jsonOf(answer.text) ?? {};
  if (answer.status === 404 || DEFECTS.has(code) || code === 'keyRecalled') {
    rmSync(pending.file, {force: true});
  }
  if (DEFECTS.has(code)) {
    say(`the plugin sent a renewal the account system refused, a defect: ${error}`, env);
    return 'refused';
  }
  if (PASSED_ON.has(code)) {
    say(error, env);
    return 'refused';
  }
  return answer.status === 404 ? 'refused' : 'waits';
};

/** The line a session's start prints for the last renewal's refusal, once; null for none. */
export const saidLine = (env = process.env) => {
  const file = saidFileOf(env);
  const message = jsonOf(readText(file))?.message;
  rmSync(file, {force: true});
  return typeof message === 'string' && message
    ? `[pc] The key in the key file was not renewed: ${message}`
    : null;
};

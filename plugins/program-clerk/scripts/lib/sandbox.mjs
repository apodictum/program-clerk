// A harness whose sandbox holds the agent's commands (`sandbox` in its adapter): a script there
// reaches no server, and writes in the checkout and the temp folder alone, while the hooks run
// outside. The person lets a command out, once for all by a saved rule on its first words. The one
// command such a rule names is the launcher a session's start keeps in the state folder, `run.mjs`,
// since the scripts' own path changes at every update. What runs there is in `run.mjs` beside this
// file.

import {randomBytes} from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve, sep} from 'node:path';
import {gitFolderOf} from './checkout.mjs';
import {
  MADE,
  SESSION_ID,
  cacheDir,
  pruneOlder,
  readText,
  sessionOf,
  stateDir,
  writePrivate
} from './common.mjs';
import {callerOf} from './harness.mjs';
import {launcherOf} from './launchers.mjs';
import {sweepRoot} from './sweep-files.mjs';

export const LAUNCHER = 'run.mjs';

const LAUNCHED = new Set([
  'check',
  'digest',
  'folder',
  'key-scan',
  'lint',
  'notes',
  'queue',
  'reflect',
  'rules',
  'rules-review',
  'sweep/compact',
  'sweep/enrich',
  'sweep/retire',
  'sweep/sweep',
  'sweep/triage',
  'wrap'
]);
// Options that name a file to write.
const WRITES = /^--(?:out|state)(?:=|$)/;
// The one that names another folder, which git would run in.
const ELSEWHERE = /^--from(?:=|$)/;
const SHEET = /^--(?:plan|worksheet)(?:=(.*))?$/s;

// The pages shown are noted beside a worksheet, and a plan names the file to send, so each is one
// the scripts made. A script reads a relative path from the folder it runs in.
const isOwnSheet = (path, env, folder) => resolve(folder, path).startsWith(sweepRoot(env) + sep);

const sheetsOf = args =>
  args.flatMap((arg, i) => {
    const named = SHEET.exec(arg);
    return named ? [named[1] ?? args[i + 1] ?? ''] : [];
  });

/**
 * Whether the launcher runs the script with these arguments, in `folder`: it takes no other folder, no
 * key, and no file to write.
 */
export const isLaunched = (name, args, env = process.env, folder = '') => {
  if (name === 'handoff')
    return args[0] === 'verify'
      ? !args.some(arg => ELSEWHERE.test(arg))
      : args.length === 1 && args[0] === 'who';
  // A cut names files to delete outside the temp folder.
  if (name === 'rules' && args[0] === 'memory-cut') return false;
  return (
    LAUNCHED.has(name) &&
    !args.some(arg => WRITES.test(arg)) &&
    sheetsOf(args).every(path => isOwnSheet(path, env, folder))
  );
};

// ── the checkout a session opened in, on record out of the agent's reach ─

const checkoutFile = (sessionId, env) => join(cacheDir(env), 'sessions', `${sessionId}.checkout`);

export const markCheckout = (sessionId, cwd, env = process.env) =>
  writePrivate(checkoutFile(sessionId, env), cwd ? gitFolderOf(cwd) : '');

/** '' for a session that opened in none, or whose start left no record. */
export const openedIn = (env = process.env) => {
  const sessionId = sessionOf(env);
  return SESSION_ID.test(sessionId) ? readText(checkoutFile(sessionId, env)) : '';
};

const MADE_KEPT_MS = 864e5;

const folderAt = (folder, inTemp, tempFolder = '') => {
  if (inTemp) {
    const temp = join(tmpdir(), tempFolder);
    mkdirSync(temp, {recursive: true});
    // A run cut short leaves its own.
    pruneOlder(temp, MADE_KEPT_MS, {match: name => name.startsWith(MADE)});
    return mkdtempSync(join(temp, MADE));
  }
  mkdirSync(folder, {recursive: true, mode: 0o700});
  return folder;
};

/** A new folder in the temp folder, where the agent writes a file for one script to take. */
export const workFolder = (env = process.env) => folderAt('', true, callerOf([], env).tempFolder);

/** A folder an agent writes in for a script to read: `folder`, or a new one it can write in. */
export const agentFolder = (folder, env = process.env) => {
  const {sandbox, readsInTemp, consent, tempFolder} = callerOf([], env);
  return folderAt(folder, Boolean(sandbox || readsInTemp || consent), tempFolder);
};

/** A folder a script writes in for an agent to read: `folder`, or a new one it can read unasked. */
export const pagesFolder = (folder, env = process.env) => {
  const {readsInTemp, tempFolder} = callerOf([], env);
  return folderAt(folder, Boolean(readsInTemp), tempFolder);
};

/** Removes a folder one of these made in the temp folder, or in a harness's own there, and no other. */
export const dropAgentFolder = folder => {
  const up = dirname(folder);
  if ((up === tmpdir() || dirname(up) === tmpdir()) && basename(folder).startsWith(MADE))
    rmSync(folder, {recursive: true, force: true});
};

export const isThere = path => {
  try {
    return Boolean(lstatSync(path));
  } catch {
    return false;
  }
};

/** A path with its links followed, '' when one leads nowhere; what is not there yet stays as named. */
export const realOf = path => {
  const full = resolve(path);
  const up = dirname(full);
  if (!isThere(full) && up !== full) {
    const real = realOf(up);
    return real && join(real, basename(full));
  }
  try {
    return realpathSync(full);
  } catch {
    return '';
  }
};

/**
 * Whether a file, there or not yet, is in a folder one of these made in the temp folder, or in a
 * harness's own there.
 */
export const isInAgentFolder = path => {
  const real = realOf(path);
  const temp = realOf(tmpdir());
  if (!temp || !real.startsWith(temp + sep)) return false;
  const parts = real.slice(temp.length + 1).split(sep);
  const at = parts[0].startsWith(MADE) ? 0 : 1;
  return (
    parts.length > at + 1 &&
    parts[at].startsWith(MADE) &&
    isThere(join(temp, ...parts.slice(0, at + 1)))
  );
};

/**
 * Whether a path that a kept file names is where `agentFolder(folder)` put it. An agent can write such
 * a file in some harnesses, and the script that reads it runs outside the agent's sandbox.
 */
export const isFromAgentFolder = (path, folder) => {
  const [real, own] = [realOf(path), realOf(folder)];
  return isInAgentFolder(path) || (own !== '' && real.startsWith(own + sep));
};

// ── a command the sandbox holds ─────────────────────────────────────────

// `mkdirSync` says ENOENT for a folder it may not make in a read-only file system.
const REFUSED = new Set(['EACCES', 'ENOENT', 'EPERM', 'EROFS']);

const refusesWrites = folder => {
  const file = join(folder, `.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    mkdirSync(folder, {recursive: true, mode: 0o700});
    writeFileSync(file, '');
    rmSync(file, {force: true});
    return false;
  } catch (error) {
    return REFUSED.has(error.code);
  }
};

const PLAIN = /^[\w@%+=:,./-]+$/;

const quoted = arg => {
  if (PLAIN.test(arg)) return arg;
  return arg.includes("'") ? `"${arg.replace(/[\\"$`]/g, '\\$&')}"` : `'${arg}'`;
};

const commandOf = words => ['node', ...words.map(quoted)].join(' ');

/** A script's name for the launcher, from a path to it in any copy of the plugin. */
export const scriptOf = path =>
  path
    .replace(/\\/g, '/')
    .split('/scripts/')
    .at(-1)
    .replace(/\.mjs$/, '');

/** Throws how to run this command again when the harness's sandbox holds it, before it does anything. */
export const stopInSandbox = (env = process.env, argv = process.argv, cwd = process.cwd()) => {
  const {sandbox} = callerOf([], env);
  if (!sandbox || !refusesWrites(stateDir(env))) return;
  const [, path = '', ...args] = argv;
  const name = scriptOf(path);
  const held = `[pc] ${sandbox.name} keeps this command from Program Clerk's server and folders, so it did nothing.`;
  if (!sandbox.launches) throw new Error(`${held} Run the same command again, ${sandbox.ask()}`);
  const launcher = launcherOf(LAUNCHER, env);
  const top = existsSync(launcher) ? openedIn(env) : '';
  if (top && top === gitFolderOf(cwd) && isLaunched(name, args, env, top))
    throw new Error(
      [
        `${held} Run it again, as`,
        commandOf([launcher, name, ...args]),
        sandbox.ask(['node', launcher]),
        "Run the plugin's other scripts that way from now on, and tell each agent you start to: put that launcher between `node` and the script, with nothing else in the command, no redirect or variable."
      ].join('\n')
    );
  const hooks = top ? '' : `\n${sandbox.noHooks}`;
  throw new Error(`${held} Run the same command again, ${sandbox.ask()}${hooks}`);
};

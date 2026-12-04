import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {cacheDir, hashOf, pruneOlder, readText, shortHost} from './common.mjs';

const GIT_MS = 2000;

/**
 * git's output, trimmed. An error status is git's answer for "none", '' where the caller takes one
 * (`none`). Any other failure (a stall past its time, a signal, no git, or a status where the caller
 * knows there is an answer) runs once more with twice the time, both within `until`, then throws: a
 * caller never reads a failure as "none".
 */
export const git = (dir, args, {until = Infinity, none = true} = {}) => {
  let failure;
  let how = 'did not answer';
  for (const cap of [GIT_MS, 2 * GIT_MS]) {
    const left = until - Date.now();
    if (left <= 0) break;
    try {
      return execFileSync('git', ['-C', dir, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: Math.min(cap, left),
        windowsHide: true
      }).trim();
    } catch (error) {
      const exited = !error.code && !error.signal;
      if (exited && none) return '';
      failure = error;
      how = exited ? `exited with status ${error.status}` : 'did not answer';
    }
  }
  throw new Error(`git ${how}: git -C ${dir} ${args.join(' ')}`, {cause: failure});
};

const isDirectory = path => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const underGit = dir => {
  for (let at = resolve(dir); ;) {
    if (existsSync(join(at, '.git'))) return true;
    const up = dirname(at);
    if (up === at) return false;
    at = up;
  }
};

const slashed = path => path.replace(/\\/g, '/');

const realOf = path => {
  try {
    return slashed(realpathSync(path));
  } catch {
    return slashed(path);
  }
};

/**
 * The top of the checkout holding `dir`, or '' outside one and for no folder; throws when git does not
 * answer by `until`.
 */
export const topOf = (dir, until) => {
  // `git -C ''` reads the process's own folder, a plugin's root under some harnesses.
  if (!dir || !underGit(dir)) return '';
  const top = git(dir, ['rev-parse', '--show-toplevel'], {until});
  return top ? realOf(top) : '';
};

// A Write may create a file whose folders do not exist yet.
export const topOfPath = (path, until) => {
  let dir = path;
  while (!isDirectory(dir)) {
    const up = dirname(dir);
    if (up === dir) return '';
    dir = up;
  }
  return topOf(dir, until);
};

// Past this much `git status` output a checkout gets no mark, and its session is judged without one.
const MARK_LIMIT = 4 * 1024 * 1024;
const MARK_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The checkout's state as a hash: HEAD, and each changed or untracked file with its size and time;
 * null when git cannot say within `budget` milliseconds.
 */
export const markOf = (top, budget = 2000) => {
  const until = Date.now() + budget;
  const run = (...args) =>
    execFileSync('git', ['-C', top, ...args], {
      encoding: 'utf8',
      env: {...process.env, GIT_OPTIONAL_LOCKS: '0'},
      maxBuffer: MARK_LIMIT,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: Math.max(1, until - Date.now()),
      windowsHide: true
    });
  let status;
  try {
    status = run('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all');
  } catch {
    return null;
  }
  let head = '';
  try {
    head = run('rev-parse', '--verify', '-q', 'HEAD').trim();
  } catch {
    if (Date.now() >= until) return null;
    // no commit yet
  }
  const parts = [head];
  for (const entry of status.split('\0')) {
    if (!entry) continue;
    if (Date.now() >= until) return null;
    let stamp = '';
    try {
      const stat = statSync(join(top, entry.slice(3)));
      stamp = `${stat.size} ${stat.mtimeMs}`;
    } catch {
      // deleted: its entry alone
    }
    parts.push(entry, stamp);
  }
  return hashOf(parts.join('\t'));
};

const markFileOf = (session, env) => join(cacheDir(env), 'marks', session);

/** Keeps the checkout's mark for the session once: a compaction or a resume keeps the first. */
export const keepMark = (session, top, env = process.env) => {
  const file = markFileOf(session, env);
  if (existsSync(file)) return;
  const mark = markOf(top);
  if (mark === null) return;
  pruneOlder(dirname(file), MARK_KEEP_MS);
  try {
    mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    writeFileSync(file, `${top}\t${mark}`, {flag: 'wx', mode: 0o600});
  } catch {
    // another start of the session wrote it first
  }
};

/**
 * Whether the checkout differs from the mark kept at the session's start, undefined when either
 * side is unknown or git takes longer than `budget` milliseconds; the mark goes.
 */
export const changedSinceMark = (session, top, budget, env = process.env) => {
  const file = markFileOf(session, env);
  const kept = readText(file);
  try {
    rmSync(file, {force: true});
  } catch {
    // left for the prune
  }
  const tab = kept.lastIndexOf('\t');
  if (tab < 0 || kept.slice(0, tab) !== top) return undefined;
  const mark = markOf(top, budget);
  return mark === null ? undefined : mark !== kept.slice(tab + 1);
};

export const isLinkedWorktree = top => {
  try {
    return /\/worktrees\//.test(slashed(readFileSync(join(top, '.git'), 'utf8')));
  } catch {
    return false;
  }
};

// The same rewrite as the shell hooks' sed, so both sides compute one key for one repository.
export const normalizeRemote = url =>
  url
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
    .replace(/^[^/@]*@/, '')
    .replace(':', '/')
    .replace(/\.git$/, '')
    .replace(/\/$/, '');

/**
 * Whether the checkout's own config names an origin URL; undefined when the file cannot say: a linked
 * worktree's or a submodule's `.git` is a file, and an include may hold the remote.
 */
const originInConfig = top => {
  let text;
  try {
    text = readFileSync(join(top, '.git', 'config'), 'utf8');
  } catch {
    return undefined;
  }
  let inOrigin = false;
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    const header = /^\[([^\]]*)\](.*)$/.exec(line);
    if (header) {
      const section = header[1].trim();
      if (/^include(?:if)?\b/i.test(section)) return undefined;
      inOrigin = isOrigin(section);
      line = header[2].trim();
    }
    if (inOrigin && /^url\s*=/i.test(line)) return true;
  }
  return false;
};

// git matches a section's name in any case, and a quoted subsection's name as written.
const isOrigin = section => {
  const quoted = /^([\w.-]+)\s+"(.*)"$/.exec(section);
  return quoted
    ? quoted[1].toLowerCase() === 'remote' && quoted[2] === 'origin'
    : section.toLowerCase() === 'remote.origin';
};

/**
 * The checkout's origin, normalized, or '' with none; throws when git does not answer by `until`, or
 * fails where the config names an origin. The config says whether there is one; git gives its URL,
 * with its `insteadOf` rewrites.
 */
export const remoteOf = (top, until) => {
  const named = originInConfig(top);
  if (named === false) return '';
  const url = git(top, ['remote', 'get-url', 'origin'], {until, none: named === undefined});
  return normalizeRemote(url);
};

/**
 * A checkout's lease key in a mode, and the role its handoffs are addressed to. A repository with no
 * remote cannot be shared, so its key names the host and the path in either mode.
 */
export const keysOf = (top, mode, remote = remoteOf(top)) => {
  if (!remote) {
    const key = `repo:${shortHost()}:${top}`;
    return {resource: key, role: key};
  }
  const role = `repo:${remote}`;
  return {resource: mode === 'repository' ? role : `${role}@${shortHost()}:${top}`, role};
};

/**
 * The name a person wrote for the project, or its folder's. A linked worktree's folder says nothing
 * of its project, so its main checkout stands for it.
 */
export const folderNameOf = (top, until) => {
  const marker = join(top, '.claude', 'pc-project');
  if (existsSync(marker)) return readFileSync(marker, 'utf8').trim();
  if (isDirectory(join(top, '.git'))) return basename(top);
  const common = git(top, ['rev-parse', '--path-format=absolute', '--git-common-dir'], {until});
  return basename(common && basename(common) === '.git' ? dirname(common) : top);
};

export const PROJECT = /^[a-z0-9][a-z0-9.-]*$/;

/**
 * A project's name in the form the server takes: lowercase, a hyphen for each other character, a
 * letter or a digit first; '' when none is left. The docs give agents without the plugin this rule.
 */
export const projectNameOf = folder =>
  folder
    .toLowerCase()
    .replace(/[^a-z0-9.-]/gu, '-')
    .replace(/^[.-]+/, '');

export const projectOf = (top, until) => projectNameOf(folderNameOf(top, until));

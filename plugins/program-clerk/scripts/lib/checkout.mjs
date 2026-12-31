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
import {basename, dirname, join, posix, resolve} from 'node:path';
import {
  SESSION_FILES_KEPT_MS,
  cacheDir,
  hashOf,
  pruneOlder,
  readText,
  shortHost
} from './common.mjs';

const GIT_MS = 2000;

// An error status is git's answer for "none", '' where the caller takes one (`none`). Any other
// failure runs once more with twice the time, within `until`, then throws: never read one as
// "none".
export const git = (dir, args, {until = Infinity, none = true} = {}) => {
  let failure;
  let how = 'did not answer';
  for (const cap of [GIT_MS, 2 * GIT_MS]) {
    const left = until - Date.now();
    if (left <= 0) break;
    try {
      return execFileSync('git', ['-C', dir, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: Math.min(cap, left),
        windowsHide: true
      }).trim();
    } catch (error) {
      const exited = !error.code && !error.signal;
      if (exited && none) return '';
      failure = error;
      const why = /^fatal: .+/m.exec(error.stderr)?.[0];
      how = exited
        ? `exited with status ${error.status}${why ? ` (${why})` : ''}`
        : 'did not answer';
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

const slashed = path => path.replace(/\\/g, '/');

const realOf = path => {
  try {
    return slashed(realpathSync(path));
  } catch {
    return slashed(path);
  }
};

/** The nearest folder at or above `dir` with a `.git`, with no git asked; '' for none. */
export const gitFolderOf = dir => {
  for (let at = resolve(dir); ;) {
    if (existsSync(join(at, '.git'))) return realOf(at);
    const up = dirname(at);
    if (up === at) return '';
    at = up;
  }
};

// '' outside a checkout and for no folder; throws when git does not answer by `until`, or refuses the
// repository, as it does another user's.
export const topOf = (dir, until) => {
  // `git -C ''` reads the process's own folder, a plugin's root under some harnesses.
  const folder = dir && gitFolderOf(dir);
  if (!folder) return '';
  const top = git(dir, ['rev-parse', '--show-toplevel'], {until});
  if (top) return realOf(top);
  // A stray `.git` has no HEAD, and a bare repository answers this.
  const gitDir = gitDirOf(folder);
  if (gitDir && existsSync(join(gitDir, 'HEAD')))
    git(dir, ['rev-parse', '--git-dir'], {until, none: false});
  return '';
};

// A Write may create a file whose folders do not exist yet. git is not asked about a path in `known`, a
// checkout's top it gave before.
export const topOfPath = (path, until, known) => {
  let dir = path;
  while (!isDirectory(dir)) {
    const up = dirname(dir);
    if (up === dir) return '';
    dir = up;
  }
  return known && gitFolderOf(realOf(dir)) === known ? known : topOf(dir, until);
};

// Past this much `git status` output a checkout gets no mark, and its session is judged without one.
const MARK_LIMIT = 4 * 1024 * 1024;

// HEAD, and each changed or untracked file with its size and time, a submodule's too; null when git
// cannot say within `budget` milliseconds.
export const markOf = (top, budget = 2000) => {
  const until = Date.now() + budget;
  const inTime = () => {
    if (Date.now() >= until) throw new Error('no time left');
  };
  const partsOf = (dir, as = []) => {
    const run = args =>
      execFileSync('git', ['-C', dir, ...as, ...args], {
        encoding: 'utf8',
        env: {...process.env, GIT_OPTIONAL_LOCKS: '0'},
        maxBuffer: MARK_LIMIT,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: Math.max(1, until - Date.now()),
        windowsHide: true
      });
    const status = run([...STATUS, '-z', '--no-renames', '--untracked-files=all']);
    let head = '';
    try {
      head = run(['rev-parse', '--verify', '-q', 'HEAD']).trim();
    } catch {
      // no commit yet
      inTime();
    }
    const parts = [head];
    for (const entry of status.split('\0')) {
      if (!entry) continue;
      inTime();
      let stamp = '';
      try {
        const stat = statSync(join(dir, entry.slice(3)));
        stamp = `${stat.size} ${stat.mtimeMs}`;
      } catch {
        // deleted: its entry alone
      }
      parts.push(entry, stamp);
    }
    return parts;
  };
  try {
    const parts = partsOf(top);
    for (const {path, as} of submodulesOf(top, until))
      if (as) parts.push(path, ...partsOf(join(top, path), as));
    return hashOf(parts.join('\t'));
  } catch {
    return null;
  }
};

const markFileOf = (session, env) => join(cacheDir(env), 'marks', session);

/** Keeps the checkout's mark for the session once: a compaction or a resume keeps the first. */
export const keepMark = (session, top, env = process.env) => {
  const file = markFileOf(session, env);
  if (existsSync(file)) return;
  const mark = markOf(top);
  if (mark === null) return;
  pruneOlder(dirname(file), SESSION_FILES_KEPT_MS);
  try {
    mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    writeFileSync(file, `${top}\t${mark}`, {flag: 'wx', mode: 0o600});
  } catch {
    // another start of the session wrote it first
  }
};

// Undefined when either side is unknown or git takes longer than `budget` milliseconds; the mark
// goes.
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

// A submodule's `.git` is a file of the work tree, so whatever edits the checkout's files can point it
// at a repository whose configuration names a program, and git starts that. So git opens no submodule
// by itself, which this option alone sees to, `.gitmodules` being such a file too, and is pointed at
// the repository the checkout's own `.git` keeps for one.
/** A `git status` that opens no submodule, and names one that is on another commit. */
export const STATUS = ['status', '--porcelain', '--ignore-submodules=dirty'];

/** Where a folder's `.git` leads, itself or the folder it names; '' for none. */
export const gitDirOf = folder => {
  const at = join(folder, '.git');
  if (isDirectory(at)) return realOf(at);
  const named = /^gitdir: (.+)/.exec(readText(at))?.[1].trim();
  return named ? realOf(resolve(folder, named)) : '';
};

const OUTSIDE = /^(?:\.\.?$|\.\.\/|\/|[a-z]:)/i;

/**
 * The submodules `.gitmodules` lists under `top`: each one's `path`; `as`, the options for a git run
 * there to open the repository the checkout keeps for it, or null when its `.git` leads to no such
 * one; and whether git is told to leave its changes alone (`quiet`).
 */
export const submodulesOf = (top, until) => {
  if (!existsSync(join(top, '.gitmodules'))) return [];
  const listed = git(top, ['config', '--file', '.gitmodules', '--get-regexp', '^submodule\\.'], {
    until
  });
  const modules = new Map();
  for (const line of listed.split(/\r?\n/)) {
    const [, name, key, value] = /^submodule\.(.+)\.(path|ignore) (.+)$/.exec(line) ?? [];
    if (name) modules.set(name, {...modules.get(name), [key]: value});
  }
  const own = gitDirOf(top);
  return [...modules.values()]
    .filter(({path}) => path !== undefined && !OUTSIDE.test(posix.normalize(path)))
    .map(({path, ignore}) => {
      const gitDir = gitDirOf(join(top, path));
      return {
        path,
        as: own && gitDir.startsWith(`${own}/`) ? [`--git-dir=${gitDir}`, '--work-tree=.'] : null,
        quiet: ignore === 'dirty' || ignore === 'all'
      };
    });
};

export const isLinkedWorktree = top => {
  try {
    return /\/worktrees\//.test(slashed(readFileSync(join(top, '.git'), 'utf8')));
  } catch {
    return false;
  }
};

// In repository mode a linked worktree is where a non-holder works: the repository's lease stays with
// its main checkout, so a session there claims none and its edits need none.
export const outsideLease = (top, mode) => mode === 'repository' && isLinkedWorktree(top);

// The names hosts answer SSH under on port 443, as their docs give them.
const SSH_HOSTS = {'ssh.github.com': 'github.com', 'altssh.gitlab.com': 'gitlab.com'};

const HOST = '([a-z0-9][^/:@]*)';
const URL_FORM = new RegExp(String.raw`^[a-z][a-z0-9+.-]*://(?:[^/]*@)?${HOST}(?::\d*)?/(.+)$`);
// git's `user@host:path`, which has no port.
const SCP_FORM = new RegExp(String.raw`^(?:[^/:]*@)?${HOST}:(?!//)(.+)$`);
const BARE_FORM = new RegExp(String.raw`^(?:[^/:]*@)?${HOST}/(.+)$`);
// `C:\repo` and `C:/repo`, which the second form would read as a host.
const DRIVE = /^[a-z]:[\\/]/;

// `host/path` in lowercase, or '' for a path on this machine. Every side that keys a lease or names
// a project computes this one form (`AGENTS.md`). `hostOf` gives the host an SSH alias stands for.
export const addressOf = (url, hostOf = host => host) => {
  const text = url.trim().toLowerCase();
  if (DRIVE.test(text)) return '';
  const [, named, path] = URL_FORM.exec(text) ?? SCP_FORM.exec(text) ?? BARE_FORM.exec(text) ?? [];
  if (named === undefined) return '';
  const standard = path
    .replace(/[?#].*$/, '')
    .split('/')
    .filter(Boolean)
    .join('/')
    .replace(/\.git$/, '');
  if (!standard) return '';
  const host = hostOf(named);
  return `${SSH_HOSTS[host] ?? host}/${standard}`;
};

// `ssh -G` prints the person's configuration without connecting. A name with a dot is taken for a
// host.
const sshHostOf = name => {
  if (name.includes('.')) return name;
  try {
    const config = execFileSync('ssh', ['-G', name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1000,
      windowsHide: true
    });
    return /^hostname (\S+)$/im.exec(config)?.[1].toLowerCase() ?? name;
  } catch {
    return name;
  }
};

// Undefined when the file cannot say: a linked worktree's or a submodule's `.git` is a file, and an
// include may hold the remote.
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
 * An origin's URL with no secret in it. Over HTTP a user name can be a token, so the user goes whole;
 * in another scheme the password alone, since SSH needs its user.
 */
export const withoutSecret = url =>
  url
    .replace(/^(https?:\/\/)[^/]*@/i, '$1')
    .replace(/^([a-z][a-z0-9+.-]*:\/\/[^/@:]*):[^/]*@/i, '$1@');

// `{url, address}`, each '' with no origin; throws when git does not answer by `until`, or fails where the
// config names an origin. The URL is git's, with its `insteadOf` rewrites and any secret in it.
export const originOf = (top, until) => {
  const named = originInConfig(top);
  if (named === false) return {url: '', address: ''};
  const url = git(top, ['remote', 'get-url', 'origin'], {until, none: named === undefined});
  return {url, address: addressOf(url, /^https?:/i.test(url) ? undefined : sshHostOf)};
};

/** The origin's address, or its URL when that is none, such as a path on this machine; '' with no origin. */
export const remoteOf = (top, until) => {
  const {url, address} = originOf(top, until);
  return address || withoutSecret(url);
};

// A repository with no remote cannot be shared, so its key names the host and the path in either
// mode.
export const keysOf = (top, mode, remote = remoteOf(top)) => {
  if (!remote) {
    const key = `repo:${shortHost()}:${top}`;
    return {resource: key, role: key};
  }
  const role = `repo:${remote}`;
  return {resource: mode === 'repository' ? role : `${role}@${shortHost()}:${top}`, role};
};

export const PROJECT = /^[a-z0-9][a-z0-9.-]*$/;

// In the form the server takes; '' when no character is left.
export const projectNameOf = text =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9.-]/gu, '-')
    .replace(/^[.-]+/, '');

export const NAMING_FILE = '.program-clerk/project';

// A linked worktree's folder says nothing of its project, so its main checkout stands for it.
const folderOf = (top, until) => {
  if (isDirectory(join(top, '.git'))) return basename(top);
  const common = git(top, ['rev-parse', '--path-format=absolute', '--git-common-dir'], {until});
  return basename(common && basename(common) === '.git' ? dirname(common) : top);
};

// `{identity, from}`. An address holds a slash, and a plain name none.
export const identityOf = (top, until) => {
  const written = readText(join(top, NAMING_FILE)).trim().split(/\r?\n/)[0].trim();
  if (written) return {identity: addressOf(written) || written, from: 'file'};
  const address = addressOf(remoteOf(top, until));
  if (address) return {identity: address, from: 'origin'};
  return {identity: folderOf(top, until), from: 'folder'};
};

import {spawn, execFileSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import {hostname, tmpdir} from 'node:os';
import {basename, delimiter, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {HARNESSES, loadHomes} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {fakeServer} from './fake-server.mjs';

export {DEAD, askedOf, fakeServer, listen, pageOf, waitFor} from './fake-server.mjs';

// What names the tester's settings, their session, or where an agent keeps its files.
const INHERITED =
  /^(PROGRAM_CLERK_|XDG_|DEVIN_)|_(SESSION|CONVERSATION)_ID$|_SUBAGENT_MODEL$|^(CLAUDE_CODE_ENTRYPOINT|CLAUDE_CONFIG_DIR|GROK_HOOK_EVENT|GOOSE_PATH_ROOT|CHISEL_SESSION_DB|OPENCODE_DB)$|^(CODEX|COPILOT|GROK|KIRO)_HOME$/;
const nowhere = join(tmpdir(), 'pc-test-no-home');

/** A home folder that isn't there, for a call that is given an environment of its own. */
export const NO_HOME = {
  HOME: nowhere,
  USERPROFILE: nowhere,
  APPDATA: join(nowhere, 'AppData', 'Roaming')
};

// No test reads the tester's own files or git configuration, or starts their CLI of a forge: the suite's
// process and each one it starts have these. Windows runs no shell script by its name, so its tests give
// a stub.
for (const name of Object.keys(process.env)) if (INHERITED.test(name)) delete process.env[name];
Object.assign(process.env, NO_HOME);
process.env.GIT_CONFIG_GLOBAL = fileURLToPath(new URL('stand-ins/gitconfig', import.meta.url));
if (process.platform !== 'win32')
  process.env.PATH =
    fileURLToPath(new URL('stand-ins/bin', import.meta.url)) + delimiter + process.env.PATH;

// A process loads its own harness's reader alone, and a test asks the adapter of any.
await loadHomes(HARNESSES);

export const HOOKS = new URL('../plugins/program-clerk/scripts/hooks/', import.meta.url);

export const host = hostname().split('.')[0];

// Windows' temporary folder can be an 8.3 short name (RUNNER~1); the native call gives the long one.
export const scratch = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'pc-test-')));

export const removeAll = dir => rmSync(dir, {recursive: true, force: true});

export const slashed = path => path.replace(/\\/g, '/');

export const git = (dir, ...args) =>
  execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid'
    }
  }).trim();

/** A repository at `dir` with one commit and, unless null, an origin of its name; its top as git reports it. */
export const makeRepo = (dir, remote = `git@github.com:example/${basename(dir)}.git`) => {
  git(tmpdir(), 'init', '-q', dir);
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'first');
  if (remote) git(dir, 'remote', 'add', 'origin', remote);
  return slashed(realpathSync(git(dir, 'rev-parse', '--show-toplevel')));
};

/** Environment for a hook: its own home and state folders, the server, and the key; nothing of the tester's. */
export const hookEnv = (home, base, extra = {}) => ({
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, 'AppData', 'Roaming'),
  XDG_CACHE_HOME: join(home, 'cache'),
  XDG_STATE_HOME: join(home, 'state'),
  // A hook writes the rules above the project there, never in the tester's own folder.
  CLAUDE_CONFIG_DIR: join(home, 'claude'),
  PROGRAM_CLERK_RETRY_DELAYS: '20 20',
  // A slow runner's git takes a hook's whole budget; the tests of an end hook's set it back.
  PROGRAM_CLERK_HOOK_BUDGET_MS: '30000',
  PROGRAM_CLERK_END_BUDGET_MS: '10000',
  ...(base === null ? {} : {PROGRAM_CLERK_URL: base, PROGRAM_CLERK_KEY: 'test-key'}),
  ...extra
});

/** Makes `dir` the temp folder, where the plugin makes folders of its own; what it answers undoes that. */
export const tempAt = dir => {
  const name = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
  const own = process.env[name];
  process.env[name] = dir;
  return () => {
    if (own === undefined) delete process.env[name];
    else process.env[name] = own;
  };
};

/**
 * Writes a program for the test to run, by another process: what another test file's thread starts can
 * keep a file that is open in this one, and Linux runs no file that is open for writing.
 */
export const writeProgram = (file, text) => {
  // Windows runs no shell script by its name, and may have no `sh`.
  if (process.platform === 'win32') return writeFileSync(file, text);
  execFileSync('sh', ['-c', 'printf %s "$1" > "$2" && chmod 755 "$2"', 'sh', text, file]);
};

/**
 * A `PATH` whose `ps` says what stands right above the hook: `above` gives its command line, and, in a
 * terminal's foreground unless told otherwise, its state.
 */
export const standInPs = home => {
  const bin = join(home, 'bin');
  mkdirSync(bin, {recursive: true});
  return {
    PATH: bin + delimiter + process.env.PATH,
    above: (args, stat = 'Ssl+') =>
      writeProgram(join(bin, 'ps'), `#!/bin/sh\necho "    1 ${stat} ${args}"\n`)
  };
};

// A closed pipe's write error: EPIPE, or EOF on Windows.
const CLOSED_INPUT = new Set(['EPIPE', 'EOF']);

/**
 * Runs a script file in a `node` of its own: `input` goes to its stdin, and `signal`, a test's, stops it.
 * Returns its exit code and what it printed.
 */
export const runFile = (file, args, {cwd, env, input, signal} = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], {
      cwd,
      env,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    // A kill on abort, not spawn's signal option, so a stopped run adds no failure of its own.
    signal?.addEventListener('abort', () => child.kill(), {once: true});
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));
    child.on('error', reject);
    child.on('close', code => resolve({code, stdout, stderr}));
    if (input === undefined) return;
    // A hook may exit before it reads its payload, as one told a harness no adapter has does.
    child.stdin.on('error', error => CLOSED_INPUT.has(error.code) || reject(error));
    child.stdin.end(input);
  });

/** Starts a hook as Claude Code does, the payload on stdin. */
export const runHook = (name, payload, env, args = []) =>
  runFile(fileURLToPath(new URL(name, HOOKS)), args, {env, input: JSON.stringify(payload)});

export const SCRIPTS = new URL('../plugins/program-clerk/scripts/', import.meta.url);

/** Starts a script as the agent's shell does, in `cwd` with `env`. */
export const runScript = (name, args, options) =>
  runFile(fileURLToPath(new URL(name, SCRIPTS)), args, options);

/** A script's path as a command of an agent's names it. */
export const scriptPath = name => slashed(fileURLToPath(new URL(`${name}.mjs`, SCRIPTS)));

/** For a test of what Windows lacks: `sh` and `ps`, a file's mode, and a script run by its name. */
export const POSIX = {skip: process.platform === 'win32'};

/** For a timing, which is asserted where it was measured. */
export const LINUX = {skip: process.platform !== 'linux'};

/** A scratch folder, a fake server, and the environment that names both; `done` ends the two. */
export const fakeAccount = async (routes, more) => {
  const dir = scratch();
  const server = await fakeServer(routes);
  const done = async () => {
    await server.close();
    removeAll(dir);
  };
  return {dir, server, env: hookEnv(dir, server.base, more), done};
};

/**
 * One checkout and two sessions of a harness, by its own payloads: the first session claims the checkout,
 * the second's edit is refused, and the first's goes through. `port` gives what differs:
 *
 * - `harness`; `hookOf`, a hook's file where a package has its own; `envOf(repo)`, variables of its own.
 * - `sessions`, the two ids, and `holder`, the form of the first in a lease.
 * - `start(repo)`, `edit(session, repo)`, and, where its sessions end, `end(repo)`: their payloads.
 * - `lineOf(answer)`, a start's line; `ttlSeconds`, for a lease that lapses by itself.
 * - `refusalOf(answer)`, its decision and reason, where a refusal is an answer and no exit 2.
 *
 * `whileHeld` checks more before the end.
 */
export const checkTwoSessions = async (t, port, whileHeld = () => {}) => {
  const {harness, hookOf = name => name, sessions, holder, ttlSeconds} = port;
  const {dir: home, server, env: own, done} = await fakeAccount();
  try {
    const repo = makeRepo(join(home, 'repo'));
    const env = {...own, ...port.envOf?.(repo)};
    const run = (name, payload, more) =>
      runHook(hookOf(name), payload, {...env, ...more}, [`--harness=${harness}`]);
    const held = () => server.holderOf(`repo:github.com/example/repo@${host}:${repo}`);

    let r = await run('lease-claim.mjs', port.start(repo));
    t.equal(held(), `${host}/${holder}`, 'the first session claims its checkout');
    const line = port.lineOf(JSON.parse(r.stdout));
    t.matchString(line, /^\[pc\] lease: .*claimed \(cwd\)/, 'and is told so');
    const claim = server.requests.find(({path}) => path === '/leases/claim');
    t.equal(claim.json.ttlSeconds, ttlSeconds, 'a short lease only where no end releases it');
    const agent = new RegExp(`^program-clerk-plugin/\\d+\\.\\d+\\.\\d+ \\(${harness}\\)$`);
    t.matchString(claim.agent, agent, "the package's version, then the harness");

    r = await run('lease-gate.mjs', port.edit(sessions[1], repo));
    let reason = r.stderr;
    if (port.refusalOf) {
      t.deepEqual([r.code, r.stderr], [0, ''], 'refused by its answer, exit 0');
      const [decision, why] = port.refusalOf(JSON.parse(r.stdout));
      t.equal(decision, 'deny');
      reason = why;
    } else t.deepEqual([r.code, r.stdout], [2, ''], 'refused by exit 2');
    t.matchString(reason, new RegExp(`^Edit blocked: .* is held by ${host}/${holder}\\.`));
    r = await run('lease-gate.mjs', port.edit(sessions[0], repo));
    t.deepEqual([r.code, r.stdout, r.stderr], [0, '', ''], "the holder's own edit: no opinion");

    await whileHeld({home, repo, env, run});
    if (!port.end) return;
    await run('lease-release.mjs', port.end(repo));
    t.equal(held(), '', "the session's end releases it");
  } finally {
    await done();
  }
};

const filesIn = dir =>
  readdirSync(dir, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile())
    .map(entry => slashed(relative(dir, join(entry.parentPath, entry.name))));

/** The files that two folders don't both hold with the same bytes. */
export const differing = (one, other) => {
  const [ours, theirs] = [one, other].map(dir => new Set(filesIn(dir)));
  const isSame = name =>
    ours.has(name) &&
    theirs.has(name) &&
    readFileSync(join(one, name)).equals(readFileSync(join(other, name)));
  return [...new Set([...ours, ...theirs])].filter(name => !isSame(name)).sort();
};

export const contextOf = stdout => {
  try {
    return JSON.parse(stdout).hookSpecificOutput.additionalContext;
  } catch {
    return '';
  }
};

/** A start hook's answer in Claude Code: the model's lines, and what the person's screen shows. */
export const startOf = stdout => {
  try {
    const {systemMessage: screen = '', hookSpecificOutput} = JSON.parse(stdout);
    return {context: hookSpecificOutput.additionalContext, screen};
  } catch {
    return {context: stdout, screen: ''};
  }
};

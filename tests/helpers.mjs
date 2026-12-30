import {spawn, execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, realpathSync, writeFileSync} from 'node:fs';
import {hostname, tmpdir} from 'node:os';
import {basename, delimiter, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {HARNESSES, loadHomes} from '../plugins/program-clerk/scripts/lib/harness.mjs';

export {DEAD, fakeServer, listen, waitFor} from './fake-server.mjs';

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

/** Starts a hook as Claude Code does, the payload on stdin. */
export const runHook = (name, payload, env, args = []) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(name, HOOKS)), ...args], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));
    child.on('error', reject);
    child.on('close', code => resolve({code, stdout, stderr}));
    // A hook may exit before it reads its payload, as one told a harness no adapter has does.
    child.stdin.on('error', error => CLOSED_INPUT.has(error.code) || reject(error));
    child.stdin.end(JSON.stringify(payload));
  });

export const SCRIPTS = new URL('../plugins/program-clerk/scripts/', import.meta.url);

/** Starts a script as the agent's shell does, in `cwd` with `env`. */
export const runScript = (name, args, {cwd, env}) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(name, SCRIPTS)), ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));
    child.on('error', reject);
    child.on('close', code => resolve({code, stdout, stderr}));
  });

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

/**
 * Files a run of `/pc reflect` where the agent marks no paste: the list, what the person says that picks
 * nothing, and then their pick. `file` runs the command, and `answer` records their next message. Returns
 * the list.
 */
export const fileAfterAnswer = async (t, {file, answer, sent, lines, pick = 'all'}) => {
  lines.length = 0;
  await file();
  const list = lines.join('\n');
  t.equal(sent.length, 0, 'nothing goes out before the person answers');
  t.matchString(list, /Which do you keep\? Answer all, none, or the numbers, such as 1, 3\.$/);
  lines.length = 0;
  await file();
  t.equal(sent.length, 0, 'nor when the agent asks again with no word of theirs');
  t.matchString(lines.at(-1), /has no message of theirs since the list/);
  answer('wait, what is this?');
  lines.length = 0;
  await file();
  t.equal(sent.length, 0, 'nor on a message that picks nothing');
  t.ok(lines.join('\n').startsWith(list), 'the list shows again');
  t.matchString(lines.at(-1), /"wait, what is this\?", is not all, none, or numbers/);
  answer(pick);
  lines.length = 0;
  await file();
  return list;
};

import {createHash, randomBytes} from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync
} from 'node:fs';
import {homedir, hostname, tmpdir} from 'node:os';
import {dirname, isAbsolute, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {harnessOf} from './harness.mjs';

export const DEFAULT_URL = 'https://api.programclerk.dev';

/** A folder's own files, never one of its pieces: its frontmatter note and a split note's lead. */
export const FRAME_FILES = new Set(['_about.md', '_lead.md']);

/** A page of the account's app, ` (<app><path>)` after its name, or nothing with no app named. */
export const pageAt = (app, path) => (app ? ` (${app}${path})` : '');

// A hook runs under a 5 s timeout; its calls stop by this point, so a slow server never kills one.
export const HOOK_BUDGET_MS = 4500;

// Claude Code cuts a SessionEnd hook at 1.5 s, whatever its timeout; an end hook's calls stop by this
// point, which leaves Node's start and exit inside that bound.
export const SESSION_END_BUDGET_MS = 1000;

/**
 * An end hook's budget: `SESSION_END_BUDGET_MS`, or `PROGRAM_CLERK_END_BUDGET_MS`, which the tests
 * set so a slow runner's git leaves their end lines sent, as `PROGRAM_CLERK_RETRY_DELAYS` shortens
 * their retries.
 */
export const sessionEndBudgetOf = (env = process.env) =>
  Number(env.PROGRAM_CLERK_END_BUDGET_MS) || SESSION_END_BUDGET_MS;

/** A script's arguments: `--name value` options, the `flags` named as booleans, the rest in `_`. */
export const argsOf = (argv, flags = []) => {
  const opts = {_: []};
  for (let i = 0; i < argv.length; ++i) {
    const a = argv[i];
    if (!a.startsWith('--')) opts._.push(a);
    else if (flags.includes(a.slice(2))) opts[a.slice(2)] = true;
    else opts[a.slice(2)] = argv[++i];
  }
  return opts;
};

/** The session a script the agent runs is in, as its harness names it to the agent's shell; '' for none. */
export const sessionOf = (env = process.env) =>
  env.CLAUDE_CODE_SESSION_ID ||
  env.ANTIGRAVITY_CONVERSATION_ID ||
  env.OPENCODE_SESSION_ID ||
  env.KIRO_SESSION_ID ||
  env.COPILOT_AGENT_SESSION_ID ||
  env.CODEX_SESSION_ID ||
  env.AGENT_SESSION_ID ||
  '';

// Where an earlier version kept a session's key, from the key option it retired; pruned by age.
export const sessionKeysDirOf = (env = process.env) => join(stateDir(env), 'keys');

/**
 * The person's own key, kept between sessions by `scripts/key.mjs`: the hooks, the scripts, and
 * Claude Code's MCP tools read it, each at its next call. Outside `keys/`, so no prune removes it.
 */
export const personKeyFileOf = (env = process.env) => join(stateDir(env), 'key');

/** A secret's file: written whole beside it, then moved over it, mode 600 in a folder of 700. */
export const writePrivate = (file, text) => {
  const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  mkdirSync(dirname(file), {recursive: true, mode: 0o700});
  try {
    writeFileSync(temp, text, {mode: 0o600});
    renameSync(temp, file);
  } finally {
    rmSync(temp, {force: true});
  }
};

/** Saves the person's key, by `writePrivate`. */
export const saveKey = (key, env = process.env) => writePrivate(personKeyFileOf(env), `${key}\n`);

/** The script that saves the person's key, as a person types it in a terminal of their own. */
export const KEY_SCRIPT = fileURLToPath(new URL('../key.mjs', import.meta.url));

export const baseOf = (env = process.env) =>
  (env.PROGRAM_CLERK_URL || DEFAULT_URL).replace(/\/+$/, '');

// `source` is where a new key goes. The file comes first, since Claude Code's tools read it alone.
const keyOf = env => {
  const person = readText(personKeyFileOf(env)).trim();
  if (person) return {key: person, source: 'file'};
  return env.PROGRAM_CLERK_KEY ? {key: env.PROGRAM_CLERK_KEY, source: 'variable'} : null;
};

export const connectionOf = (env = process.env) => {
  const found = keyOf(env);
  return found && {base: baseOf(env), ...found};
};

/** How a person pairs this machine with a key, from Claude Code or from a terminal. */
export const PAIR_STEPS = `type \`/pc pair\` in Claude Code, or run \`node "${KEY_SCRIPT}" pair\` in a terminal of your own`;

export const NO_KEY = `no key: pair this machine with a key from the account's Keys page: ${PAIR_STEPS}; or set PROGRAM_CLERK_KEY`;

// `hostname -s`: the house hooks that stay in Bash compare holders by this name.
export const shortHost = () => hostname().split('.')[0];

// Goose's ids are the day and a counter, `20261207_3`: whole, they are short, and their first eight
// characters name only the day.
const GOOSE_ID = /^\d{8}_\d+$/;

// Devin's ids are words joined by dashes, `cliff-unicorn`: two share their first eight characters
// whenever their first words do, so a whole one names its session.
const DEVIN_ID = /^[a-z]+(?:-[a-z]+)+$/;

// A UUID v7, as Codex's ids are, opens with the time in milliseconds: sessions started within about
// a minute share its first eight characters, and its last eight are random.
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * A session's short name in holders and file names: its id's first eight characters, after the
 * `ses_` that opens OpenCode's ids, whose time-ordered heads differ only after it, or the `sess_`
 * that opens Kiro's; a Goose or Devin id whole; and a UUID v7's last eight.
 */
export const sessionTagOf = sessionId => {
  if (GOOSE_ID.test(sessionId) || DEVIN_ID.test(sessionId)) return sessionId;
  if (UUID_V7.test(sessionId)) return sessionId.slice(-8);
  return sessionId.replace(/^sess?_/, '').slice(0, 8);
};

export const holderOf = sessionId => `${shortHost()}/${sessionTagOf(sessionId)}`;

export const projectsDirOf = (env = process.env) =>
  join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');

// Claude Code names a working folder's transcript folder with every other character a dash.
export const transcriptsDirOf = (cwd, env = process.env) =>
  join(projectsDirOf(env), cwd.replace(/[^a-zA-Z0-9]/g, '-'));

export const cacheDir = (env = process.env) =>
  join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'program-clerk');

export const stateDir = (env = process.env) =>
  join(env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'program-clerk');

export const hashOf = text => createHash('sha1').update(text).digest('hex');

export const fileSafe = text => text.replace(/[^A-Za-z0-9._-]/g, '_');

// The account system's key form: a product's prefix, the key's id, then its secret and checksum.
const KEY_FORM = /^([a-z]{3,5}_[1-9A-HJ-NP-Za-km-z]{8})_[1-9A-HJ-NP-Za-km-z]{30}$/;

/** A key's prefix and id, which its renewals keep, or null for a text of another form. */
export const keyIdOf = key => KEY_FORM.exec(key)?.[1] ?? null;

/** A connection's name in file names: one per key at one address, the same across its renewals. */
export const connectionTag = conn =>
  hashOf(`${conn.base}\t${keyIdOf(conn.key) ?? conn.key}`).slice(0, 16);

// How long a session's own files outlive their last change: Claude Code clears its own per-session
// files after about as long, so a session that can still be resumed finds them.
export const SESSION_FILES_KEPT_MS = 30 * 864e5;

/**
 * Removes each entry of `dir` whose name `match` takes, a file or a folder, last changed more than
 * `keepMs` ago.
 */
export const pruneOlder = (dir, keepMs, {now = Date.now(), match = () => true} = {}) => {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names.filter(match)) {
    const path = join(dir, name);
    try {
      if (now - statSync(path).mtimeMs > keepMs) rmSync(path, {recursive: true, force: true});
    } catch {
      // gone already
    }
  }
};

// Every hook reads its payload before it calls out, so a harness no adapter names (the hooks file and
// the plugin disagree) stops the hook here, having done nothing.
export const readPayload = (harness = harnessOf()) => {
  if (harness === null) process.exit(0);
  try {
    const payload = JSON.parse(readFileSync(0, 'utf8'));
    return harness.payload(payload && typeof payload === 'object' ? payload : {});
  } catch {
    return harness.payload({});
  }
};

export const SESSION_ID = /^[A-Za-z0-9_-]+$/;

/** Writes text for the model, and `display` for the person, in the harness's form. */
export const tell = (event, text, display, harness = harnessOf()) => {
  if (harness !== null) process.stdout.write(harness.context(event, text, display));
};

/** Blocks the prompt a prompt hook reads, where the harness can. */
export const blockPrompt = (message, harness = harnessOf()) => {
  if (harness?.blockPrompt) process.stdout.write(harness.blockPrompt(message));
};

/** Refuses the tool call the hook gates, in the harness's form. */
export const refuse = (message, harness = harnessOf()) => {
  if (harness === null) return;
  const {stdout, stderr, exitCode} = harness.deny(message);
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exitCode = exitCode;
};

export const readText = file => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

export const secondsNow = () => Math.floor(Date.now() / 1000);

/**
 * Removes a script's input once it has served, and its folder when nothing else is in it, only
 * under the system's temp folder (`temp`): a file elsewhere may be one the person keeps. Answers
 * whether it removed the file.
 */
export const removeSpent = (file, {temp = tmpdir()} = {}) => {
  if (!file) return false;
  let real;
  let root;
  // The native resolver gives Windows' long names for its short ones (`RUNNER~1`), and `relative`
  // compares Windows paths regardless of case, where a text comparison would not.
  try {
    real = realpathSync.native(file);
    root = realpathSync.native(temp);
  } catch {
    return false;
  }
  const inside = relative(root, real);
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) return false;
  rmSync(real, {force: true});
  const folder = dirname(real);
  if (!relative(root, folder)) return true;
  try {
    rmdirSync(folder);
  } catch {
    // a folder with more in it stays
  }
  return true;
};

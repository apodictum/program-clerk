import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync
} from 'node:fs';
import {createRequire} from 'node:module';
import {hostname, tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {callerOf, harnessOf, sessionVariableOf} from './harness.mjs';
import {homeFolderOf} from './home-folder.mjs';

// Loaded where it is first used: it costs a hook about 5 ms, and a tool call's seldom needs it.
const crypto = () => createRequire(import.meta.url)('node:crypto');

export const DEFAULT_URL = 'https://api.programclerk.dev';

/** A folder's own files, never one of its pieces: its frontmatter note and a split note's lead. */
export const FRAME_FILES = new Set(['_about.md', '_lead.md']);

export const pageAt = (app, path) => (app ? ` (${app}${path})` : '');

// A hook runs under a 5 s timeout; its calls stop by this point, so a slow server never kills one. The
// tests set `PROGRAM_CLERK_HOOK_BUDGET_MS`, so a slow runner's git leaves theirs made.
export const HOOK_BUDGET_MS = Number(process.env.PROGRAM_CLERK_HOOK_BUDGET_MS) || 4500;

// Claude Code cuts a SessionEnd hook at 1.5 s, whatever its timeout; an end hook's calls stop by this
// point, which leaves Node's start and exit inside that bound.
export const SESSION_END_BUDGET_MS = 1000;

// The tests set `PROGRAM_CLERK_END_BUDGET_MS`, so a slow runner's git leaves their end lines sent.
export const sessionEndBudgetOf = (env = process.env) =>
  Number(env.PROGRAM_CLERK_END_BUDGET_MS) || SESSION_END_BUDGET_MS;

// Devin names no session to the agent's shell, only its process's trace, which each session's start
// hook has too. After a `/clear` it gives neither a trace.
const TRACE = /^[0-9a-f]{2}-([0-9a-f]{32})-/;

/** The file that says whose session a Devin process's trace is; null with no trace. */
export const traceFileOf = (env = process.env) => {
  const trace = TRACE.exec(env.DEVIN_TRACEPARENT ?? '')?.[1];
  return trace ? join(cacheDir(env), 'sessions', `${trace}.trace`) : null;
};

const tracedSession = env => {
  const file = traceFileOf(env);
  const session = file === null ? '' : readText(file);
  return SESSION_ID.test(session) ? session : '';
};

/** The session a script the agent runs is in, as its harness names it to the agent's shell; '' for none. */
export const sessionOf = (env = process.env) => {
  const id = env[sessionVariableOf(env)];
  if (id === undefined) return tracedSession(env);
  return callerOf([], env).sessionOfId?.(id, env) ?? id;
};

// Where an earlier version kept a session's key, from the key option it retired; pruned by age.
export const sessionKeysDirOf = (env = process.env) => join(stateDir(env), 'keys');

// Outside `keys/`, so no prune removes it.
export const personKeyFileOf = (env = process.env) => join(stateDir(env), 'key');

/** A secret's file: written whole beside it, then moved over it, mode 600 in a folder of 700. */
export const writePrivate = (file, text) => {
  const temp = `${file}.${process.pid}.${crypto().randomBytes(6).toString('hex')}.tmp`;
  mkdirSync(dirname(file), {recursive: true, mode: 0o700});
  try {
    writeFileSync(temp, text, {mode: 0o600});
    renameSync(temp, file);
  } finally {
    rmSync(temp, {force: true});
  }
};

export const saveKey = (key, env = process.env) => writePrivate(personKeyFileOf(env), `${key}\n`);

export const KEY_SCRIPT = fileURLToPath(new URL('../key.mjs', import.meta.url));

export const baseOf = (env = process.env) =>
  (env.PROGRAM_CLERK_URL || DEFAULT_URL).replace(/\/+$/, '');

/** Whether a text can be a key of any form: one word, which a header takes. */
export const isKeyText = text => /^[A-Za-z0-9_-]+$/.test(text);

/** The key in the person's file: '' with none, and with any other text, which a header's refusal quotes. */
export const savedKeyOf = (env = process.env) => {
  const text = readText(personKeyFileOf(env)).trim();
  return isKeyText(text) ? text : '';
};

// `source` is where a new key goes. The file comes first, since Claude Code's tools read it alone.
const keyOf = env => {
  const person = savedKeyOf(env);
  if (person) return {key: person, source: 'file'};
  return env.PROGRAM_CLERK_KEY ? {key: env.PROGRAM_CLERK_KEY, source: 'variable'} : null;
};

export const connectionOf = (env = process.env) => {
  const found = keyOf(env);
  return found && {base: baseOf(env), ...found};
};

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

// The id's first eight characters, after the `ses_` of OpenCode's, whose time-ordered heads differ
// only after it, or the `sess_` of Kiro's; a Goose or Devin id whole; a UUID v7's last eight.
export const sessionTagOf = sessionId => {
  if (GOOSE_ID.test(sessionId) || DEVIN_ID.test(sessionId)) return sessionId;
  if (UUID_V7.test(sessionId)) return sessionId.slice(-8);
  return sessionId.replace(/^sess?_/, '').slice(0, 8);
};

export const holderOf = sessionId => `${shortHost()}/${sessionTagOf(sessionId)}`;

export const projectsDirOf = (env = process.env) =>
  join(env.CLAUDE_CONFIG_DIR || join(homeFolderOf(env), '.claude'), 'projects');

// Claude Code names a working folder's transcript folder with every other character a dash.
export const transcriptsDirOf = (cwd, env = process.env) =>
  join(projectsDirOf(env), cwd.replace(/[^a-zA-Z0-9]/g, '-'));

export const cacheDir = (env = process.env) =>
  join(env.XDG_CACHE_HOME || join(homeFolderOf(env), '.cache'), 'program-clerk');

export const stateDir = (env = process.env) =>
  join(env.XDG_STATE_HOME || join(homeFolderOf(env), '.local', 'state'), 'program-clerk');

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
    // The native one gives a name in its own case where the file system takes any.
    return realpathSync.native(full);
  } catch {
    return '';
  }
};

/** A write through a link that leads nowhere makes the file it names. */
const madeThrough = link => {
  try {
    return realOf(resolve(realOf(dirname(link)), readlinkSync(link)));
  } catch {
    return '';
  }
};

/** Whether a write to `path` lands in the folder of the person's key and the plugin's own records. */
export const isInStateDir = (path, env = process.env) => {
  const own = realOf(stateDir(env));
  const real = realOf(path) || madeThrough(path);
  return own !== '' && (real === own || real.startsWith(own + sep));
};

/** Where a session's end line waits until the server has it (`end-line.mjs`). */
export const pendingEndDir = (env = process.env) => join(stateDir(env), 'pending-end');

export const hashOf = text => crypto().createHash('sha1').update(text).digest('hex');

export const fileSafe = text => text.replace(/[^A-Za-z0-9._-]/g, '_');

// The account system's key form: a product's prefix, the key's id, then its secret and checksum.
const KEY_TEXT = String.raw`([a-z]{3,5}_[1-9A-HJ-NP-Za-km-z]{8})_[1-9A-HJ-NP-Za-km-z]{30}`;
const KEY_FORM = new RegExp(`^${KEY_TEXT}$`);
const KEY_WITHIN = new RegExp(KEY_TEXT);

/** Whether a text holds a key anywhere, as one typed in quotes or with a word beside it does. */
export const holdsKey = text => KEY_WITHIN.test(text);

/** A key's prefix and id, which its renewals keep, or null for a text of another form. */
export const keyIdOf = key => KEY_FORM.exec(key)?.[1] ?? null;

/** A connection's name in file names: one per key at one address, the same across its renewals. */
export const connectionTag = conn =>
  hashOf(`${conn.base}\t${keyIdOf(conn.key) ?? conn.key}`).slice(0, 16);

// How long a session's own files outlive their last change: Claude Code clears its own per-session
// files after about as long, so a session that can still be resumed finds them.
export const SESSION_FILES_KEPT_MS = 30 * 864e5;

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
export const readPayload = (harness = harnessOf(), text) => {
  if (harness === null) process.exit(0);
  try {
    const raw = JSON.parse(text ?? readFileSync(0, 'utf8'));
    const payload = harness.payload(raw && typeof raw === 'object' ? raw : {});
    const {sessionOfId, agentsUnmarked} = harness;
    if (!sessionOfId || !(payload.agent_id || agentsUnmarked)) return payload;
    const session = sessionOfId(payload.session_id);
    if (session === payload.session_id) return payload;
    return {agent_id: payload.session_id, ...payload, session_id: session};
  } catch {
    return harness.payload({});
  }
};

export const SESSION_ID = /^[A-Za-z0-9_-]+$/;

export const tell = (event, text, display, harness = harnessOf()) => {
  if (harness !== null) process.stdout.write(harness.context(event, text, display));
};

export const blockPrompt = (message, harness = harnessOf()) => {
  if (harness?.blockPrompt) process.stdout.write(harness.blockPrompt(message));
};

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

/** What the name of a folder the plugin makes in the temp folder opens with. */
export const MADE = 'program-clerk-agent-';
// Ours, and the form `mktemp -d` gives a name on Linux, macOS, and BusyBox.
const MADE_FOLDER = new RegExp(`^(?:${MADE}|tmp\\.)[A-Za-z0-9]{6,}$`);

/** Removes the folder made for a file, once it is empty. */
const removeMadeFolder = (folder, temp = tmpdir()) => {
  // any other folder was there before the file, as a session's scratchpad is
  if (!MADE_FOLDER.test(basename(folder))) return;
  try {
    if (realpathSync.native(folder) !== realpathSync.native(temp)) rmdirSync(folder);
  } catch {
    // a folder with more in it stays
  }
};

// Only under the system's temp folder (`temp`): a file elsewhere may be one the person keeps.
// Answers whether it removed the file.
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
  removeMadeFolder(dirname(real), root);
  return true;
};

import {createHash} from 'node:crypto';
import {readFileSync, readdirSync, rmSync, statSync} from 'node:fs';
import {homedir, hostname} from 'node:os';
import {join} from 'node:path';
import {harnessOf} from './harness.mjs';

export const DEFAULT_URL = 'https://api.programclerk.dev';

/** A page of the account's app, ` (<app><path>)` after its name, or nothing with no app named. */
export const pageAt = (app, path) => (app ? ` (${app}${path})` : '');

// A hook runs under a 5 s timeout; its calls stop by this point, so a slow server never kills one.
export const HOOK_BUDGET_MS = 4500;

// Claude Code cuts a SessionEnd hook at 1.5 s, whatever its timeout; an end hook's calls stop by this
// point, which leaves Node's start and exit inside that bound.
export const SESSION_END_BUDGET_MS = 1000;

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
  env.CLAUDE_CODE_SESSION_ID || env.ANTIGRAVITY_CONVERSATION_ID || '';

// The option reaches hooks alone, so the session-start hook keeps its key in a file only the
// person can read, named by the session, which a script the agent runs finds by its session.
export const keyFileOf = (session, env = process.env) => join(stateDir(env), 'keys', session);

const sessionKey = env => {
  const session = sessionOf(env);
  return SESSION_ID.test(session) ? readText(keyFileOf(session, env)).trim() : '';
};

/**
 * The person's own key, kept between sessions by `scripts/key.mjs`, for a harness that gives hooks
 * no option and the agent's shell no session's file. Outside `keys/`, so no sweep removes it.
 */
export const personKeyFileOf = (env = process.env) => join(stateDir(env), 'key');

export const baseOf = (env = process.env) =>
  (env.PROGRAM_CLERK_URL || DEFAULT_URL).replace(/\/+$/, '');

// `source` is where a new key goes: the session's file is the option, kept for the scripts.
const keyOf = env => {
  if (env.CLAUDE_PLUGIN_OPTION_KEY) return {key: env.CLAUDE_PLUGIN_OPTION_KEY, source: 'option'};
  if (env.PROGRAM_CLERK_KEY) return {key: env.PROGRAM_CLERK_KEY, source: 'variable'};
  const session = sessionKey(env);
  if (session) return {key: session, source: 'option'};
  const person = readText(personKeyFileOf(env)).trim();
  return person ? {key: person, source: 'file'} : null;
};

export const connectionOf = (env = process.env) => {
  const found = keyOf(env);
  return found && {base: baseOf(env), ...found};
};

/** The hooks send the option's key and the agent's scripts the variable's: true when they differ. */
export const keysDiffer = (env = process.env) =>
  !!env.CLAUDE_PLUGIN_OPTION_KEY &&
  !!env.PROGRAM_CLERK_KEY &&
  env.CLAUDE_PLUGIN_OPTION_KEY !== env.PROGRAM_CLERK_KEY;

export const NO_KEY =
  "no key: make one on the account's Keys page, then set the plugin's key option with /plugin configure program-clerk@program-clerk and restart Claude Code, set PROGRAM_CLERK_KEY, or save one with scripts/key.mjs set";

// `hostname -s`: the house hooks that stay in Bash compare holders by this name.
export const shortHost = () => hostname().split('.')[0];

export const holderOf = sessionId => `${shortHost()}/${sessionId.slice(0, 8)}`;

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

/** A connection's name in file names: one per key at one address. */
export const connectionTag = conn => hashOf(`${conn.base}\t${conn.key}`).slice(0, 16);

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

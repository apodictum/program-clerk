// Copilot CLI asks the person about each script call, once for its path and once for the command, and
// never offers to remember `node`. It asks about each file an agent writes too. Antigravity's sandbox
// holds each script, and what it remembers is one exact command. Devin asks about each script and each
// file too, what it remembers is any `node` command at all, and it refuses an agent in the background
// with no question. Kiro asks about each script, each file outside the checkout, and each skill it loads.
// The plugin's hook puts one question in their place, and from a Yes on answers for the plugin's own
// scripts, on this machine: in Copilot, Devin, and Kiro for a write in a folder a script made for its
// agents too, and in Kiro for a read of the plugin's own files and pages, and for its skills. Anything
// else is left to the harness: another command, one that does more than run a script, or one that names a
// file the agent would be asked about. The harness's side is its adapter's `consent`.

import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gitFolderOf} from './checkout.mjs';
import {
  SESSION_ID,
  cacheDir,
  isThere,
  readText,
  realOf,
  stateDir,
  writePrivate
} from './common.mjs';
import {runsDir} from './reflect-hold.mjs';
import {isInAgentFolder, isLaunched, scriptOf} from './sandbox.mjs';

// ── the command ─────────────────────────────────────────────────────────

// What Bash takes as it stands: in double quotes nothing it expands, and outside them no character that
// means something to it.
const PART = String.raw`(?:"[^"$\`\\!\r\n]*"|'[^'\r\n]*'|[\w@%+=:,./-])`;
const COMMAND = new RegExp(String.raw`^[ \t]*${PART}+(?:[ \t]+${PART}+)*[ \t]*$`);
const WORD = new RegExp(`${PART}+`, 'g');

/** The words of a command that is one plain call, or null. */
export const wordsOf = command =>
  COMMAND.test(command)
    ? command.match(WORD).map(word => word.replace(/"([^"]*)"|'([^']*)'/g, '$1$2'))
    : null;

const SCRIPTS = fileURLToPath(new URL('../', import.meta.url));

/**
 * Whether `command` only runs one of the launcher's scripts, of this copy of the plugin, in a checkout,
 * and each argument that is a file's path names one in the checkout, the temp folder, or the plugin's
 * cache.
 */
export const isOwnCommand = (command, {cwd, env = process.env, temp = [tmpdir(), '/tmp']}) => {
  const [node, path, ...args] = wordsOf(command) ?? [];
  const top = cwd && gitFolderOf(cwd);
  if (node !== 'node' || !path || !top) return false;
  const name = scriptOf(path);
  const script = realOf(resolve(cwd, path));
  if (!script || script !== realOf(join(SCRIPTS, `${name}.mjs`))) return false;
  if (!isLaunched(name, args, env, cwd)) return false;
  const folders = [top, cacheDir(env), ...temp].map(realOf).filter(Boolean);
  return args
    .map(arg => resolve(cwd, arg.replace(/^--[\w-]+=/, '')))
    .filter(isThere)
    .every(file => {
      const real = realOf(file);
      return folders.some(folder => real === folder || real.startsWith(folder + sep));
    });
};

// ── the answer, kept on the machine, and the question, once a session ────

const answerFile = ({kept}, env) => join(stateDir(env), kept);
const askedFile = (session, env) => join(cacheDir(env), 'sessions', `${session}.asked`);

// A command can name a folder of its own to run in (`folder`): git there runs what that repository's
// configuration names, so it is one of the session's checkout.
export const isOurs = (
  {session_id: session, call_id: call, command, cwd, folder = cwd},
  env = process.env
) =>
  SESSION_ID.test(session) &&
  Boolean(call) &&
  isOwnCommand(command, {cwd: folder, env}) &&
  gitFolderOf(folder) === gitFolderOf(cwd);

const isOwnWrite = ({editTargets}) => editTargets.length > 0 && editTargets.every(isInAgentFolder);

const PLUGIN = fileURLToPath(new URL('../../', import.meta.url));

// How a skill's text names the plugin's folder, in a shell that has no such variable.
const VARIABLE = '${CLAUDE_PLUGIN_ROOT}';
const FOLDER = PLUGIN.replace(/\\/g, '/').replace(/\/$/, '');

/** A call with the plugin's folder in place of the variable, where that makes it one of its own scripts'. */
export const withFolder = (payload, env = process.env) => {
  const command = payload.command?.replaceAll(VARIABLE, () => FOLDER);
  if (command === payload.command) return payload;
  const filled = {...payload, command, tool_input: {...payload.tool_input, command}};
  return isOurs(filled, env) ? filled : payload;
};

// The plugin's own files, and the pages its scripts cut for an agent.
const isOwnRead = ({readTargets = []}, env) => {
  const folders = [PLUGIN, runsDir(env)].map(realOf).filter(Boolean);
  return (
    readTargets.length > 0 &&
    readTargets.every(path => {
      const real = realOf(path);
      return isInAgentFolder(path) || folders.some(folder => real.startsWith(folder + sep));
    })
  );
};

/** Before a call: 'allow', 'ask', or null to leave it to the harness. */
export const decisionOn = (payload, consent, env = process.env) => {
  const isScript = isOurs(payload, env);
  if (!isScript && !isOwnWrite(payload) && !isOwnRead(payload, env) && !payload.own_skill)
    return null;
  // There, the hook's answer would go past a rule that the person made.
  if (consent.yields?.(payload, env)) return null;
  if (readText(answerFile(consent, env))) return 'allow';
  // The question comes with a script alone, which every agent's file follows.
  if (!isScript) return null;
  const asked = askedFile(payload.session_id, env);
  if (readText(asked) || !consent.canAsk(payload, env)) return null;
  writePrivate(asked, payload.call_id);
  return 'ask';
};

/**
 * After a call that ran: one the person was asked about got their Yes. Where the question is a call of its
 * own, the harness's answer to that one says it, and where it is the agent's reply, the person's next
 * prompt (`saidYes`).
 */
export const keepAnswer = (payload, consent, env = process.env) => {
  const isYes = consent.saidYes
    ? consent.saidYes(payload)
    : isOurs(payload, env) && readText(askedFile(payload.session_id, env)) === payload.call_id;
  if (isYes) writePrivate(answerFile(consent, env), `${new Date().toISOString()}\n`);
};

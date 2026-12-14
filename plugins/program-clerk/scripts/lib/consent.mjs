// Copilot CLI asks the person about each script call, once for its path and once for the command, and
// never offers to remember `node`. It asks about each file an agent writes too. Antigravity's sandbox
// holds each script, and what it remembers is one exact command. The plugin's hook puts one question in
// their place, and from a Yes on answers for the plugin's own scripts, and in Copilot for a write in a
// folder a script made for its agents, on this machine. Anything else is left to the harness: another
// command, one that does more than run a script, or one that names a file the agent would be asked
// about. The harness's side is its adapter's `consent`.

import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gitFolderOf} from './checkout.mjs';
import {SESSION_ID, cacheDir, readText, stateDir, writePrivate} from './common.mjs';
import {isInAgentFolder, isLaunched, isThere, realOf, scriptOf} from './sandbox.mjs';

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
  if (!isLaunched(name, args, env)) return false;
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

const isOurs = ({session_id: session, call_id: call, command, cwd}, env) =>
  SESSION_ID.test(session) && Boolean(call) && isOwnCommand(command, {cwd, env});

const isOwnWrite = ({editTargets}) => editTargets.length > 0 && editTargets.every(isInAgentFolder);

/** Before a call: 'allow', 'ask', or null to leave it to the harness. */
export const decisionOn = (payload, consent, env = process.env) => {
  const isWrite = isOwnWrite(payload);
  if (!isWrite && !isOurs(payload, env)) return null;
  if (readText(answerFile(consent, env))) return 'allow';
  // The question comes with a script, which every write follows.
  if (isWrite) return null;
  const asked = askedFile(payload.session_id, env);
  if (readText(asked) || !consent.canAsk(payload.session_id, env, payload.agent_id)) return null;
  writePrivate(asked, payload.call_id);
  return 'ask';
};

/** After a call that ran: one the person was asked about got their Yes. */
export const keepAnswer = (payload, consent, env = process.env) => {
  if (!isOurs(payload, env) || readText(askedFile(payload.session_id, env)) !== payload.call_id)
    return;
  writePrivate(answerFile(consent, env), `${new Date().toISOString()}\n`);
};

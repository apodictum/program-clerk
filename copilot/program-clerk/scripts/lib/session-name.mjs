// After a `/clear`, Devin's shell has nothing to tell its session by. So a command that runs a script of
// the plugin's is given the session's id in a variable, which a shell that is open already can't take.

import {resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {traceFileOf} from './common.mjs';
import {realOf} from './sandbox.mjs';

const SCRIPTS = realOf(fileURLToPath(new URL('../', import.meta.url)));

// A word up to its last `.mjs` that ends a name, or ''. A pattern reads a long word again from each of
// its characters.
const scriptIn = word => {
  for (let at = word.lastIndexOf('.mjs'); at > 0; at = word.lastIndexOf('.mjs', at - 1))
    if (!/[\w.-]/.test(word.charAt(at + 4))) return word.slice(0, at + 4);
  return '';
};

/** The words of a command that can name a script. */
export const scriptsIn = command =>
  command
    .split(/[\s"';|&()=]+/)
    .map(scriptIn)
    .filter(Boolean);

const runsOurs = ({command}, cwd) =>
  scriptsIn(command).some(path => realOf(resolve(cwd, path)).startsWith(SCRIPTS + sep));

/** What the hook's answer adds to a call before it runs, or null. */
export const sessionGiven = ({hook_event_name, tool_name, tool_input, session_id, cwd}) =>
  hook_event_name === 'PreToolUse' &&
  tool_name === 'exec' &&
  traceFileOf() === null &&
  !tool_input.shell_id &&
  runsOurs(tool_input, cwd)
    ? {env: {...tool_input.env, DEVIN_SESSION_ID: session_id}}
    : null;

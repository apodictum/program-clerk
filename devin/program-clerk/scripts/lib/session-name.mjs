// After a `/clear`, Devin's shell has nothing to tell its session by. So a command that runs a script of
// the plugin's is given the session's id in a variable, which a shell that is open already can't take.

import {resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {traceFileOf} from './common.mjs';
import {realOf} from './sandbox.mjs';

const SCRIPTS = realOf(fileURLToPath(new URL('../', import.meta.url)));

const runsOurs = ({command}, cwd) =>
  (command.match(/[^\s"';|&()=]+\.mjs(?![\w.-])/g) ?? []).some(path =>
    realOf(resolve(cwd, path)).startsWith(SCRIPTS + sep)
  );

/** What the hook's answer adds to a call before it runs, or null. */
export const sessionGiven = ({hook_event_name, tool_name, tool_input, session_id, cwd}) =>
  hook_event_name === 'PreToolUse' &&
  tool_name === 'exec' &&
  traceFileOf() === null &&
  !tool_input.shell_id &&
  runsOurs(tool_input, cwd)
    ? {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          updatedInput: {env: {...tool_input.env, DEVIN_SESSION_ID: session_id}}
        }
      }
    : null;

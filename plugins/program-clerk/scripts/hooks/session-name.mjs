// After a `/clear`, Devin's shell has nothing to tell its session by. So a command that runs a script of
// the plugin's is given the session's id in a variable, which a shell that is open already can't take.

import {resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readPayload, traceFileOf} from '../lib/common.mjs';
import {realOf} from '../lib/sandbox.mjs';

const SCRIPTS = realOf(fileURLToPath(new URL('../', import.meta.url)));

try {
  const {session_id, cwd, tool_input: {command, shell_id, env} = {}} = readPayload();
  const runsOurs = () =>
    (command.match(/[^\s"';|&()=]+\.mjs(?![\w.-])/g) ?? []).some(path =>
      realOf(resolve(cwd, path)).startsWith(SCRIPTS + sep)
    );
  if (traceFileOf() === null && !shell_id && runsOurs())
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          updatedInput: {env: {...env, DEVIN_SESSION_ID: session_id}}
        }
      })
    );
} catch {
  // the script then runs as a person's at a terminal
}

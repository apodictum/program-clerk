// What `/pc reflect`'s readers find is the person's own words, and where they have the session's tools, one
// of the account's would put them before the team. So the gate refuses those that write, in the whole
// session, from a run's start until `file` first has the readers' findings: while the run's folder stands
// with no list in it.

import {existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {cacheDir, readText} from './common.mjs';
import {jsonOf} from './http.mjs';
import {READ_TOOLS} from './skill-tools.mjs';

export const RUNS_KEPT_MS = 864e5;
export const RUN = 'run.json';
export const HELD = 'held.json';

export const runsDir = env => join(cacheDir(env), 'reflect');

const SCRIPT = fileURLToPath(new URL('../reflect.mjs', import.meta.url));

/** The folders of a session's runs whose findings no `file` has had yet. */
export const openRunsOf = (session, env = process.env, now = Date.now()) => {
  const dir = runsDir(env);
  if (!session || !existsSync(dir)) return [];
  return readdirSync(dir)
    .map(name => join(dir, name))
    .filter(folder => {
      const run = jsonOf(readText(join(folder, RUN)));
      return (
        run?.session === session &&
        now - Date.parse(run.started) < RUNS_KEPT_MS &&
        !existsSync(join(folder, HELD))
      );
    });
};

/** The refusal of a call of the account's tool `account_tool`, or null to let it through. */
export const heldMessage = ({account_tool: tool, session_id: session}) => {
  if (!tool || READ_TOOLS.includes(tool)) return null;
  const [folder] = openRunsOf(session);
  if (folder === undefined) return null;
  return `[pc] ${tool} did not run. A /pc reflect is open in this session: its agents hold the person's own words, and the person's team reads what the account's tools write.

An agent of that run writes its findings with its own file tool, in the \`found\` folder its prompt names, and nothing else.

The session itself goes on with the run. Once each agent returned:

  node "${SCRIPT}" file "${folder}"

When the person gives the run up, this ends it with nothing filed, and the account's tools write again:

  node "${SCRIPT}" drop "${folder}"
`;
};

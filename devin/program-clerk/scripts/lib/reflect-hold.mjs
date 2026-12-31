// What `/pc reflect`'s readers find is the person's own words, and `/pc rules`' reader has the rules that
// are the person's alone. A reader with the session's tools or a shell could put them before the team: by
// one of the account's tools, or by a script of the plugin's. So both refuse to write, in the whole session,
// from a run's start until the command first has every reader's findings, which its `run.json` says.

import {existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {cacheDir, readText, sessionOf} from './common.mjs';
import {callerOf} from './harness.mjs';
import {READ_TOOLS} from './skill-tools.mjs';

export const RUNS_KEPT_MS = 864e5;
export const RUN = 'run.json';

export const runsDir = env => join(cacheDir(env), 'reflect');

const HOLDS = {reflect: "the person's own words", rules: "the rules that are the person's alone"};

/** The part of `/pc` a run is of. */
export const kindOf = run => run.kind ?? 'reflect';

/** The run in a folder, null for a folder of anything else. */
export const runIn = folder => {
  try {
    return JSON.parse(readText(join(folder, RUN)));
  } catch {
    return null;
  }
};

/** The folders of a session's runs whose findings no `file` has had yet. */
export const openRunsOf = (session, env = process.env, now = Date.now()) => {
  const dir = runsDir(env);
  if (!session || !existsSync(dir)) return [];
  return readdirSync(dir)
    .map(name => join(dir, name))
    .filter(folder => {
      const run = runIn(folder);
      return run?.session === session && !run.found && now - Date.parse(run.started) < RUNS_KEPT_MS;
    });
};

// It names no command: a refused agent runs the one that ends the run, and writes again.
const refusalOf = (
  what,
  kind
) => `[pc] ${what} A /pc ${kind} is open in this session: its agents hold ${HOLDS[kind]}, and the person's team reads what is written to the account. Try nothing in its place.

An agent of that run writes its findings with its own file tool, in the file its prompt names, and nothing else.

The session itself goes on with the run, as the pc skill says under /pc ${kind}. Only the person gives a run up.
`;

/** The refusal of a call of the account's tool `account_tool`, or null to let it through. */
export const heldMessage = ({account_tool: tool, session_id: session}) => {
  if (!tool || READ_TOOLS.includes(tool)) return null;
  const [open] = openRunsOf(session);
  return open ? refusalOf(`${tool} did not run.`, kindOf(runIn(open))) : null;
};

// The scripts' POSTs that only read, one with a query only as it stands here: without it, it writes.
const READ_ROUTES = new Set([
  '/maintenance/expire-logs?dryRun=1',
  '/maintenance/gc-tags?dryRun=1',
  '/notes/query',
  '/resolve',
  '/search/simple',
  '/system/resume-project',
  '/tags/nearest'
]);

const isRead = path => READ_ROUTES.has(path) || READ_ROUTES.has(path.split('?')[0]);

/** Throws how to go on when a script is to write to the account while its session's run is open. */
export const stopInReflect = (path, env = process.env) => {
  if (!callerOf([], env).readersHaveShell || isRead(path)) return;
  const [open] = openRunsOf(sessionOf(env), env);
  if (open) throw new Error(refusalOf('This command wrote nothing.', kindOf(runIn(open))));
};

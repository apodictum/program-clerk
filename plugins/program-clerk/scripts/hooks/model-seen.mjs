// SessionStart, in the background: records the session's model as its project's, and files a review
// of the project's rules when the model is newer than every version of its family the project ran.
// Only a harness whose start names the model records one. Fails open, silent.

import {existsSync} from 'node:fs';
import {HOOK_BUDGET_MS, SESSION_ID, connectionOf, readPayload} from '../lib/common.mjs';
import {call} from '../lib/http.mjs';
import {identityOf, topOf} from '../lib/checkout.mjs';
import {findProject, recordProject} from '../lib/project.mjs';
import {recordModel} from '../lib/models.mjs';

const deadline = Date.now() + HOOK_BUDGET_MS;

const main = async () => {
  const payload = readPayload();
  if (payload.agent_id || typeof payload.model !== 'string') return;
  const sessionId = payload.session_id;
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return;
  const conn = connectionOf();
  if (!conn) return;
  const {cwd} = payload;
  if (!cwd || !existsSync(cwd)) return;
  const top = topOf(cwd, deadline);
  if (!top) return;
  const ask = (path, opts) => call(conn, path, {...opts, deadline});
  const found = await findProject(conn, identityOf(top, deadline), ask);
  const project = found && (await recordProject(conn, found, ask));
  if (project) await recordModel(ask, project.name, payload.model);
};

await main().catch(() => {});

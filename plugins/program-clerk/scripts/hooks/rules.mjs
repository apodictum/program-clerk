// SessionStart: the project's feedback rules, each a heading and its first paragraph, so every
// session starts with them. A hook of its own: Claude Code caps each hook's output at 10,000
// characters, and the server fits the rules under that.

import {HOOK_BUDGET_MS, connectionOf, readPayload} from '../lib/common.mjs';
import {call, jsonOf} from '../lib/http.mjs';
import {identityOf, topOf} from '../lib/checkout.mjs';
import {tellStart} from '../lib/lease.mjs';
import {findProject, keptProject, loadFor} from '../lib/project.mjs';

const deadline = Date.now() + HOOK_BUDGET_MS;

const main = async () => {
  const conn = connectionOf();
  if (!conn) return;
  const payload = readPayload();
  const top = topOf(payload.cwd, deadline);
  if (!top) return;
  const who = identityOf(top, deadline);
  const {loaded: answer} = await loadFor(
    keptProject(conn, who),
    findProject(conn, who, (path, opts) => call(conn, path, {...opts, deadline})),
    name => (name ? call(conn, `/projects/${name}/rules`, {deadline}) : null)
  );
  const text = answer?.status === 200 ? jsonOf(answer.text)?.text : undefined;
  if (typeof text === 'string' && text)
    tellStart(payload.session_id, text.endsWith('\n') ? text : text + '\n');
};

await main().catch(() => {});

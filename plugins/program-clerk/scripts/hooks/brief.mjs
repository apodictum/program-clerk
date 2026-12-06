// SessionStart: a few lines on the account and the project, and the service's notices. Fails open:
// an unreachable server or an answer it cannot read prints nothing. A missing key, a refused one, and
// a suspended account each print one line, the failures a session must hear of, since every hook
// goes quiet with them.

import {HOOK_BUDGET_MS, SESSION_ID, baseOf, connectionOf, readPayload} from '../lib/common.mjs';
import {harnessOf} from '../lib/harness.mjs';
import {appOf, call, jsonOf, suspendedLine} from '../lib/http.mjs';
import {identityOf, topOf} from '../lib/checkout.mjs';
import {
  TRAILER,
  baselinesOf,
  briefLines,
  githubLine,
  needsQueue,
  noKeyLine,
  refusedKeyLine,
  withQueue
} from '../lib/brief.mjs';
import {tellStart} from '../lib/lease.mjs';
import {newNotices} from '../lib/notices.mjs';
import {findProject, keepPerson, keptProject, loadFor} from '../lib/project.mjs';
import {renewsUntilOf, saidLine} from '../lib/renew.mjs';
import {storedRecord} from '../lib/stored-names.mjs';

const deadline = Date.now() + HOOK_BUDGET_MS;

const main = async () => {
  const payload = readPayload();
  const conn = connectionOf();
  if (!conn) {
    const harness = harnessOf();
    const app = await appOf({base: baseOf(), key: ''}, {deadline});
    tellStart(payload.session_id, `${noKeyLine(app, harness.toolsReadKeyFile)}\n`);
    return;
  }
  let who = null;
  try {
    const top = topOf(payload.cwd, deadline);
    who = top ? identityOf(top, deadline) : null;
  } catch {
    // git did not answer: the account's lines without the project's
  }
  const sessionId =
    typeof payload.session_id === 'string' && SESSION_ID.test(payload.session_id)
      ? payload.session_id
      : '';

  // The first semantic search would otherwise wait for the model to load.
  const warm = call(conn, '/maintenance/warm-embedder', {method: 'POST', deadline, timeout: 1000});
  const notices =
    sessionId && !payload.agent_id
      ? newNotices(conn, sessionId, {atStart: true, deadline}).catch(() => '')
      : Promise.resolve('');
  // Its links name the app the server names; it takes no key, so it answers a refused one too.
  const app = appOf(conn, {deadline});
  const {project, loaded} = await loadFor(
    who && keptProject(conn, who),
    who
      ? findProject(conn, who, (path, opts) => call(conn, path, {...opts, deadline}))
      : Promise.resolve(null),
    async name => {
      const [answer, github] = await Promise.all([
        call(conn, `/system/resume-brief${name ? `?project=${encodeURIComponent(name)}` : ''}`, {
          deadline
        }),
        name
          ? Promise.all(
              baselinesOf(who).map(kind =>
                call(conn, `/data/projects/${name}/data/${kind}.json`, {deadline})
              )
            ).then(answers => answers.find(a => a?.status === 200) ?? null)
          : null
      ]);
      return {answer, github};
    }
  );
  const {answer, github} = loaded;
  const lines = [];
  // A refused key and a suspension each stop every call, so their line stands alone.
  const stop =
    answer?.status === 401 ? refusedKeyLine(await app, conn.source) : suspendedLine(answer);
  if (stop !== null) {
    lines.push(stop);
  } else if (answer?.status === 200) {
    let brief = jsonOf(answer.text);
    if (brief && typeof brief === 'object') {
      keepPerson(conn, brief.person);
      if (needsQueue(brief)) {
        const items = await call(conn, '/notes/query', {
          method: 'POST',
          read: true,
          body: {folder: `projects/${brief.project.name}/queue`, sort: 'sequence_key', limit: 500},
          deadline
        });
        if (items?.status === 200) brief = withQueue(brief, jsonOf(items.text)?.items);
      }
      lines.push(
        ...briefLines(brief, {
          app: await app,
          source: conn.source,
          tools: harnessOf()?.toolsReadKeyFile === true,
          project,
          renewsUntil: conn.source === 'file' ? renewsUntilOf(conn.key) : null
        })
      );
      try {
        const line = github?.status === 200 ? githubLine(storedRecord(jsonOf(github.text))) : null;
        if (line) lines.push(line);
      } catch {
        // a baseline this reader cannot read costs its own line, never the brief
      }
    }
  }
  // A refused renewal says why at the next start, since the renewal runs in the background.
  const refused = saidLine();
  if (refused) lines.push(refused);
  const said = await notices;
  if (said) lines.push(said);
  await warm;
  if (!lines.length) return;
  // A title can quote a stranger, and hook output reads as the user's words.
  if (stop === null) lines.push(TRAILER);
  tellStart(payload.session_id, lines.join('\n') + '\n');
};

await main().catch(() => {});

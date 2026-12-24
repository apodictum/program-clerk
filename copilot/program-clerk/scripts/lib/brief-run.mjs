// Fails open: an unreachable server or an unreadable answer prints nothing. A missing or refused key
// and a suspended account print a line, since every hook goes quiet with them.

import {HOOK_BUDGET_MS, SESSION_ID, baseOf, connectionOf, readPayload} from './common.mjs';
import {harnessOf} from './harness.mjs';
import {appOf, call, jsonOf, suspendedLine, suspensionOf} from './http.mjs';
import {identityOf, topOf} from './checkout.mjs';
import {
  TRAILER,
  baselinesOf,
  briefLines,
  githubLine,
  needsQueue,
  noKeyLine,
  refusedKeyLine,
  withQueue
} from './brief.mjs';
import {tellStart} from './lease.mjs';
import {oldNodeLine} from './needs.mjs';
import {newNotices} from './notices.mjs';
import {ON_SCREEN} from './on-screen.mjs';
import {findProject, keepPerson, keptProject, loadFor} from './project.mjs';
import {itemsFrom, withOpenBlockers} from './queue.mjs';
import {renewsUntilOf, saidLine} from './renew.mjs';
import {storedRecord} from './stored-names.mjs';

const ACTIVE_SHOWN = 100;
const BLOCKED_READ = 100;

// The server counts, so a queue of any size costs a start four small reads, and one more where an item
// names a blocker; null when one failed.
const queueCounts = async (conn, project, deadline) => {
  const folder = `projects/${project}/queue`;
  const ask = async (match, limit) => {
    const body = {folder, match, sort: 'sequence_key', limit};
    const answer = await call(conn, '/notes/query', {method: 'POST', read: true, body, deadline});
    return answer?.status === 200 ? jsonOf(answer.text) : null;
  };
  const answers = await Promise.all([
    ask({section: 'active'}, ACTIVE_SHOWN),
    ask({section: 'inbox'}, 1),
    ask({section: 'backlog'}, 1),
    // A list holds the empty list, so this takes each item that names what it waits on.
    ask({section: 'backlog', blocked_by: []}, BLOCKED_READ)
  ]);
  if (answers.some(answer => !Number.isInteger(answer?.total))) return null;
  const [active, inbox, backlog, blocked] = answers;
  const read = (path, options) => call(conn, path, {...options, read: true, deadline});
  const held = await withOpenBlockers(read, itemsFrom(blocked.items)).catch(() => null);
  if (held === null) return null;
  return {
    active: active.items,
    inbox: inbox.total,
    backlog: backlog.total,
    blocked: blocked.total - held.filter(item => item.blocked_by.length === 0).length
  };
};

const tellBrief = async () => {
  const deadline = Date.now() + HOOK_BUDGET_MS;
  const old = oldNodeLine();
  const onScreen = [old && ON_SCREEN.oldNode];
  const payload = readPayload();
  // Antigravity and Goose start an agent's session too, whose task says what it needs.
  if (payload.agent_id) return;
  const conn = connectionOf();
  if (!conn) {
    const app = await appOf({base: baseOf(), key: ''}, {deadline});
    const lines = [old, noKeyLine(app, harnessOf())].filter(Boolean);
    tellStart(payload.session_id, lines.join('\n') + '\n', [
      ...onScreen,
      ON_SCREEN.noKey(harnessOf())
    ]);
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

  const notices = sessionId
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
    onScreen.push(answer.status === 401 ? ON_SCREEN.refusedKey : suspensionOf(answer));
  } else if (answer?.status === 200) {
    let brief = jsonOf(answer.text);
    if (brief && typeof brief === 'object') {
      keepPerson(conn, brief.person);
      if (needsQueue(brief)) {
        brief = withQueue(brief, await queueCounts(conn, brief.project.name, deadline));
      }
      lines.push(
        ...briefLines(brief, {
          app: await app,
          source: conn.source,
          harness: harnessOf(),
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
  // A title can quote a stranger, and hook output reads as the user's words.
  if (lines.length && stop === null) lines.push(TRAILER);
  if (old) lines.unshift(old);
  if (!lines.length) return;
  tellStart(payload.session_id, lines.join('\n') + '\n', onScreen);
};

export const run = () => tellBrief().catch(() => {});

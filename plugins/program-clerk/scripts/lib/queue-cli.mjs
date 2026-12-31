import {readFileSync} from 'node:fs';
import {userInfo} from 'node:os';
import {asksHelp, commandOf} from './args.mjs';
import {SESSION_ID, holderOf, removeSpent, secondsNow, sessionOf, shortHost} from './common.mjs';
import {topOf} from './checkout.mjs';
import {jsonOf, keyedConnection, request, strictly} from './http.mjs';
import {
  claimBody,
  dropToken,
  forgetLease,
  itemResource,
  keepItemTaken,
  saveStamp,
  saveToken,
  tokenBody,
  tokenOf
} from './lease.mjs';
import {namedProject, projectAt} from './project.mjs';
import {
  archiveItem,
  blockerOf,
  fileItem,
  findItem,
  listAll,
  listItems,
  moveItem,
  queueOf,
  trackerLine
} from './queue.mjs';

const numberOf = (value, name) => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new TypeError(`--${name} takes a whole number, got: ${value}`);
  return n;
};

// Who takes an item: the agent's session, whose hooks renew it, or a person at a terminal.
const takerOf = env => {
  const session = sessionOf(env);
  if (session && SESSION_ID.test(session)) return {session, holder: holderOf(session)};
  return {session: '', holder: `${shortHost()}/${userInfo().username}`};
};

const takeItem = async (api, project, ref, env) => {
  const {path, title} = await findItem(api, project, ref);
  const resource = itemResource(project, path);
  const {session, holder} = takerOf(env);
  const answer = await api('/leases/claim', {
    method: 'POST',
    body: claimBody(resource, holder, tokenOf(holder, resource, env))
  });
  const body = jsonOf(answer?.text ?? '') ?? {};
  if (answer?.status === 409) {
    const other = body.details?.current?.holder || 'another holder';
    throw new Error(
      `${title} is taken by ${other}: pick another item, or wait until it is released`
    );
  }
  if (answer?.status !== 200 || typeof body.claimToken !== 'string') {
    throw new Error(`could not take ${path}: HTTP ${answer?.status ?? 'no answer'}`);
  }
  saveToken(holder, resource, body.claimToken, env);
  saveStamp(holder, resource, secondsNow(), env);
  if (session) keepItemTaken(session, resource, true, env);
  // A list shows titles alone, and the work starts from the text.
  const note = await api(`/notes/${path}`);
  return {path, resource, holder, text: note?.status === 200 ? note.text : null};
};

// The release's status: a lease gone (404) is let go too.
const letGo = async (api, resource, env) => {
  const {session, holder} = takerOf(env);
  const answer = await api('/leases/release', {
    method: 'POST',
    body: tokenBody(resource, holder, tokenOf(holder, resource, env))
  });
  if (answer?.status === 200 || answer?.status === 404) {
    forgetLease(holder, resource, env);
    dropToken(holder, resource, env);
    if (session) keepItemTaken(session, resource, false, env);
  }
  return answer?.status;
};

// Who holds each of the project's items now, by its lease's name.
const takenIn = async (api, project) => {
  const read = strictly(api, 'Who holds the items');
  const {text} = await read(`/leases?prefix=${encodeURIComponent(`item:${project}/`)}`);
  const leases = jsonOf(text)?.items;
  return new Map((Array.isArray(leases) ? leases : []).map(l => [l.resource, l.holder]));
};

// The project a command runs in, when it files into another one; null with none on record.
const filerOf = async (conn, top, project, ask, env) => {
  const own = top ? await projectAt(conn, top, ask, env).catch(() => null) : null;
  return own?.known && own.name !== project ? own.name : null;
};

const fromOf = ({filed_from: from}) => (from ? `\tfrom ${from}` : '');

export const USAGE = `usage:
  queue.mjs list <project> [--section NAME]
  queue.mjs all [--section NAME] [--priority N] [--limit N]
  queue.mjs file <project> --title TITLE [--section NAME] [--priority N] [--source TICKET] [--blocked-by ITEM] [--new] (--body TEXT | --body-file FILE)
  queue.mjs move <project> <title or file name> [--section NAME] [--priority N] [--blocked-by ITEM]
  queue.mjs archive <project> <title or file name> --reason REASON [--trail TEXT]
  queue.mjs take | release <project> <title or file name>
  queue.mjs trackers <project>
each prints JSON with --json`;

const ITEM = {words: 2, text: 1, flags: ['json']};
const COMMANDS = {
  list: {words: 1, values: ['section'], flags: ['json']},
  all: {values: ['section', 'priority', 'limit'], flags: ['json']},
  file: {
    words: 1,
    values: ['title', 'section', 'priority', 'source', 'blocked-by', 'body', 'body-file'],
    flags: ['new', 'json']
  },
  move: {...ITEM, values: ['section', 'priority', 'blocked-by']},
  archive: {...ITEM, values: ['reason', 'trail']},
  take: ITEM,
  release: ITEM,
  trackers: {words: 1, flags: ['json']}
};

export const run = async (
  argv,
  {env = process.env, cwd = process.cwd(), out = line => console.log(line)} = {}
) => {
  if (asksHelp(argv)) return out(USAGE);
  const {command, opts} = commandOf(argv, COMMANDS, USAGE);
  const [name, ref] = opts._;
  if (!name && command !== 'all') throw new TypeError(USAGE);
  if (!ref && COMMANDS[command].text)
    throw new TypeError(`name the item, by its title or its file's name\n${USAGE}`);
  const conn = keyedConnection(env);
  const api = (path, o = {}) => request(conn, path, {...o, env});
  const priority = numberOf(opts.priority, 'priority');
  const show = value => out(JSON.stringify(value, null, 2));
  const files = command === 'file';
  const top = topOf(cwd);
  const project =
    name &&
    (await namedProject(conn, name, {
      top,
      ask: api,
      writes: files,
      fresh: files && opts.new === true,
      env
    }));
  // Found before anything is written, so a blocker that no open item answers to stops the command.
  const namedBlocker = async () => opts.blockedBy && blockerOf(api, project, opts.blockedBy);
  switch (command) {
    case 'all': {
      const items = await listAll(api, {
        section: opts.section,
        priority,
        limit: numberOf(opts.limit, 'limit')
      });
      if (opts.json) return show(items);
      for (const i of items) {
        out(`${i.project}\t${i.section ?? '(no section)'}\t${i.priority}\t${i.title}${fromOf(i)}`);
      }
      return out(`${items.length} items`);
    }
    case 'list': {
      // One call at a time, so a suspended account's first answer stops the rest.
      const listed = await listItems(api, project, {section: opts.section});
      const taken = await takenIn(api, project);
      const items = listed.map(i => {
        const holder = taken.get(itemResource(project, i.path));
        return holder ? {...i, takenBy: holder} : i;
      });
      if (opts.json) return show(items);
      for (const i of items) {
        const by = i.takenBy ? `\ttaken by ${i.takenBy}` : '';
        const waits = i.blocked_by.length ? `\tblocked by ${i.blocked_by.join(', ')}` : '';
        out(`${i.section ?? '(no section)'}\t${i.priority}\t${i.title}${fromOf(i)}${waits}${by}`);
      }
      return out(`${items.length} items`);
    }
    case 'file': {
      const blocker = await namedBlocker();
      const filed = await fileItem(api, project, {
        title: opts.title,
        section: opts.section,
        priority,
        source: opts.source,
        blockedBy: blocker && [blocker],
        filedFrom: await filerOf(conn, top, project, api, env),
        body: opts.bodyFile ? readFileSync(opts.bodyFile, 'utf8') : opts.body
      });
      // The body's file has served once the item is written, so the agent removes nothing.
      removeSpent(opts.bodyFile);
      return show(filed);
    }
    case 'move':
      return show(
        await moveItem(api, project, ref, {
          section: opts.section,
          priority,
          blocker: await namedBlocker()
        })
      );
    case 'archive': {
      const {path} = await findItem(api, project, ref);
      const archived = await archiveItem(api, project, ref, {
        reason: opts.reason,
        trail: opts.trail
      });
      // The item is done, so the lease this session took on it goes too.
      const resource = itemResource(project, path);
      if (tokenOf(takerOf(env).holder, resource, env)) await letGo(api, resource, env);
      return show(archived);
    }
    case 'take':
      return show(await takeItem(api, project, ref, env));
    case 'release': {
      const {path, title} = await findItem(api, project, ref);
      const resource = itemResource(project, path);
      const status = await letGo(api, resource, env);
      if (status === 409) {
        throw new Error(
          `${title} is not this session's to release: its holder releases it, or it lapses unrenewed`
        );
      }
      return show({path, resource, released: status === 200});
    }
    case 'trackers': {
      const {trackers} = await queueOf(api, project);
      if (opts.json) return show(trackers);
      out(trackerLine(trackers));
      for (const problem of trackers.problems) out(`problem: ${problem}`);
    }
  }
  return undefined;
};

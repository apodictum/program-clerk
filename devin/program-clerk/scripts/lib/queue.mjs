// One note an item, at projects/<p>/queue/<slug>.md. The server stores and queries the notes; what
// the fields mean is here.

import {createHash} from 'node:crypto';
import {FRAME_FILES} from './common.mjs';
import {jsonOf} from './call.mjs';
import {pool} from './pool.mjs';

export const SECTIONS = ['inbox', 'active', 'backlog', 'watching'];
export const CLOSE_REASONS = ['shipped', 'rejected', 'parked', 'deferred'];
// A source names a ticket a brief checks, and filing replaces the open item that holds it.
export const SOURCE_RE =
  /^(?:(?:github|forgejo|gitea) [\w.-]+\/[\w.-]+#[1-9]\d*|github [\w.-]+\/[\w.-]+ (?:discussion#[1-9]\d*|GHSA-[a-zA-Z0-9]{4}-[a-zA-Z0-9]{4}-[a-zA-Z0-9]{4})|gitlab [\w.-]+(?:\/[\w.-]+)+[#!][1-9]\d*|(?:linear|jira) [A-Z][A-Z0-9]{1,9}-[1-9]\d*)$/;
export const SOURCE_HELP =
  "a source names a ticket: 'github owner/repo#15', 'github owner/repo discussion#15', 'github owner/repo GHSA-xxxx-xxxx-xxxx', 'gitlab group/repo#15', 'gitlab group/repo!15' for a merge request, 'forgejo owner/repo#15', 'gitea owner/repo#15', 'linear ENG-123', or 'jira VS-7'; where an item came from goes in its body";
const PAGE = 500;
const SLUG_MAX = 80;

/** An answer's JSON; a missing answer or an error status throws, naming `what`, with the `status` and `code`. */
export const expectJson = (answer, what) => {
  if (answer === null) throw new Error(`${what}: no answer`);
  if (answer.status >= 400)
    throw Object.assign(new Error(`${what}: ${answer.status} ${answer.text.slice(0, 300)}`), {
      status: answer.status,
      code: jsonOf(answer.text)?.code
    });
  return answer.text ? JSON.parse(answer.text) : {};
};

// ASCII, as the server names a section's piece; a title with no ASCII letter or digit is named by
// its hash.
export const slugOf = title => {
  const slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!slug) return `item-${createHash('sha1').update(title).digest('hex').slice(0, 8)}`;
  if (slug.length <= SLUG_MAX) return slug;
  const cut = slug.slice(0, SLUG_MAX);
  const dash = cut.lastIndexOf('-');
  return dash > 0 ? cut.slice(0, dash) : cut;
};

export const uniqueName = (slug, taken) => {
  let name = `${slug}.md`;
  for (let n = 2; taken.has(name); ++n) name = `${slug}-${n}.md`;
  taken.add(name);
  return name;
};

/** An open item's frontmatter: the fields a reader wants, the optional ones only when set. */
export const openFields = ({
  title,
  section,
  sequence,
  filed = null,
  filedFrom = null,
  priority = 0,
  source = null,
  blockedBy = []
}) => ({
  title,
  type: 'queue-item',
  status: 'active',
  section,
  sequence_key: sequence,
  ...(filed ? {filed} : {}),
  ...(filedFrom ? {filed_from: filedFrom} : {}),
  ...(priority ? {priority} : {}),
  ...(source ? {source} : {}),
  ...(blockedBy.length > 0 ? {blocked_by: blockedBy} : {})
});

const folderOf = project => `projects/${project}/queue`;
const closedFolderOf = project => `projects/${project}/queue-archive`;

const queryAll = async (api, folder, match) => {
  const items = [];
  // A page can hold fewer than asked for and still have more after it.
  for (;;) {
    const page = expectJson(
      await api('/notes/query', {
        method: 'POST',
        body: {
          ...{folder, sort: 'sequence_key', limit: PAGE, offset: items.length},
          ...(match ? {match} : {})
        }
      }),
      `query ${folder}`
    );
    items.push(...page.items);
    if (!page.items.length || items.length >= (page.total ?? items.length)) return items;
  }
};

/** An item's title, or its file's name for a note that another tool wrote with none. */
const titleOf = ({path, title, frontmatter}) =>
  String(frontmatter.title || title || path.slice(path.lastIndexOf('/') + 1, -'.md'.length));

const isItem = n => !FRAME_FILES.has(n.path.slice(n.path.lastIndexOf('/') + 1));

// Where a project's work is tracked, from `trackers:` in `queue/_about.md`. With no declaration the
// queue is the primary tracker; its kind on the wire keeps the product's earlier name.
export const TRACKER_KINDS = [
  'vault',
  'github',
  'gitlab',
  'forgejo',
  'gitea',
  'linear',
  'jira',
  'tool'
];
const QUEUE_KIND = TRACKER_KINDS[0];
const KINDS = new Set(TRACKER_KINDS);
const ROLES = new Set(['primary', 'secondary']);
const CREATE = new Set(['here', 'none']);
// How a secondary tracker's items reach the queue: reflected as items, taken through the Inbox for
// triage, or not at all. A primary outside tracker takes none.
const INTAKE = new Set(['none', 'reflect', 'triage']);

const QUEUE_PRIMARY = {
  kind: QUEUE_KIND,
  ref: null,
  role: 'primary',
  create: 'here',
  intake: 'none',
  write: [],
  url: null
};

// A forge's repository: GitHub's `owner/name`, GitLab's path through its nested groups.
const OWNER_NAME = /^[^/\s]+\/[^/\s]+$/;
const FORGE_REF = {
  github: OWNER_NAME,
  gitlab: /^[^/\s]+(?:\/[^/\s]+)+$/,
  forgejo: OWNER_NAME,
  gitea: OWNER_NAME
};
const FORGE_HOST = {
  github: 'github.com',
  gitlab: 'gitlab.com',
  forgejo: 'codeberg.org',
  gitea: 'gitea.com'
};
const ISSUES = {github: 'issues', gitlab: '-/issues', forgejo: 'issues', gitea: 'issues'};

const urlFor = (kind, ref, given, host) => {
  if (typeof given === 'string' && /^https?:\/\//.test(given)) return given;
  if (ref && FORGE_REF[kind]?.test(ref)) {
    return `https://${host ?? FORGE_HOST[kind]}/${ref}/${ISSUES[kind]}`;
  }
  return null;
};

// A self-hosted forge's host a `github`, `gitlab`, `forgejo`, or `gitea` entry names, for one no
// login names.
const HOST_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const stringIn = (set, value) => (typeof value === 'string' && set.has(value) ? value : null);

/** One declared entry, or null with the reason in `problems`. */
const entryOf = (entry, i, problems) => {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    problems.push(`trackers[${i}] must be a map`);
    return null;
  }
  const kind = typeof entry.kind === 'string' ? entry.kind : '';
  if (!KINDS.has(kind)) {
    problems.push(
      `trackers[${i}].kind must be one of ${TRACKER_KINDS.join(', ')} (got ${JSON.stringify(entry.kind ?? null)})`
    );
    return null;
  }
  const ref = typeof entry.ref === 'string' && entry.ref.trim() ? entry.ref.trim() : null;
  if (kind !== QUEUE_KIND && ref === null) {
    problems.push(`trackers[${i}] (${kind}) needs a ref`);
    return null;
  }
  const host =
    kind in FORGE_HOST && typeof entry.host === 'string' ? entry.host.trim().toLowerCase() : null;
  if (host !== null && !HOST_NAME.test(host)) {
    problems.push(`trackers[${i}].host must be a host name, such as github.example.com`);
    return null;
  }
  if (kind === 'tool' && !TOOL_NAME.test(ref)) {
    problems.push(
      `trackers[${i}] (tool) names its description, tools/<name>.md: a lowercase name with hyphens (got ${JSON.stringify(ref)})`
    );
    return null;
  }
  if (entry.role === 'mirror') problems.push(`trackers[${i}].role mirror is called secondary now`);
  const role = entry.role === 'mirror' ? 'secondary' : stringIn(ROLES, entry.role);
  if (entry.role !== undefined && role === null) {
    problems.push(`trackers[${i}].role must be primary or secondary`);
    return null;
  }
  const create = stringIn(CREATE, entry.create);
  if (entry.create !== undefined && create === null) {
    problems.push(`trackers[${i}].create must be here or none`);
    return null;
  }
  const intake = stringIn(INTAKE, entry.intake);
  if (entry.intake !== undefined && intake === null) {
    problems.push(`trackers[${i}].intake must be none, reflect, or triage`);
    return null;
  }
  if (intake !== null && intake !== 'none' && kind === QUEUE_KIND) {
    problems.push(`trackers[${i}] (${kind}) takes no intake; it is the queue`);
  }
  return {
    kind,
    ref,
    role: role ?? 'secondary',
    create,
    intake: kind === QUEUE_KIND ? 'none' : (intake ?? 'none'),
    write: Array.isArray(entry.write)
      ? entry.write.filter(w => typeof w === 'string' && w.length > 0)
      : [],
    url: urlFor(kind, ref, entry.url, host),
    ...(host ? {host} : {})
  };
};

/** The declaration as written, validated; `raw` is the frontmatter's `trackers` value. */
export const readTrackers = (project, raw) => {
  if (raw === undefined || raw === null) {
    return {
      project,
      declared: false,
      trackers: [QUEUE_PRIMARY],
      primary: QUEUE_PRIMARY,
      problems: []
    };
  }
  const problems = [];
  const trackers = [];
  if (Array.isArray(raw)) {
    raw.forEach((entry, i) => {
      const tracker = entryOf(entry, i, problems);
      if (tracker !== null) trackers.push(tracker);
    });
  } else {
    problems.push('trackers must be a list');
  }
  const primaries = trackers.filter(t => t.role === 'primary');
  if (primaries.length > 1) {
    problems.push(`${primaries.length} trackers are primary; the first one counts`);
    for (const t of primaries.slice(1)) t.role = 'secondary';
  }
  const first = primaries[0];
  if (first !== undefined && first.kind !== QUEUE_KIND && first.intake !== 'none') {
    problems.push(
      `the primary (${first.kind} ${first.ref}) takes no intake: the queue records the item in flight, not a mirror`
    );
    first.intake = 'none';
  }
  if (primaries.length === 0) {
    problems.push('no tracker is primary; the queue is');
    const queue = trackers.find(t => t.kind === QUEUE_KIND);
    if (queue === undefined) trackers.unshift({...QUEUE_PRIMARY});
    else queue.role = 'primary';
  }
  // By the role each one ends with.
  for (const t of trackers) t.create ??= t.role === 'primary' ? 'here' : 'none';
  const primary = trackers.find(t => t.role === 'primary') ?? QUEUE_PRIMARY;
  return {project, declared: true, trackers, primary, problems};
};

// A described tool's tracker entry names its description, `tools/<name>.md`, shared by every project.
const TOOL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOOLS_FOLDER = 'tools';

const textsOf = value =>
  Array.isArray(value) ? value.filter(v => typeof v === 'string' && v.trim()) : [];

const textOf = value => (typeof value === 'string' && value.trim() ? value.trim() : null);

export const describedTool = (name, frontmatter) => {
  const fm = frontmatter ?? {};
  const links = fm.links && typeof fm.links === 'object' ? fm.links : {};
  const read = fm.read && typeof fm.read === 'object' ? fm.read : {};
  return {
    name,
    title: textOf(fm.title) ?? name,
    what: textOf(fm.what),
    has: textsOf(fm.has),
    lacks: textsOf(fm.lacks),
    links: Object.fromEntries(Object.entries(links).filter(([, v]) => textOf(v) !== null)),
    read: {mcp: textOf(read.mcp), tools: textsOf(read.tools), cli: textOf(read.cli)}
  };
};

// A described tool's entry carries its description (`about`), or null when its note is missing.
export const queueOf = async (api, project) => {
  const notes = await queryAll(api, folderOf(project));
  const about = notes.find(n => n.path === `${folderOf(project)}/_about.md`);
  const trackers = readTrackers(project, about?.frontmatter.trackers);
  const tools = trackers.trackers.filter(t => t.kind === 'tool');
  if (tools.length) {
    const described = await queryAll(api, TOOLS_FOLDER);
    for (const tool of tools) {
      const note = described.find(n => n.path === `${TOOLS_FOLDER}/${tool.ref}.md`);
      tool.about = note ? describedTool(tool.ref, note.frontmatter) : null;
    }
  }
  return {notes: notes.filter(isItem), trackers};
};

const shaped = n => ({
  title: titleOf(n),
  section: n.frontmatter.section ?? null,
  priority: n.frontmatter.priority ?? 0,
  source: n.frontmatter.source ?? null,
  blocked_by: [n.frontmatter.blocked_by ?? []].flat(),
  filed: n.frontmatter.filed ?? n.frontmatter.created ?? null,
  filed_from: n.frontmatter.filed_from ?? null,
  path: n.path
});

// By section, then the higher priority first; the sort keeps the order within.
const inOrder = items =>
  items.sort(
    (a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section) || b.priority - a.priority
  );

export const itemsFrom = notes => inOrder(notes.map(shaped));

const ITEM_PATH = /^projects\/([^/]+)\/queue\/([^/]+\.md)$/;

/**
 * The items, each with the blockers that still hold. One named by its path holds while that item is open,
 * since closing an item moves its note; any other text holds until someone takes it off.
 */
export const withOpenBlockers = async (api, items) => {
  const named = [...new Set(items.flatMap(i => i.blocked_by).filter(ref => ITEM_PATH.test(ref)))];
  if (named.length === 0) return items;
  const {items: found} = expectJson(
    await api('/resolve', {method: 'POST', body: {wikilinks: named}}),
    'the blocking items'
  );
  const closed = new Set(named.filter((path, i) => found[i].filePath !== path));
  return items.map(i => ({...i, blocked_by: i.blocked_by.filter(ref => !closed.has(ref))}));
};

// Items mirroring a ticket, the Inbox, and the Backlog filed since `since`, each with its kind.
export const owedFrom = (notes, since) => {
  const day = since?.slice(0, 10);
  // The server files its own item for its loop stalls, so nobody places it.
  const filedSince = n =>
    day !== undefined &&
    String(shaped(n).filed) >= day &&
    !String(n.frontmatter.title).startsWith('Loop stalls recorded through ');
  const owed = (kind, picked) => picked.map(n => ({kind, ...shaped(n)}));
  return [
    ...owed(
      'upstream',
      notes.filter(n => n.frontmatter.source)
    ),
    ...owed(
      'triage',
      notes.filter(n => n.frontmatter.section === 'inbox')
    ),
    ...owed(
      'place',
      notes.filter(n => n.frontmatter.section === 'backlog' && filedSince(n))
    )
  ];
};

// The queue's own comes last, since `readyToFile` takes it for both.
const writeFolderNotes = async (api, project) => {
  for (const [dir, about, body] of [
    [
      closedFolderOf(project),
      {title: `${project} — Queue Archive`, tags: [project, 'queue', 'archive']},
      'One note per closed queue item, read by the frontmatter query; open items are in `queue/`.\n'
    ],
    [
      folderOf(project),
      {title: `${project} — Queue`, tags: [project, 'queue']},
      'One note per queue item, read by the frontmatter query; closed items are in `queue-archive/`.\n'
    ]
  ]) {
    expectJson(
      await api(`/notes/${dir}/_about.md`, {
        method: 'PUT',
        body: {frontmatter: {...about, type: 'meta', status: 'active'}, body}
      }),
      `the folder note of ${dir}`
    );
  }
};

// A project with no queue starts in this shape.
const readyToFile = async (api, project) => {
  const {items} = expectJson(
    await api('/resolve', {method: 'POST', body: {wikilinks: [`projects/${project}/queue.md`]}}),
    `resolve the queue of ${project}`
  );
  const path = items[0].filePath;
  if (path === `${folderOf(project)}/_about.md`) return;
  if (path !== null) throw new Error(`${path} is one note, which a queue of item notes is not`);
  await writeFolderNotes(api, project);
};

const today = () => new Date().toISOString().slice(0, 10);

// The notes head the sections with a capital, so a caller may name one so; none named stays none.
const sectionOf = name => {
  if (name === undefined) return undefined;
  const section = name.toLowerCase();
  if (!SECTIONS.includes(section)) {
    throw new RangeError(`a section is one of ${SECTIONS.join(', ')}; got: ${name}`);
  }
  return section;
};

const openItems = async (api, project) => {
  await readyToFile(api, project);
  return (await queryAll(api, folderOf(project))).filter(isItem);
};

/** `fileItem` for several items of one project, one after another, over one read of its queue. */
export const itemFiler = (api, project) => {
  let open = null;
  return async item => {
    checkItem(item);
    open ??= await openItems(api, project);
    return putItem(api, project, open, item);
  };
};

// An open item with the same source or the same title is replaced where it stands, so a repeated
// call files nothing twice, and keeps each field the caller names no value for; a priority of 0 and
// an empty `blockedBy` clear theirs. `filedFrom`: the project it was filed from, when that is
// another one. A closed item has no size bound, so filing alone passes on the server's `oversized`.
export const fileItem = async (api, project, item) => itemFiler(api, project)(item);

const checkItem = ({title, section, source, body}) => {
  sectionOf(section);
  if (!title || !body?.trim()) throw new TypeError('an item needs a title and a body');
  if (source && !SOURCE_RE.test(source)) throw new RangeError(`${SOURCE_HELP}; got: ${source}`);
};

// `notes` are the queue's open items, to which the one written is added.
const putItem = async (
  api,
  project,
  notes,
  {title, section, priority, source, blockedBy, filedFrom = null, body}
) => {
  const named = sectionOf(section);
  const same = notes.find(n => (source && n.frontmatter.source === source) || titleOf(n) === title);
  const held = same?.frontmatter ?? {};
  const folder = folderOf(project);
  const sequence = same
    ? held.sequence_key
    : Math.max(0, ...notes.map(n => n.frontmatter.sequence_key ?? 0)) + 1;
  const path =
    same?.path ??
    `${folder}/${uniqueName(slugOf(title), new Set(notes.map(n => n.path.slice(folder.length + 1))))}`;
  const frontmatter = openFields({
    title,
    section: named ?? held.section ?? 'backlog',
    sequence,
    filed: held.filed ?? today(),
    filedFrom: same ? held.filed_from : filedFrom,
    priority: priority ?? held.priority,
    source: source ?? held.source,
    blockedBy: blockedBy ?? held.blocked_by ?? []
  });
  const {oversized} = expectJson(
    await api(`/notes/${path}`, {
      method: 'PUT',
      body: {frontmatter, body: `${body.trim()}\n`}
    }),
    `write ${path}`
  );
  if (same) same.frontmatter = {...held, ...frontmatter};
  else notes.push({path, title, frontmatter});
  // A write keeps each stored field that it leaves out.
  const cleared = {
    ...(priority === 0 && held.priority ? {priority: null} : {}),
    ...(blockedBy?.length === 0 && held.blocked_by ? {blocked_by: null} : {})
  };
  if (Object.keys(cleared).length) await patchFields(api, same.recordId, cleared);
  return {path, replaced: same !== undefined, ...(oversized ? {oversized} : {})};
};

export const trackerLine = view => {
  const named = t => (t.kind === QUEUE_KIND ? 'queue' : `${t.kind} ${t.ref}`);
  const secondaries = view.trackers
    .filter(t => t.role === 'secondary')
    .map(t => `${named(t)}${t.intake === 'none' ? '' : ` (${t.intake})`}`);
  const primary = named(view.primary);
  return secondaries.length
    ? `${primary} (primary); secondary: ${secondaries.join(', ')}`
    : primary;
};

export const listItems = async (api, project, {section} = {}) => {
  const named = sectionOf(section);
  const match = named && {section: named};
  const notes = (await queryAll(api, folderOf(project), match)).filter(isItem);
  return withOpenBlockers(api, itemsFrom(notes));
};

export const listAll = async (api, {section, priority, limit} = {}) => {
  const named = sectionOf(section);
  const {files} = expectJson(await api(`/notes/projects/`), 'the projects');
  const names = files.filter(f => f.endsWith('/')).map(f => f.slice(0, -1));
  const {items: resolved} = expectJson(
    await api('/resolve', {
      method: 'POST',
      body: {wikilinks: names.map(n => `projects/${n}/queue.md`)}
    }),
    'the queues'
  );
  const match = named && {section: named};
  const queued = names.filter((name, i) => resolved[i].filePath === `${folderOf(name)}/_about.md`);
  const found = await pool(
    queued.map(project => async () => {
      const notes = (await queryAll(api, folderOf(project), match)).filter(isItem);
      return notes.map(n => ({project, ...shaped(n)}));
    })
  );
  const picked = inOrder(
    found.flat().filter(i => priority === undefined || i.priority === priority)
  );
  return withOpenBlockers(api, limit === undefined ? picked : picked.slice(0, limit));
};

const matching = (notes, ref) =>
  notes.filter(
    n => titleOf(n) === ref || n.path.endsWith(`/${ref}`) || n.path.endsWith(`/${ref}.md`)
  );

const findNote = async (api, project, ref) => {
  const hits = matching((await queryAll(api, folderOf(project))).filter(isItem), ref);
  if (hits.length === 1) return hits[0];
  const matches = `${hits.length} open items of ${project} match "${ref}"`;
  if (hits.length > 1) throw new Error(matches);
  const [closed] = matching(await queryAll(api, closedFolderOf(project)), ref)
    .filter(({frontmatter}) => frontmatter.closed_at)
    .sort((a, b) => (String(a.frontmatter.closed_at) < String(b.frontmatter.closed_at) ? 1 : -1));
  throw new Error(
    closed
      ? `${matches}: it is closed since ${closed.frontmatter.closed_at}, at ${closed.path}`
      : matches
  );
};

/** An open item's note path and title, found by its title or its file's name. */
export const findItem = async (api, project, ref) => {
  const note = await findNote(api, project, ref);
  return {path: note.path, title: titleOf(note)};
};

/** The path of the open item that `ref` names: a title or a file's name here, or a path in any project. */
export const blockerOf = async (api, project, ref) => {
  const [, owner = project, name = ref] = ITEM_PATH.exec(ref) ?? [];
  return (await findItem(api, owner, name)).path;
};

// `added`: a new member for each list it names, since the server sets a scalar alone.
const patchFields = async (api, recordId, fields, added = {}) => {
  const ops = [
    ...Object.entries(fields).map(([key, value]) =>
      value === null ? {op: 'remove', path: `/${key}`} : {op: 'set', path: `/${key}`, value}
    ),
    ...Object.entries(added).map(([key, value]) => ({op: 'add', path: `/${key}`, value}))
  ];
  expectJson(
    await api(`/sections/${recordId}/fm`, {method: 'PATCH', body: {ops}}),
    `patch ${recordId}`
  );
};

// `blocker` joins what blocks the item already.
export const moveItem = async (api, project, ref, {section, priority, blocker}) => {
  const named = sectionOf(section);
  if (!named && priority === undefined && !blocker)
    throw new RangeError(
      `a move names its section, its priority, or its blocker; a section is one of ${SECTIONS.join(', ')}`
    );
  const note = await findNote(api, project, ref);
  await patchFields(
    api,
    note.recordId,
    {
      ...(named ? {section: named} : {}),
      ...(priority === undefined ? {} : {priority: priority === 0 ? null : priority})
    },
    blocker ? {blocked_by: blocker} : {}
  );
  return {path: note.path, section: named ?? note.frontmatter.section};
};

/** Whether a closed item mirrors this ticket. */
export const wasArchived = async (api, project, source) => {
  const answer = await api('/notes/query', {
    method: 'POST',
    body: {folder: closedFolderOf(project), match: {source}, limit: 1}
  });
  return expectJson(answer, `the closed items of ${project}`).total > 0;
};

// Whether the note ends with this trail, of any day: an archive that failed after it wrote one is run again.
const hasTrail = async (api, path, name, said) => {
  const answer = await api(`/notes/${path}`);
  if (answer?.status !== 200)
    throw new Error(`read ${path}: ${answer === null ? 'no answer' : answer.status}`);
  const last = answer.text.split(/\r?\n(?=\*\*\w+\*\* \d{4}-\d\d-\d\d\.)/).at(-1);
  const undated = last.trimEnd().replace(/^(\*\*\w+\*\*) \d{4}-\d\d-\d\d\./, '$1');
  return undated === `**${name}**${said}`.trimEnd();
};

const NAMES_TRIED = 100;

// Where a closed item goes, by the last one's place and the first name that none has: the folder only grows,
// so it is never read whole.
const closedPlaceOf = async (api, project, slug) => {
  const folder = closedFolderOf(project);
  const last = await api('/notes/query', {
    method: 'POST',
    body: {folder, sort: 'sequence_key', order: 'desc', limit: 1}
  });
  const [{frontmatter} = {}] = expectJson(last, `query ${folder}`).items;
  for (let n = 1; n <= NAMES_TRIED; ++n) {
    const to = `${folder}/${slug}${n > 1 ? `-${n}` : ''}.md`;
    const answer = await api(`/notes/${to}`);
    if (answer?.status === 404) return {to, sequence: (Number(frontmatter?.sequence_key) || 0) + 1};
    if (answer?.status !== 200)
      throw new Error(`read ${to}: ${answer === null ? 'no answer' : answer.status}`);
  }
  throw new Error(`${folder} has ${NAMES_TRIED} notes named ${slug}: give the item another title`);
};

export const archiveItem = async (api, project, ref, {reason, trail}) => {
  if (!CLOSE_REASONS.includes(reason)) {
    throw new RangeError(`a reason is one of ${CLOSE_REASONS.join(', ')}`);
  }
  const note = await findNote(api, project, ref);
  const {sequence, to} = await closedPlaceOf(api, project, slugOf(titleOf(note)));
  const date = today();
  const name = reason[0].toUpperCase() + reason.slice(1);
  const said = trail ? ` ${trail}` : '';
  if (!(await hasTrail(api, note.path, name, said)))
    expectJson(
      await api(`/notes/edit`, {
        method: 'POST',
        body: {path: note.path, op: 'append', text: `**${name}** ${date}.${said}\n`}
      }),
      `trail on ${note.path}`
    );
  await patchFields(api, note.recordId, {
    status: 'archived',
    closed_at: date,
    close_reason: reason,
    section: null,
    sequence_key: sequence
  });
  expectJson(
    await api(`/notes/move`, {method: 'POST', body: {from: note.path, to}}),
    `move ${note.path}`
  );
  return {path: to, from: note.path};
};

// The model is `skills/wrap/references/data-model.md`. The plan is pure, and every judgment is left
// to an agent.

import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {allowanceOf, lowLine, roomOf} from './allowance.mjs';
import {asksHelp, commandOf} from './args.mjs';
import {FRAME_FILES, holderOf, readText, sessionOf} from './common.mjs';
import {topOf} from './checkout.mjs';
import {jsonOf, keyedConnection, request} from './http.mjs';
import {lessonsOf, namerOf} from './lessons.mjs';
import {everyPage, gated, pool} from './pool.mjs';
import {isUndecided, namedProject, projectAt} from './project.mjs';
import {logOf} from './wrap.mjs';

export const STALE_DAYS = 180;
export const ARCHIVE_DAYS = 90;
export const SPREAD_DAYS = 90;
export const DECISION_DAYS = 30;
// A stack with this many dated entries reads as a log, for its project's agent to judge.
export const STACK_DATED = 5;

const STAMP = /^\d{4}-\d{2}-\d{2}/;
const DAY_MS = 86400000;

export const linesOf = texts =>
  texts.flatMap(text =>
    String(text)
      .split(/\r?\n/)
      .flatMap(line => {
        if (!line.trim()) return [];
        try {
          const value = JSON.parse(line);
          return value !== null && typeof value === 'object' && !Array.isArray(value)
            ? [value]
            : [];
        } catch {
          return [];
        }
      })
  );

/** The project's active days: the distinct UTC days its session records name, in order. */
export const activeDaysOf = lines =>
  [
    ...new Set(
      lines.flatMap(line => {
        const when = line.ended ?? line.at;
        return typeof when === 'string' && STAMP.test(when) ? [when.slice(0, 10)] : [];
      })
    )
  ].sort();

// A dated entry of a stack kept as a log: an "Updated <day>" line, or a heading that names a day.
const DATED_ENTRY = /^\s*\**Updated \d{4}-\d{2}-\d{2}|^#{1,6} .*\b\d{4}-\d{2}-\d{2}\b/i;

export const stackOf = ({notes = [], text = ''} = {}) => {
  const dated = String(text)
    .split(/\r?\n/)
    .filter(line => DATED_ENTRY.test(line)).length;
  return {
    notes: notes.length,
    bytes: Buffer.byteLength(String(text)),
    dated,
    log: dated >= STACK_DATED
  };
};

const numberOf = digits => `D${Number(digits)}`;

/** The decisions that `texts` cite by number, with no leading zero, as `decisionNumber` gives them. */
export const citedOf = texts =>
  new Set(
    texts.flatMap(text => [...String(text).matchAll(/\bD(\d+)\b/g)].map(([, n]) => numberOf(n)))
  );

export const decisionNumber = path => {
  const found = /(?:^|\/)d(\d+)-[^/]*\.md$/.exec(path);
  return found === null ? null : numberOf(found[1]);
};

// A stable spread over the first SPREAD_DAYS active days for a lesson with no day of its own.
const spreadOf = key => {
  let hash = 0x811c9dc5;
  for (let i = 0, n = key.length; i < n; ++i)
    hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  return (hash >>> 0) % SPREAD_DAYS;
};

const keyOf = (note, heading) => `${note}\t${heading}`;

const latest = (marks, kind) => {
  const by = new Map();
  for (const mark of marks) {
    if (mark.kind !== kind || typeof mark.day !== 'string') continue;
    const key = kind === 'implemented' ? mark.note : keyOf(mark.note, mark.heading);
    if (!(by.get(key) >= mark.day)) by.set(key, mark.day);
  }
  return by;
};

const daysBefore = (day, n) => new Date(Date.parse(day) - n * DAY_MS).toISOString().slice(0, 10);

// A decision's `inbound` is null when not read; `changesLive` says that it revises or supersedes one
// not archived yet, and `superseded` that a later one replaced it. `use` counts the wraps since the
// start and those that marked a lesson used, since a lesson no wrap marks looks unused however much
// it is relied on. `split` is the day the decisions became a note each, which dates them all; `waiting`
// counts those the one-time move leaves for their first 30 days.
export const planOf = ({
  project,
  today,
  lessons,
  decisions,
  marks,
  sessions,
  cited,
  stack,
  split = null
}) => {
  const start = marks.find(mark => mark.kind === 'start')?.day ?? null;
  const begin = start ?? today;
  // The existing decisions' one-time move has its own mark, since it may run long after the start.
  const backfilled = marks.some(mark => mark.kind === 'backfill');
  const days = activeDaysOf(sessions);
  const wraps = sessions.filter(
    line => line.kind === 'log' && String(line.at).slice(0, 10) >= begin
  );
  const marking = new Set(
    marks.filter(mark => mark.kind === 'used' && mark.day >= begin).map(mark => mark.holder)
  );
  const after = from => days.filter(day => day > from).length;
  const staled = latest(marks, 'stale');
  const usedOn = new Map();
  const namedBy = namerOf(lessons);
  for (const [key, day] of latest(marks, 'used')) {
    const [note, heading] = key.split('\t');
    if (!note.startsWith(`projects/${project}/learnings`)) continue;
    for (const lesson of namedBy({note, heading}))
      if (!(usedOn.get(lesson) >= day)) usedOn.set(lesson, day);
  }

  const stale = [];
  const due = [];
  for (const lesson of lessons) {
    const {note, heading, dated} = lesson;
    const key = keyOf(note, heading);
    const mark = usedOn.get(lesson) ?? null;
    const clock = [dated, mark].filter(Boolean).sort().at(-1) ?? begin;
    const offset = dated === null && mark === null ? spreadOf(key) : 0;
    const since = staled.get(key) ?? null;
    // A use of the same day came after the mark, since a lesson used that day is not marked.
    if (since !== null && since > clock) {
      if (after(since) >= ARCHIVE_DAYS) due.push({note, heading, staleSince: since});
    } else if (after(clock) - offset >= STALE_DAYS) {
      stale.push({note, heading, since: clock});
    }
  }

  const implemented = latest(marks, 'implemented');
  const cutoff = daysBefore(today, DECISION_DAYS);
  const archive = [];
  const kept = [];
  const decided = [];
  let waiting = 0;
  // Whoever writes the next decision numbers it after the highest in the folder, so that one stays.
  const last = Math.max(...decisions.map(({path}) => Number(decisionNumber(path)?.slice(1) ?? 0)));
  for (const {path, created, inbound, changesLive = false, superseded = false} of decisions) {
    const number = decisionNumber(path);
    const isCited = number !== null && cited.has(number);
    const isLast = number === `D${last}`;
    if (superseded && !isCited && !isLast) {
      archive.push({path, to: archivePath(project, path)});
      continue;
    }
    const shipped = implemented.get(path);
    if (shipped !== undefined) {
      if (shipped <= cutoff && !changesLive) decided.push({path, implemented: shipped});
      continue;
    }
    const day = String(created).slice(0, 10);
    // One made since has a mark once its work ships.
    if (backfilled || !(day <= begin || day === split)) continue;
    if (!(day <= cutoff)) {
      ++waiting;
      continue;
    }
    let by = null;
    if (isCited) by = 'cited';
    else if (inbound?.length) by = 'linked';
    else if (isLast) by = 'last';
    else if (changesLive) by = 'changes';
    if (by === null) archive.push({path, to: archivePath(project, path)});
    else kept.push({path, by});
  }

  return {
    project,
    today,
    first: start === null,
    backfilled,
    activeDays: days.length,
    use: {wraps: wraps.length, marking: wraps.filter(line => marking.has(line.holder)).length},
    lessons: {total: lessons.length, stale, due},
    decisions: {total: decisions.length, archive, kept, waiting, due: decided},
    stack: stackOf(stack)
  };
};

const archiveFolder = project => `projects/${project}/archive/decisions/`;

export const archivePath = (project, path) =>
  archiveFolder(project) + path.slice(path.lastIndexOf('/') + 1);

// A month-file folder's months, every one the folder holds, in order: a quiet stretch with no file
// hides none, however old, so a project's start and each lesson's last mark are always read.
const MONTH_FILE = /\/\d{4}-\d{2}\.jsonl$/;
const monthTexts = async (api, text, folder) => {
  const {items = []} = await api('GET', `/data?prefix=${encodeURIComponent(`${folder}/`)}`);
  const paths = items
    .map(item => item.path)
    .filter(path => path.slice(folder.length + 1).indexOf('/') < 0 && MONTH_FILE.test(path))
    .sort();
  return pool(paths.map(path => () => text(`/data/${path}`)));
};

// By number, or, where one has none, by the day it was made.
const isLater = (a, b) => {
  const [m, n] = [a, b].map(row => decisionNumber(row.filePath));
  return m !== null && n !== null
    ? Number(m.slice(1)) > Number(n.slice(1))
    : String(a.created).slice(0, 10) > String(b.created).slice(0, 10);
};

// Of the decisions in `live`, a map by path, those a later one supersedes, and every note that revises
// or supersedes one. The server can type a link backwards ("[[x]] replaces …"), so a `supersedes` from
// any other note archives nothing.
const changesTo = async (api, live) => {
  const changing = new Set();
  const superseded = new Set();
  for (let offset = 0; ;) {
    const page = await api('GET', `/edges?type=supersedes,revises&limit=100&offset=${offset}`);
    if (!page?.items?.length) return {changing, superseded};
    for (const {type, from, to} of page.items) {
      const earlier = live.get(to.filePath);
      if (earlier === undefined) continue;
      changing.add(from.filePath);
      const later = type === 'supersedes' ? live.get(from.filePath) : undefined;
      if (later !== undefined && isLater(later, earlier)) superseded.add(to.filePath);
    }
    offset += page.items.length;
    if (offset >= page.total) return {changing, superseded};
  }
};

// The notes directly in a folder, its `_about.md` among them, and never a subfolder's.
const notesIn = async (api, folder) => {
  const prefix = `${folder}/`;
  const rows = [];
  for (let offset = 0; ;) {
    const page = await api(
      'GET',
      `/sections?filePrefix=${encodeURIComponent(prefix)}&limit=100&offset=${offset}&fields=-body&sort=created`
    );
    if (!page?.items?.length) return rows;
    for (const row of page.items) {
      if (!row.filePath.slice(prefix.length).includes('/')) rows.push(row);
    }
    offset += page.items.length;
    if (offset >= page.total) return rows;
  }
};

const nameOf = path => path.slice(path.lastIndexOf('/') + 1);
const isAbout = row => nameOf(row.filePath) === '_about.md';
const piecesIn = async (api, folder) => (await notesIn(api, folder)).filter(row => !isAbout(row));

// `api` throws `<status> on <method> <path>` past 299. `text` answers '' for a note not there, and
// reads the month files, since a month of one line would read as JSON. `links` reads which notes
// link to a decision, as only a run that moves decisions needs, and `cites` the current views, for the
// decisions they cite, as only one that counts or makes those moves does. A project can hold a thousand
// notes, and past a burst the server refuses the calls of every session on the account, so one gate holds
// what is asked for at once.
export const gather = ({api, text, ...options}) =>
  gated(READS_AT_ONCE, run =>
    gathered({
      api: (...call) => run(() => api(...call)),
      text: path => run(() => text(path)),
      ...options
    })
  );

const READS_AT_ONCE = 12;

const gathered = async ({api, text, project, today, agents = '', links = true, cites = true}) => {
  const base = `projects/${project}`;
  const readLessons = async () => {
    const pieces = await piecesIn(api, `${base}/learnings`);
    const notes = pieces.length ? pieces : [{filePath: `${base}/learnings.md`}];
    const lessons = await pool(
      notes.map(({filePath, title}) => async () => {
        const own = FRAME_FILES.has(nameOf(filePath)) ? null : (title ?? null);
        return lessonsOf(filePath, await text(`/notes/${filePath}`), own);
      })
    );
    return lessons.flat();
  };
  const readStack = async () => {
    const pieces = await piecesIn(api, `${base}/stack`);
    const notes = pieces.length ? pieces.map(row => row.filePath) : [`${base}/stack.md`];
    const texts = await pool(notes.map(note => () => text(`/notes/${note}`)));
    return {notes: notes.filter((_, i) => texts[i]), text: texts.join('\n')};
  };
  const readCited = async () => {
    if (!cites) return new Set();
    const plans = await piecesIn(api, `${base}/plans`);
    const views = await pool(
      [`${base}/feedback.md`, ...plans.map(row => row.filePath)].map(
        note => () => text(`/notes/${note}`)
      )
    );
    return citedOf([...views, agents]);
  };
  const [lessons, decided, stack] = await Promise.all([
    readLessons(),
    notesIn(api, `${base}/decisions`),
    readStack()
  ]);
  const rows = decided.filter(row => !FRAME_FILES.has(nameOf(row.filePath)));
  const split = decided.find(isAbout)?.created?.slice(0, 10) ?? null;
  if (!lessons.length && !rows.length && !stack.notes.length) {
    return {
      project,
      today,
      lessons,
      decisions: [],
      marks: [],
      sessions: [],
      cited: new Set(),
      stack
    };
  }
  const [markTexts, sessionTexts, cited] = await Promise.all([
    monthTexts(api, text, `${base}/data/notes/marks`),
    monthTexts(api, text, `${base}/data/sessions`),
    readCited()
  ]);
  const marks = linesOf(markTexts);
  const sessions = linesOf(sessionTexts);
  const backfilled = marks.some(mark => mark.kind === 'backfill');
  const cutoff = daysBefore(today, DECISION_DAYS);
  const {changing, superseded} =
    links && rows.length
      ? await changesTo(api, new Map(rows.map(row => [row.filePath, row])))
      : {changing: new Set(), superseded: new Set()};
  const decisions = await pool(
    rows.map(row => async () => {
      const path = row.filePath;
      const changed = {changesLive: changing.has(path), superseded: superseded.has(path)};
      const asked =
        links &&
        !backfilled &&
        String(row.created).slice(0, 10) <= cutoff &&
        !cited.has(decisionNumber(path) ?? '') &&
        !changed.changesLive &&
        !changed.superseded;
      const inbound = asked ? await liveLinks(api, row.recordId) : null;
      return {path, created: row.created, inbound, ...changed};
    })
  );
  return {project, today, lessons, decisions, marks, sessions, cited, stack, split};
};

// The notes outside any archive that link to a record.
const liveLinks = async (api, id) => {
  const links = await everyPage(
    (offset, limit) => api('GET', `/sections/${id}/backlinks?limit=${limit}&offset=${offset}`),
    100
  );
  return links
    .map(item => item.fromRecord?.filePath)
    .filter(path => typeof path === 'string' && !`/${path}`.includes('/archive/'));
};

// Without `decisions` the one-time moves are held, and past `room` of them too. A failed move is
// reported and the rest go on.
export const apply = async ({
  api,
  plan,
  holder,
  now = new Date(),
  decisions = false,
  room = Infinity
}) => {
  const at = now.toISOString().slice(0, 19) + 'Z';
  const day = plan.today;
  const write = async marks => {
    const path = `/data/projects/${plan.project}/data/notes/marks/${at.slice(0, 7)}.jsonl`;
    await api('POST', path, marks.map(mark => JSON.stringify(mark) + '\n').join(''));
    report.marks += marks.length;
  };
  const marks = [
    ...(plan.first ? [{kind: 'start', day, at, holder}] : []),
    ...plan.lessons.stale.map(({note, heading}) => ({
      kind: 'stale',
      note,
      heading,
      day,
      at,
      holder
    }))
  ];
  const moves = decisions ? plan.decisions.archive.slice(0, room) : [];
  const report = {
    marks: 0,
    moved: [],
    failed: [],
    held: plan.decisions.archive.length - moves.length
  };
  if (marks.length) await write(marks);
  for (const {path, to} of moves) {
    try {
      await api('POST', `/notes/move`, {from: path, to});
      report.moved.push({from: path, to});
    } catch (error) {
      report.failed.push({from: path, to, error: error.message});
    }
  }
  // Last, and with none left or still to come, since a project with this mark plans no such move again.
  // A project whose decisions are one note yet has its move to come.
  const {total, archive, waiting} = plan.decisions;
  const isWhole = total > 0 && waiting === 0 && report.moved.length === archive.length;
  if (decisions && !plan.backfilled && isWhole) {
    await write([{kind: 'backfill', day, at, holder}]);
  }
  return report;
};

// The files directly in a folder, its `_about.md` and `_lead.md` among them.
const filesIn = async (api, folder) => {
  const prefix = `${folder}/`;
  const paths = [];
  for (let offset = 0; ;) {
    const page = await api(
      'GET',
      `/sections?filePrefix=${encodeURIComponent(prefix)}&limit=100&offset=${offset}&fields=-body`
    );
    if (!page?.items?.length) return paths;
    for (const row of page.items) {
      if (!row.filePath.slice(prefix.length).includes('/')) paths.push(row.filePath);
    }
    offset += page.items.length;
    if (offset >= page.total) return paths;
  }
};

// Each file moves whole, keeping its record and history. `view` is {title, summary, body}, the
// current view an agent wrote.
export const archiveStack = async ({api, text, project, day, view}) => {
  const base = `projects/${project}`;
  const into = `${base}/archive/stack-${day}`;
  const folder = await filesIn(api, `${base}/stack`);
  const single = folder.length
    ? []
    : (await text(`/notes/${base}/stack.md`))
      ? [`${base}/stack.md`]
      : [];
  const moved = [];
  for (const from of [...folder, ...single]) {
    const to = `${into}/${from.slice(from.lastIndexOf('/') + 1)}`;
    await api('POST', `/notes/move`, {from, to});
    moved.push({from, to});
  }
  await api('PUT', `/notes/${base}/stack.md`, {
    frontmatter: {title: view.title, type: 'project', agent: {summary: view.summary}},
    body: view.body
  });
  return {moved, written: `${base}/stack.md`};
};

export const USAGE = `usage:
  retire.mjs all [--out FILE]
  retire.mjs plan <project> [--out FILE] [--agents FILE]
  retire.mjs apply <FILE> [--decisions]
  retire.mjs archive-stack <project> --file FILE`;

const COMMANDS = {
  all: {values: ['out']},
  plan: {words: 1, values: ['out', 'agents']},
  apply: {words: 1, flags: ['decisions']},
  'archive-stack': {words: 1, values: ['file']}
};

// The account's sweep lease: a retirement pass runs as a sweep does, one at a time.
const SWEEP_LEASE = 'sweep:account';
const SWEEP_LEASE_S = 3600;

const localDay = date =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n, i) => String(n).padStart(i === 0 ? 4 : 2, '0'))
    .join('-');

// What an agent loads of a checkout at its start, and so a current view that can cite a decision.
const INSTRUCTIONS = ['AGENTS.md', 'CLAUDE.md'];

// The project of the checkout a pass runs in, with its instructions' text, or null.
const ownAt = async (conn, cwd, ask, env) => {
  const top = topOf(cwd);
  const project = top ? await projectAt(conn, top, ask, env).catch(() => null) : null;
  if (project === null || isUndecided(project)) return null;
  const agents = INSTRUCTIONS.map(name => readText(join(top, name))).join('\n');
  return {project: project.name, agents};
};

// Under the account's sweep lease. Decisions move in `own` alone: another project's instructions, which
// can cite one, are in a checkout this pass doesn't see.
export const retireAll = async ({
  api,
  text,
  holder,
  today,
  now = () => new Date(),
  own = null,
  room = Infinity
}) => {
  let token;
  try {
    ({claimToken: token} = await api('POST', '/leases/claim', {
      resource: SWEEP_LEASE,
      holder,
      ttlSeconds: SWEEP_LEASE_S
    }));
  } catch (error) {
    if (/^409 /.test(error.message)) {
      throw new Error(`another sweep runs in this account, so this pass waits: ${error.message}`);
    }
    throw error;
  }
  try {
    const {files} = await api('GET', `/notes/projects/`);
    const names = files.filter(file => file.endsWith('/')).map(file => file.slice(0, -1));
    const rows = [];
    // One project at a time, which also spreads the reads out: an account with many holds more than the
    // server takes at once.
    for (const project of names) {
      try {
        const isOwn = project === own?.project;
        const agents = isOwn ? own.agents : '';
        const found = await gather({api, text, project, today, agents, links: isOwn});
        if (!found.lessons.length && !found.decisions.length && !found.stack.notes.length) continue;
        const plan = planOf(found);
        const report = await apply({api, plan, holder, now: now(), decisions: isOwn, room});
        rows.push({
          project,
          first: plan.first,
          activeDays: plan.activeDays,
          lessons: plan.lessons.total,
          stale: plan.lessons.stale.length,
          due: plan.lessons.due.length,
          isOwn,
          decisions: plan.decisions.total,
          decisionsDue: plan.decisions.due.length,
          moved: report.moved.length,
          failed: report.failed,
          left: isOwn ? report.held : 0,
          elsewhere: isOwn ? 0 : report.held,
          use: plan.use,
          stack: plan.stack.dated,
          stackLog: plan.stack.log,
          marks: report.marks
        });
      } catch (error) {
        rows.push({project, error: error.message});
      }
    }
    return rows.sort((a, b) => (a.project < b.project ? -1 : a.project > b.project ? 1 : 0));
  } finally {
    await api('POST', '/leases/release', {resource: SWEEP_LEASE, holder, claimToken: token}).catch(
      () => null
    );
  }
};

// The decisions that wait for a sweep elsewhere are in the total alone.
const saysSomething = row =>
  'error' in row ||
  row.first ||
  row.stale > 0 ||
  row.due > 0 ||
  row.decisionsDue > 0 ||
  row.moved > 0 ||
  row.left > 0 ||
  row.failed.length > 0 ||
  row.stackLog ||
  row.use.marking * 2 < row.use.wraps;

// How many projects whose decisions wait the total names, those with the most first.
const NAMED = 5;

// A due one that changes a live decision stays, and only its own project's pass reads those links.
const decisionsLine = ({project, isOwn, decisions, decisionsDue, moved, left, failed}) =>
  [
    `decisions ${decisions}`,
    ...(decisionsDue > 0 ? [`${isOwn ? '' : 'up to '}${decisionsDue} due`] : []),
    ...(moved > 0 ? [`${moved} moved to ${archiveFolder(project)}`] : []),
    ...(left > 0 ? [`${left} left for the next pass by the account's live reserve`] : []),
    ...(failed.length > 0 ? [`${failed.length} not moved, the first for ${failed[0].error}`] : [])
  ].join(', ');

const rowLine = row =>
  'error' in row
    ? `${row.project}: not read: ${row.error}`
    : `${row.project}: ${row.first ? 'first pass' : 'a later pass'}, ${row.activeDays} active days; lessons ${row.lessons}, stale ${row.stale}, due ${row.due}; ${decisionsLine(row)}; wraps ${row.use.wraps}, marking a lesson used ${row.use.marking}; marks written ${row.marks}${row.stackLog ? `; the stack reads as a log, ${row.stack} dated entries` : ''}`;

/** A line for each project with something to say, then a total of all. */
export const retirementLines = rows => {
  const passed = rows.filter(row => !('error' in row));
  const named = rows.filter(saysSomething);
  const loud = named.filter(row => !('error' in row)).length;
  const sum = key => passed.reduce((n, row) => n + row[key], 0);
  const elsewhere = passed
    .filter(row => row.elsewhere > 0)
    .sort((a, b) => b.elsewhere - a.elsewhere);
  const more = elsewhere.length - NAMED;
  const names = [
    ...elsewhere.slice(0, NAMED).map(row => `${row.project} ${row.elsewhere}`),
    ...(more > 0 ? [`${more} more`] : [])
  ].join(', ');
  const waiting =
    elsewhere.length > 0
      ? `; up to ${sum('elsewhere')} older decisions in other projects wait, each for a sweep run from its own project's checkout: ${names}`
      : '';
  return [
    ...named.map(rowLine),
    `projects: ${passed.length} passed, ${rows.length - passed.length} not read; of those passed, ${loud} named above and ${passed.length - loud} with nothing to say; lessons ${sum('lessons')}; decisions ${sum('decisions')}, moved ${sum('moved')}${waiting}`
  ];
};

export const run = async (
  argv,
  {
    env = process.env,
    cwd = process.cwd(),
    out = line => console.log(line),
    now = () => new Date()
  } = {}
) => {
  if (asksHelp(argv)) {
    out(USAGE);
    return;
  }
  const {command, opts} = commandOf(argv, COMMANDS, USAGE);
  const [target] = opts._;
  if (command !== 'all' && !target) throw new TypeError(USAGE);
  if (command === 'archive-stack' && !opts.file) throw new TypeError(USAGE);
  const conn = keyedConnection(env);
  const api = async (method, path, body) => {
    const answer = await request(conn, path, {method, body, env});
    if (answer === null) throw new Error(`no answer on ${method} ${path}`);
    if (answer.status >= 300) {
      throw new Error(`${answer.status} on ${method} ${path}: ${answer.text.slice(0, 300)}`);
    }
    return jsonOf(answer.text);
  };
  const text = async path => {
    const answer = await request(conn, path, {method: 'GET', env});
    if (answer === null) throw new Error(`no answer on GET ${path}`);
    if (answer.status === 404) return '';
    if (answer.status >= 300) {
      throw new Error(`${answer.status} on GET ${path}: ${answer.text.slice(0, 300)}`);
    }
    return answer.text;
  };
  const holder = holderOf(sessionOf(env) || 'manual');
  const ask = (path, o = {}) => request(conn, path, {...o, env});
  if (command === 'plan' || command === 'archive-stack') {
    await namedProject(conn, target, {top: topOf(cwd), ask, env});
  }
  if (command === 'archive-stack') {
    const {title, summary, body} = logOf(readFileSync(opts.file, 'utf8'));
    const done = await archiveStack({
      api,
      text,
      project: target,
      day: localDay(now()),
      view: {title, summary, body}
    });
    for (const {from, to} of done.moved) out(`archived: ${from} → ${to}`);
    out(`written: ${done.written}`);
    return;
  }
  if (command === 'all') {
    const allowance = allowanceOf(await api('GET', '/system/status'));
    if (allowance !== null && allowance.low.length > 0) {
      out(`allowance: ${lowLine(allowance)}; the retirement waits for it to refill`);
      return;
    }
    const own = await ownAt(conn, cwd, ask, env);
    const room = roomOf(allowance);
    const rows = await retireAll({api, text, holder, today: localDay(now()), now, own, room});
    if (opts.out) writeFileSync(opts.out, JSON.stringify(rows, null, 2) + '\n');
    for (const line of retirementLines(rows)) out(line);
    if (rows.some(row => 'error' in row || row.failed.length > 0)) process.exitCode = 1;
    return;
  }
  if (command === 'plan') {
    const agents = opts.agents ? readFileSync(opts.agents, 'utf8') : '';
    const today = localDay(now());
    const plan = planOf(await gather({api, text, project: target, today, agents}));
    const json = JSON.stringify(plan, null, 2) + '\n';
    if (opts.out) writeFileSync(opts.out, json);
    else out(json.trimEnd());
    const {lessons, decisions, use, stack} = plan;
    out(
      `${plan.project}: ${plan.first ? 'first pass' : 'a later pass'}, ${plan.activeDays} active days; lessons ${lessons.total}, stale ${lessons.stale.length}, due ${lessons.due.length}; decisions ${decisions.total}, to archive ${decisions.archive.length}, kept ${decisions.kept.length}, due ${decisions.due.length}; wraps ${use.wraps}, marking a lesson used ${use.marking}${stack.log ? `; the stack reads as a log, ${stack.dated} dated entries` : ''}`
    );
    return;
  }
  const plan = JSON.parse(readFileSync(target, 'utf8'));
  const decisions = opts.decisions === true;
  const room = decisions ? roomOf(allowanceOf(await api('GET', '/system/status'))) : 0;
  const report = await apply({api, plan, holder, now: now(), decisions, room});
  out(`marks: ${report.marks}`);
  out(`moved: ${report.moved.length} of ${plan.decisions.archive.length}, held ${report.held}`);
  for (const failure of report.failed) out(`not moved: ${failure.from}: ${failure.error}`);
  if (report.failed.length) process.exitCode = 1;
};

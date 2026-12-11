// The data model's retirement for one project (`skills/wrap/references/data-model.md`): which of
// its lessons go stale or come due, and which of its decisions leave the working set, read from its
// notes, its marks, and its session records. The plan is pure; `gather` reads what it needs and
// `apply` takes the mechanical steps, leaving every judgment to an agent.

import {readFileSync, writeFileSync} from 'node:fs';
import {allowanceOf, lowLine} from './allowance.mjs';
import {FRAME_FILES, NO_KEY, argsOf, connectionOf, holderOf, sessionOf} from './common.mjs';
import {jsonOf, request} from './http.mjs';
import {logOf} from './wrap.mjs';

export const STALE_DAYS = 180;
export const ARCHIVE_DAYS = 90;
export const SPREAD_DAYS = 90;
export const DECISION_DAYS = 30;
// A stack with this many dated entries reads as a log, for its project's agent to judge.
export const STACK_DATED = 5;

const DATE = /\b(\d{4}-\d{2}-\d{2})\b/;
const STAMP = /^\d{4}-\d{2}-\d{2}/;
const DAY_MS = 86400000;

const bodyOf = text => {
  const doc = String(text);
  if (!doc.startsWith('---\n') && !doc.startsWith('---\r\n')) return doc;
  const end = doc.search(/\r?\n---\r?\n/);
  return end < 0 ? doc : doc.slice(end).replace(/^\r?\n---\r?\n/, '');
};

const BULLET = /^[-*] (\S.*)$/;
const OPENING = 100;

// A bullet lesson's key: its words up to its first sentence's end, at most OPENING characters.
const openingOf = text => {
  const stop = text.search(/\.(\s|$)/);
  return (stop < 0 ? text : text.slice(0, stop + 1)).slice(0, OPENING).trimEnd();
};

/**
 * A note's lessons outside code fences, with the day each names: its `## ` sections, or, in a note
 * of at most one heading that has top-level bullets (a subject's piece), each such bullet, keyed
 * `- ` and its opening, its indented lines its own.
 */
export const lessonsOf = (note, text) => {
  const sections = [];
  const bullets = [];
  let fenced = false;
  for (const line of bodyOf(text).split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    if (line.startsWith('## ')) {
      const heading = line.trimEnd();
      sections.push({note, heading, dated: DATE.exec(heading)?.[1] ?? null});
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet !== null) bullets.push({heading: `- ${openingOf(bullet[1])}`, text: bullet[1]});
    else if (bullets.length && /^\s+\S/.test(line)) bullets.at(-1).text += ` ${line.trim()}`;
  }
  if (sections.length > 1 || !bullets.length) return sections;
  return bullets.map(({heading, text}) => ({note, heading, dated: DATE.exec(text)?.[1] ?? null}));
};

/** The JSON objects of month files' lines; a line that is no object is left out. */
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

/** A stack's shape: its notes, bytes, and dated entries, and whether it reads as a log. */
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

/** The decision numbers the texts cite, each a `D` and its digits. */
export const citedOf = texts =>
  new Set(texts.flatMap(text => String(text).match(/\bD\d+\b/g) ?? []));

/** A decision note's number, a `D` and the digits its file name starts with, or null. */
export const decisionNumber = path => {
  const found = /(?:^|\/)d(\d+)-[^/]*\.md$/.exec(path);
  return found === null ? null : `D${Number(found[1])}`;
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

/**
 * What retirement does now. `lessons` as `lessonsOf` gives them; `decisions` as {path, created,
 * inbound}, `inbound` the live notes that link to it, or null when not read; `marks` and `sessions`
 * the month files' lines; `cited` the decision numbers the project's current views name; `today` a
 * day. `use` counts the wraps since the start and those that marked a lesson used, since a lesson
 * no wrap marks looks unused however much it is relied on.
 */
export const planOf = ({project, today, lessons, decisions, marks, sessions, cited, stack}) => {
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
  const used = latest(marks, 'used');
  const staled = latest(marks, 'stale');
  // A bullet's mark names its opening words, as many as the wrap wrote, so it matches by prefix.
  const bulletUses = marks.filter(
    mark => mark.kind === 'used' && String(mark.heading).startsWith('- ')
  );
  const usedOf = (note, heading) => {
    if (!heading.startsWith('- ')) return used.get(keyOf(note, heading)) ?? null;
    let day = null;
    for (const mark of bulletUses) {
      if (mark.note !== note || (day !== null && !(mark.day > day))) continue;
      if (heading.startsWith(mark.heading) || mark.heading.startsWith(heading)) day = mark.day;
    }
    return day;
  };

  const stale = [];
  const due = [];
  for (const {note, heading, dated} of lessons) {
    const key = keyOf(note, heading);
    const mark = usedOf(note, heading);
    const clock = [dated, mark].filter(Boolean).sort().at(-1) ?? begin;
    const offset = dated === null && mark === null ? spreadOf(key) : 0;
    const since = staled.get(key) ?? null;
    if (since !== null && since >= clock) {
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
  for (const {path, created, inbound} of decisions) {
    const shipped = implemented.get(path);
    if (shipped !== undefined) {
      if (shipped <= cutoff) decided.push({path, implemented: shipped});
      continue;
    }
    if (backfilled || !(String(created).slice(0, 10) <= cutoff)) continue;
    const number = decisionNumber(path);
    const by = number !== null && cited.has(number) ? 'cited' : inbound?.length ? 'linked' : null;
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
    decisions: {total: decisions.length, archive, kept, due: decided},
    stack: stackOf(stack)
  };
};

/** Where a retired decision goes: the project's `archive/decisions/`, under its own name. */
export const archivePath = (project, path) =>
  `projects/${project}/archive/decisions/${path.slice(path.lastIndexOf('/') + 1)}`;

// A month-file folder's months, every one the folder holds, in order: a quiet stretch with no file
// hides none, however old, so a project's start and each lesson's last mark are always read.
const MONTH_FILE = /\/\d{4}-\d{2}\.jsonl$/;
const monthTexts = async (api, text, folder) => {
  const {items = []} = await api('GET', `/data?prefix=${encodeURIComponent(`${folder}/`)}`);
  const paths = items
    .map(item => item.path)
    .filter(path => path.slice(folder.length + 1).indexOf('/') < 0 && MONTH_FILE.test(path))
    .sort();
  return Promise.all(paths.map(path => text(`/data/${path}`)));
};

// The notes directly in a folder, never its `_about.md` or a subfolder's.
const piecesIn = async (api, folder) => {
  const prefix = `${folder}/`;
  const rows = [];
  for (let offset = 0; ;) {
    const page = await api(
      'GET',
      `/sections?filePrefix=${encodeURIComponent(prefix)}&limit=100&offset=${offset}&fields=-body&sort=created`
    );
    if (!page?.items?.length) return rows;
    for (const row of page.items) {
      const name = row.filePath.slice(prefix.length);
      if (!name.includes('/') && name !== '_about.md') rows.push(row);
    }
    offset += page.items.length;
    if (offset >= page.total) return rows;
  }
};

/**
 * Reads what `planOf` needs through `api(method, path, body)`, which answers JSON and throws
 * `<status> on <method> <path>` past 299, and `text(path)`, which answers a note or a month file as
 * it is stored, '' for one not there, since a month of one line would read as JSON. `agents` is the
 * text of the project's `AGENTS.md` when the run has it, else ''. `links` asks the backlinks of
 * the decisions the one-time move would take; a run that moves none leaves it false.
 */
export const gather = async ({api, text, project, today, agents = '', links = true}) => {
  const base = `projects/${project}`;
  const pieces = await piecesIn(api, `${base}/learnings`);
  const notes = pieces.length ? pieces.map(row => row.filePath) : [`${base}/learnings.md`];
  const lessons = (
    await Promise.all(notes.map(async note => lessonsOf(note, await text(`/notes/${note}`))))
  ).flat();
  const rows = (await piecesIn(api, `${base}/decisions`)).filter(
    row => !FRAME_FILES.has(row.filePath.slice(row.filePath.lastIndexOf('/') + 1))
  );
  const stackPieces = await piecesIn(api, `${base}/stack`);
  const stackNotes = stackPieces.length
    ? stackPieces.map(row => row.filePath)
    : [`${base}/stack.md`];
  const stackTexts = await Promise.all(stackNotes.map(note => text(`/notes/${note}`)));
  const stack = {
    notes: stackNotes.filter((_, i) => stackTexts[i]),
    text: stackTexts.join('\n')
  };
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
  const [markTexts, sessionTexts] = await Promise.all([
    monthTexts(api, text, `${base}/data/notes/marks`),
    monthTexts(api, text, `${base}/data/sessions`)
  ]);
  const marks = linesOf(markTexts);
  const sessions = linesOf(sessionTexts);
  const plans = await piecesIn(api, `${base}/plans`);
  const views = await Promise.all([
    text(`/notes/${base}/feedback.md`),
    ...plans.map(row => text(`/notes/${row.filePath}`))
  ]);
  const cited = citedOf([...views, agents]);
  const backfilled = marks.some(mark => mark.kind === 'backfill');
  const cutoff = daysBefore(today, DECISION_DAYS);
  const decisions = await Promise.all(
    rows.map(async row => {
      const number = decisionNumber(row.filePath);
      const asked =
        links &&
        !backfilled &&
        String(row.created).slice(0, 10) <= cutoff &&
        !cited.has(number ?? '');
      const inbound = asked ? await liveLinks(api, row.recordId) : null;
      return {path: row.filePath, created: row.created, inbound};
    })
  );
  return {project, today, lessons, decisions, marks, sessions, cited, stack};
};

// The notes outside any archive that link to a record.
const liveLinks = async (api, id) => {
  const page = await api('GET', `/sections/${id}/backlinks?limit=100`);
  return (page?.items ?? [])
    .map(item => item.fromRecord?.filePath)
    .filter(path => typeof path === 'string' && !`/${path}`.includes('/archive/'));
};

/**
 * The mechanical steps of `plan`: on the first pass the project's start mark, then a `stale` mark
 * for each lesson past its first window, and, with `decisions`, each existing decision's move under
 * a `backfill` mark. Without it the moves are held, as they are until search can rank the archive
 * with live notes. A failed move is reported and the rest go on; the report says what was done.
 */
export const apply = async ({api, plan, holder, now = new Date(), decisions = false}) => {
  const at = now.toISOString().slice(0, 19) + 'Z';
  const day = plan.today;
  const backfill = decisions && !plan.backfilled;
  const marks = [
    ...(plan.first ? [{kind: 'start', day, at, holder}] : []),
    ...(backfill ? [{kind: 'backfill', day, at, holder}] : []),
    ...plan.lessons.stale.map(({note, heading}) => ({
      kind: 'stale',
      note,
      heading,
      day,
      at,
      holder
    }))
  ];
  const moves = decisions ? plan.decisions.archive : [];
  const report = {
    marks: 0,
    moved: [],
    failed: [],
    held: plan.decisions.archive.length - moves.length
  };
  if (marks.length) {
    const path = `/data/projects/${plan.project}/data/notes/marks/${at.slice(0, 7)}.jsonl`;
    await api('POST', path, marks.map(mark => JSON.stringify(mark) + '\n').join(''));
    report.marks = marks.length;
  }
  for (const {path, to} of moves) {
    try {
      await api('POST', `/notes/move`, {from: path, to});
      report.moved.push({from: path, to});
    } catch (error) {
      report.failed.push({from: path, to, error: error.message});
    }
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

/**
 * A stack kept as a log, retired once: its note, or every file of its split folder, moved whole to
 * the project's `archive/stack-<day>/`, each keeping its record and history, then the current view
 * written at `stack.md`. `view` is {title, summary, body}, the view an agent wrote.
 */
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

// The account's sweep lease: a retirement pass runs as a sweep does, one at a time.
const SWEEP_LEASE = 'sweep:account';
const SWEEP_LEASE_S = 3600;
const POOL = 4;

const localDay = date =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n, i) => String(n).padStart(i === 0 ? 4 : 2, '0'))
    .join('-');

/**
 * Every project's mechanical pass under the account's sweep lease: its plan, its marks, and its
 * decisions' moves held. Answers a row a project with lessons or decisions, in name order.
 */
export const retireAll = async ({api, text, holder, today, now = () => new Date()}) => {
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
    let next = 0;
    const worker = async () => {
      while (next < names.length) {
        const project = names[next++];
        try {
          const read = await gather({api, text, project, today, links: false});
          if (!read.lessons.length && !read.decisions.length && !read.stack.notes.length) continue;
          const plan = planOf(read);
          const report = await apply({api, plan, holder, now: now()});
          rows.push({
            project,
            first: plan.first,
            activeDays: plan.activeDays,
            lessons: plan.lessons.total,
            stale: plan.lessons.stale.length,
            due: plan.lessons.due.length,
            decisions: plan.decisions.total,
            held: report.held,
            use: plan.use,
            stack: plan.stack.dated,
            stackLog: plan.stack.log,
            marks: report.marks
          });
        } catch (error) {
          rows.push({project, error: error.message});
        }
      }
    };
    await Promise.all(Array.from({length: POOL}, worker));
    return rows.sort((a, b) => (a.project < b.project ? -1 : a.project > b.project ? 1 : 0));
  } finally {
    await api('POST', '/leases/release', {resource: SWEEP_LEASE, holder, claimToken: token}).catch(
      () => null
    );
  }
};

const rowLine = row =>
  row.error
    ? `${row.project}: not read: ${row.error}`
    : `${row.project}: ${row.first ? 'first pass' : 'a later pass'}, ${row.activeDays} active days; lessons ${row.lessons}, stale ${row.stale}, due ${row.due}; decisions ${row.decisions}, moves held ${row.held}; wraps ${row.use.wraps}, marking a lesson used ${row.use.marking}; marks written ${row.marks}${row.stackLog ? `; the stack reads as a log, ${row.stack} dated entries` : ''}`;

/** The command line: `all` runs every project's pass; `plan` writes one plan; `apply` takes its steps. */
export const run = async (
  argv,
  {env = process.env, out = line => console.log(line), now = () => new Date()} = {}
) => {
  const opts = argsOf(argv, ['decisions']);
  const [command, target] = opts._;
  if (
    !['all', 'plan', 'apply', 'archive-stack'].includes(command) ||
    (command !== 'all' && !target)
  ) {
    throw new TypeError(USAGE);
  }
  if (command === 'archive-stack' && !opts.file) throw new TypeError(USAGE);
  const conn = connectionOf(env);
  if (conn === null) throw new Error(NO_KEY);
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
    const rows = await retireAll({api, text, holder, today: localDay(now()), now});
    if (opts.out) writeFileSync(opts.out, JSON.stringify(rows, null, 2) + '\n');
    for (const row of rows) out(rowLine(row));
    const failed = rows.filter(row => row.error).length;
    out(`projects: ${rows.length - failed} passed, ${failed} not read`);
    if (failed) process.exitCode = 1;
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
  const report = await apply({api, plan, holder, now: now(), decisions: opts.decisions === true});
  out(`marks: ${report.marks}`);
  out(`moved: ${report.moved.length} of ${plan.decisions.archive.length}, held ${report.held}`);
  for (const failure of report.failed) out(`not moved: ${failure.from}: ${failure.error}`);
  if (report.failed.length) process.exitCode = 1;
};

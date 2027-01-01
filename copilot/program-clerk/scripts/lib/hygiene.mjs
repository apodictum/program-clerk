// It reports and never fixes.

import {allowanceOf, lowLine} from './allowance.mjs';
import {argsOf, asksHelp} from './args.mjs';
import {keyedConnection, request} from './http.mjs';
import {everyPage, pool} from './pool.mjs';
import {SECTIONS} from './queue.mjs';
import {editDistance} from './tag-distance.mjs';
import {linksIn} from './wikilinks.mjs';

export const CATEGORIES = [
  'frontmatter',
  'body',
  'wikilinks',
  'density',
  'currency',
  'duplicates',
  'queue'
];

export const USAGE = `usage: lint.mjs [--quiet] [--category=a,b] [--max=N] [--no-fetch]
  --quiet     one \`category<TAB>path<TAB>detail\` line a finding, none left out
  --max=N     the findings the full report shows per category
  --no-fetch  no read of a sparse note's whole text, so its \`related:\` links go uncounted
categories: ${CATEGORIES.join(', ')}`;

// The first three are the server's own, whose scan lists the notes that /sweep settles.
export const RETENTION_DAYS = {log: 90, query: 180, fleeting: 30, project: 180, permanent: 365};
export const TOPIC_MIN_LINKS = 2;
export const FETCH_CAP = 300;
export const COLLAPSE_MIN_LINE = 400;
export const COLLAPSE_MIN_MARKS = 2;
export const FOLDER_MAX_DISTANCE = 1;
export const TITLE_MAX_DISTANCE = 2;
export const DEFAULT_MAX = 40;

const REQUIRED_FM = ['title', 'type', 'status', 'created', 'updated'];
const TYPE_EXEMPT = new Set(['_index.md', '_about.md']);
// A project's running files stay empty until there is something to record, so an empty one is no
// stub.
const RUNNING_FILES = new Set([
  'decisions.md',
  'learnings.md',
  'stack.md',
  'queue.md',
  'queue-archive.md',
  'feedback.md'
]);
const DENSITY_SKIP_STATUS = new Set(['archived', 'archive', 'done']);
const TITLE_DUP_SKIP = new Set(['log', 'state', 'queue-item', 'index', 'meta']);
const ARCHIVE_RE = /(^|\/)archive\//;
const ACTIONS = {
  log: 'removed by /sweep (expire-logs)',
  query: 'archived by /sweep',
  fleeting: 'ingest or retire',
  project: 'verify still current',
  permanent: 'verify still current'
};
const PAGE = 100;
const QUERY_PAGE = 500;
const DAY_MS = 86_400_000;

const LABELS = {
  frontmatter: ['FRONTMATTER', 'fm'],
  body: ['BODY', 'body'],
  wikilinks: ['WIKILINKS', 'links'],
  density: ['DENSITY', 'density'],
  currency: ['CURRENCY', 'currency'],
  duplicates: ['DUPLICATES', 'dups'],
  queue: ['QUEUE', 'queue']
};

export const optionsOf = argv => {
  const {
    category = '',
    max = String(DEFAULT_MAX),
    quiet = false,
    noFetch = false
  } = argsOf(argv, {values: ['category', 'max'], flags: ['quiet', 'no-fetch'], usage: USAGE});
  if (!/^\d+$/.test(max)) throw new TypeError(`--max takes a whole number\n${USAGE}`);
  const names = category
    .split(',')
    .map(name => name.trim())
    .filter(Boolean);
  for (const name of names) {
    if (!CATEGORIES.includes(name)) {
      throw new TypeError(`unknown --category '${name}' (known: ${CATEGORIES.join(', ')})`);
    }
  }
  return {quiet, noFetch, max: Number(max), categories: names.length ? names : CATEGORIES};
};

// --- the queue's completion markers

// Shouted anywhere in a title, plain only beside a date, so "fixed the flaky test" stays open. A
// plain marker before the word it modifies is an adjective ("a closed enum"), while a connector may
// follow one ("published to npm"). Bodies narrate partial progress, so titles alone are read.
const SHOUTED_RE = /\b(?:SHIPPED|DONE|COMPLETED?|CLOSED|FIXED|PUBLISHED)\b/;
const PLAIN =
  '\\b(?:shipped|done|completed|fixed|closed|published)\\b(?![\\s-]+(?:(?!(?:on|in|to)\\b)[a-z]|[−+]\\d|\\d+-[a-z]))';
const DATE = '\\d{4}-\\d{2}-\\d{2}';
const DATED_RE = new RegExp(`${PLAIN}[^\\n]{0,24}?${DATE}|${DATE}[^\\n]{0,24}?${PLAIN}`, 'i');

const withoutCode = text => text.replace(/`[^`\n]*`/g, m => ' '.repeat(m.length));

export const completionMarker = title => {
  const text = withoutCode(title);
  const m = SHOUTED_RE.exec(text) ?? DATED_RE.exec(text);
  return m ? m[0] : null;
};

const short = text => (text.length > 72 ? `${text.slice(0, 69)}…` : text);

export const markerFindings = titles =>
  titles.flatMap(title => {
    const marker = completionMarker(title);
    return marker === null
      ? []
      : [`"${short(title)}": completion marker '${marker}' on an open item; archive it`];
  });

// --- links

const ASSET_EXT = /\.(png|jpe?g|gif|svg|webp|pdf|mp4|mov|webm|ico|zip)$/i;
const norm = path => path.replace(/\.md$/i, '');
const baseOf = path => path.slice(path.lastIndexOf('/') + 1);

/** The notes a text links to, without `.md`, a heading, an alias, or an asset. */
export const linkTargets = text => {
  if (!text) return [];
  const out = [];
  for (const link of linksIn(text)) {
    const target = link.split('#')[0].trim();
    if (target.length > 200 || ASSET_EXT.test(target)) continue;
    out.push(norm(target.replace(/^\/+/, '')));
  }
  return out;
};

// By path when the link has a folder, else by base name, over every note, the archived among them,
// and every data file.
export const linkIndex = (all, dataPaths = []) => {
  const paths = new Set();
  const byBase = new Map();
  for (const r of all) {
    const path = norm(r.filePath);
    paths.add(path);
    const base = baseOf(path);
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(path);
  }
  // A data file, and each folder above it up to the project's `data`, opens as a page.
  const data = new Set();
  for (const path of dataPaths) {
    data.add(path);
    const parts = path.split('/');
    for (let i = 3, n = parts.length; i < n; ++i) data.add(parts.slice(0, i).join('/'));
  }
  const inbound = new Map();
  for (const r of all) {
    const from = norm(r.filePath);
    for (const target of new Set(linkTargets(r.body))) {
      const found = target.includes('/')
        ? paths.has(target)
          ? [target]
          : []
        : (byBase.get(target) ?? []);
      for (const to of found) if (to !== from) inbound.set(to, (inbound.get(to) ?? 0) + 1);
    }
  }
  return {
    resolves: target =>
      target.includes('/')
        ? paths.has(target) || data.has(target.replace(/\/+$/, ''))
        : byBase.has(target),
    inboundOf: r => inbound.get(norm(r.filePath)) ?? 0
  };
};

// --- bodies

// A save that lost newlines leaves each block boundary as a missing space. A long line proves
// nothing alone, since a one-paragraph note is one line, so a line counts only with marks.
const GLUE_RES = [
  // An opener before the run is a quoted section reference: prose.
  /[\w.!?,;)]#{1,6} +\S/g, // a heading: `project## README`
  /[^\s`]```/g, // a fence: `an example:```js`
  // A real word or a one-letter one, or `unicode-X.X.X` and `Node.JS` would count.
  /[.!?][")'\]]?(?:[A-Z][a-z]|[IA] )/g, // a paragraph: `true.I cannot`
  /[.!?:)"']- +\S/g // a list item: `people. And:- Some`; `*` would meet `*emphasis*`
];

const stripCode = text => text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');

export const glueMarks = line => {
  const text = stripCode(line);
  return GLUE_RES.reduce((n, re) => n + (text.match(re) ?? []).length, 0);
};

// --- dates and distances

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const parseDate = text => {
  if (typeof text !== 'string' || !text) return null;
  const date = new Date(DATE_RE.test(text) ? `${text}T00:00:00Z` : text);
  return Number.isNaN(date.getTime()) ? null : date;
};

// The pairs of `texts` at most `max` edits apart, in order, as `[i, j, distance]`. Cut one of the two into
// `max + 1` parts, and the other holds a part whole, at most `max` places off, so only texts that share one
// are compared. Li, Deng, Wang, and Feng, "Pass-Join", PVLDB 5(3), 2011.
const nearPairs = (texts, max) => {
  const holders = new Map();
  const partsOf = length =>
    Array.from({length: max + 1}, (_, part) => [
      Math.floor((length * part) / (max + 1)),
      Math.floor((length * (part + 1)) / (max + 1))
    ]);
  const keyOf = (length, part, text) => [length, part, text].join('\t');
  const pairs = [];
  for (const [j, text] of texts.entries()) {
    const near = new Set();
    for (let length = Math.max(0, text.length - max); length <= text.length + max; ++length)
      for (const [part, [from, to]] of partsOf(length).entries())
        for (let at = Math.max(0, from - max); at <= from + max; ++at)
          for (const i of holders.get(keyOf(length, part, text.slice(at, at + to - from))) ?? [])
            near.add(i);
    for (const i of near) {
      const distance = editDistance(texts[i], text, max);
      if (distance <= max) pairs.push([i, j, distance]);
    }
    for (const [part, [from, to]] of partsOf(text.length).entries()) {
      const key = keyOf(text.length, part, text.slice(from, to));
      if (!holders.has(key)) holders.set(key, []);
      holders.get(key).push(j);
    }
  }
  return pairs.sort(([a, b], [c, d]) => a - c || b - d);
};

// --- the checks; each takes the active notes, the archived set aside

export const frontmatterFindings = active => {
  const found = [];
  for (const r of active) {
    // The baseline, kept by its own command.
    if (r.type === 'state') continue;
    const base = baseOf(r.filePath);
    const missing = REQUIRED_FM.filter(
      key => !(key === 'type' && TYPE_EXEMPT.has(base)) && (r[key] ?? '') === ''
    );
    const problems = [];
    if (missing.length) problems.push(`missing ${missing.join(',')}`);
    const created = parseDate(r.created);
    const updated = parseDate(r.updated);
    if (r.created && !created) problems.push(`unparseable created '${r.created}'`);
    if (r.updated && !updated) problems.push(`unparseable updated '${r.updated}'`);
    if (created && updated && created.getTime() > updated.getTime())
      problems.push(`created > updated (${r.created} > ${r.updated})`);
    if (problems.length) found.push({path: r.filePath, detail: problems.join('; ')});
  }
  return found;
};

export const bodyFindings = active => {
  const found = [];
  for (const r of active) {
    if (r.type === 'state') continue;
    if (r.type === 'project' && RUNNING_FILES.has(baseOf(r.filePath))) continue;
    // A body never written reads back as the text `null`.
    const body = String(r.body ?? '').trim();
    if (body === '' || body === 'null') {
      found.push({path: r.filePath, detail: 'empty body (no content written)'});
      continue;
    }
    for (const line of body.split(/\r?\n/)) {
      if (line.length < COLLAPSE_MIN_LINE) continue;
      const marks = glueMarks(line);
      if (marks < COLLAPSE_MIN_MARKS) continue;
      found.push({
        path: r.filePath,
        detail: `collapsed line: ${line.length} chars, ${marks} glued block boundaries (newlines lost on save)`
      });
      break;
    }
  }
  return found;
};

export const wikilinkFindings = (active, {resolves}) =>
  active.flatMap(r => {
    const broken = [...new Set(linkTargets(r.body))].filter(target => !resolves(target));
    return broken.length
      ? [{path: r.filePath, detail: broken.map(target => `[[${target}]]`).join(', ')}]
      : [];
  });

/**
 * `linkCountOf(path)` counts a note's links in its whole text, `related:` included, or is null where it reads
 * none. A note it fails to read is a finding that says so.
 */
export const densityFindings = async (active, {inboundOf}, linkCountOf = async () => null) => {
  const sparse = active.flatMap(r => {
    if (DENSITY_SKIP_STATUS.has(r.status)) return [];
    const bodyOut = new Set(linkTargets(r.body)).size;
    const isSparse =
      r.type === 'permanent'
        ? bodyOut < TOPIC_MIN_LINKS
        : r.type === 'project' && bodyOut === 0 && inboundOf(r) === 0;
    return isSparse ? [{path: r.filePath, type: r.type, bodyOut}] : [];
  });
  const found = await pool(
    sparse.map(({path, type, bodyOut}) => async () => {
      let total;
      try {
        total = (await linkCountOf(path)) ?? bodyOut;
      } catch (error) {
        return [{path, detail: `links not counted: ${error.message}`}];
      }
      if (type === 'project')
        return total === 0 ? [{path, detail: 'project: isolated (0 outbound, 0 inbound)'}] : [];
      if (total >= TOPIC_MIN_LINKS) return [];
      const links = `${total} outbound wikilink${total === 1 ? '' : 's'}`;
      return [{path, detail: `topic: ${links} (< ${TOPIC_MIN_LINKS})`}];
    })
  );
  return found.flat();
};

export const currencyFindings = (active, {inboundOf}, now = new Date()) => {
  const found = [];
  for (const r of active) {
    const limit = RETENTION_DAYS[r.type];
    if (!limit) continue;
    const updated = parseDate(r.updated);
    if (!updated) continue;
    const age = Math.floor((now.getTime() - updated.getTime()) / DAY_MS);
    if (age <= limit) continue;
    // A query stays while a note links to it.
    if (r.type === 'query' && inboundOf(r) > 0) continue;
    found.push({
      path: r.filePath,
      detail: `${r.type}: updated ${r.updated} (${age}d > ${limit}d) — ${ACTIONS[r.type]}`
    });
  }
  return found;
};

export const duplicateFindings = (all, active) => {
  const found = [];
  const folders = new Set();
  for (const r of all) {
    const parts = r.filePath.split('/');
    if (parts[0] === 'projects' && parts.length > 2) folders.add(parts[1]);
  }
  // Case and separators set aside, so two spellings of one name meet while siblings sharing a
  // prefix stay apart.
  const squeezed = name => name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const names = [...folders].sort();
  for (const [i, j, distance] of nearPairs(names.map(squeezed), FOLDER_MAX_DISTANCE))
    found.push({
      path: `projects/{${names[i]},${names[j]}}`,
      detail: `near-identical folder names (lev ${distance} ignoring case/separators)`
    });

  const byDir = new Map();
  for (const r of active) {
    // A dated title is a series in time, never a pair to merge.
    if (!r.title || TITLE_DUP_SKIP.has(r.type) || /\d{4}-\d{2}-\d{2}/.test(r.title)) continue;
    const dir = r.filePath.split('/').slice(0, -1).join('/') || '.';
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(r.title);
  }
  for (const [path, titles] of byDir)
    for (const [i, j] of nearPairs(
      titles.map(title => title.toLowerCase().trim()),
      TITLE_MAX_DISTANCE
    ))
      found.push({path, detail: `near-duplicate titles: "${titles[i]}" ~ "${titles[j]}"`});
  return found;
};

const QUEUE_NOTE_RE = /^projects\/[^/]+\/queue\.md$/;
const ABOUT_RE = /^(projects\/[^/]+\/queue)\/_about\.md$/;
const SPECIAL_RE = /\/_(?:about|lead)\.md$/;

// `notesOf(folder)` resolves to the folder's notes with their frontmatter.
export const queueFindings = async (active, notesOf) => {
  const findingsOf = async ({filePath: path}) => {
    if (QUEUE_NOTE_RE.test(path))
      return [
        {path, detail: 'a real queue.md: the queue commands and the session brief do not read it'}
      ];
    const found = [];
    for (const n of await notesOf(ABOUT_RE.exec(path)[1])) {
      if (SPECIAL_RE.test(n.path)) continue;
      const fm = n.frontmatter ?? {};
      if (!SECTIONS.includes(fm.section))
        found.push({
          path: n.path,
          detail: `section "${fm.section ?? ''}" is none of ${SECTIONS.join(', ')}`
        });
      if (fm.type !== 'queue-item')
        found.push({path: n.path, detail: `type "${fm.type ?? ''}" is not queue-item`});
      for (const detail of markerFindings([String(fm.title ?? '')]))
        found.push({path: n.path, detail});
    }
    return found;
  };
  const queues = active.filter(r => QUEUE_NOTE_RE.test(r.filePath) || ABOUT_RE.test(r.filePath));
  return (await pool(queues.map(r => () => findingsOf(r)))).flat();
};

// --- the run

const pathOf = path => path.split('/').map(encodeURIComponent).join('/');

export const run = async (
  argv,
  {env = process.env, out = text => console.log(text), now = () => new Date()} = {}
) => {
  if (asksHelp(argv)) {
    out(USAGE);
    return 0;
  }
  const opts = optionsOf(argv);
  const conn = keyedConnection(env);

  const api = async (path, init = {}) => {
    const answer = await request(conn, path, {...init, env});
    if (answer === null) throw new Error(`failed to load ${path}: no answer`);
    if (answer.status < 200 || answer.status > 299)
      throw new Error(`failed to load ${path}: ${answer.status} ${answer.text.slice(0, 200)}`);
    return answer.text;
  };
  const allowance = allowanceOf(JSON.parse(await api('/system/status')));
  if (allowance?.low.length) throw new Error(`Not now: ${lowLine(allowance)}. Run it again later.`);

  const all = await everyPage(
    // By path, which an edit made meanwhile leaves in place: by its time, a note could come twice.
    async (offset, limit) =>
      JSON.parse(await api(`/sections?sort=filePath&order=asc&limit=${limit}&offset=${offset}`)),
    PAGE
  );
  // An archived note links on as history, so it resolves, and has no findings of its own.
  const active = all.filter(r => !ARCHIVE_RE.test(r.filePath));
  const want = name => opts.categories.includes(name);

  let dataPaths = [];
  if (want('wikilinks')) {
    try {
      const list = JSON.parse(await api('/data?prefix=projects/'));
      dataPaths = (list.items ?? []).map(item => item.path);
    } catch {
      // an account without data files answers no list, and no link resolves to one
    }
  }
  const index = linkIndex(all, dataPaths);

  const cap = opts.noFetch ? 0 : FETCH_CAP;
  let fetches = 0;
  let capped = false;
  const linkCountOf = async path => {
    if (fetches >= cap) {
      capped = true;
      return null;
    }
    ++fetches;
    return new Set(linkTargets(await api(`/notes/${pathOf(path)}`))).size;
  };
  const notesOf = folder =>
    everyPage(
      async (offset, limit) =>
        JSON.parse(await api('/notes/query', {method: 'POST', body: {folder, limit, offset}})),
      QUERY_PAGE
    );

  const lists = {};
  if (want('frontmatter')) lists.frontmatter = frontmatterFindings(active);
  if (want('body')) lists.body = bodyFindings(active);
  if (want('wikilinks')) lists.wikilinks = wikilinkFindings(active, index);
  if (want('density')) lists.density = await densityFindings(active, index, linkCountOf);
  if (want('currency')) lists.currency = currencyFindings(active, index, now());
  if (want('duplicates')) lists.duplicates = duplicateFindings(all, active);
  if (want('queue')) lists.queue = await queueFindings(active, notesOf);

  const selected = CATEGORIES.filter(want);
  const total = selected.reduce((sum, name) => sum + lists[name].length, 0);

  if (opts.quiet) {
    for (const name of selected)
      for (const f of lists[name]) out(`${name}\t${f.path}\t${f.detail}`);
    return total > 0 ? 1 : 0;
  }
  out(
    `lint — ${active.length} active notes (${all.length} total, ${all.length - active.length} archived/skipped)`
  );
  if (total === 0) out('clean — no findings.');
  else {
    for (const name of selected) {
      const list = lists[name];
      if (!list.length) continue;
      out(`\n${LABELS[name][0]} (${list.length})`);
      for (const f of list.slice(0, opts.max)) out(`  ${f.path}: ${f.detail}`);
      if (list.length > opts.max)
        out(`  (+${list.length - opts.max} more — --quiet for the full list)`);
    }
    const tally = selected.map(name => `${LABELS[name][1]}:${lists[name].length}`).join(' ');
    out(`\n${total} findings — ${tally}`);
  }
  if (capped)
    out(
      `note: density raw-fetch hit the ${cap} cap; some density flags are body-link-only (may over-flag related:-heavy notes).`
    );
  return total > 0 ? 1 : 0;
};

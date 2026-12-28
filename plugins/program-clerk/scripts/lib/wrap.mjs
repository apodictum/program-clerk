// Each write goes only after the one before it landed. The line's `at` and `holder` come from this
// machine's clock and the session's id, since the server pairs a log with its session's end by
// them.

import {readFileSync} from 'node:fs';
import {argsOf, asksHelp} from './args.mjs';
import {PROJECT, topOf} from './checkout.mjs';
import {SESSION_ID, holderOf, removeSpent, sessionOf, sessionTagOf} from './common.mjs';
import {refreshBaseline} from './drift.mjs';
import {keyedConnection, request} from './http.mjs';
import {startedAt} from './lease.mjs';
import {lessonsOf, namerOf, titleIn} from './lessons.mjs';
import {namedProject, personOf, projectAt, recordedOf} from './project.mjs';
import {slugOf} from './queue.mjs';

// The data model's marks a header line can carry: a lesson the session used, by its note and its
// heading, and a decision whose work it shipped, by its note and the commit.
const MARKS = {
  used: {form: /^(projects\/[^/\s]+\/\S+\.md) (#{1,6} \S.*|- \S.{18,})$/, second: 'heading'},
  implemented: {form: /^(projects\/[^/\s]+\/\S+\.md) ([0-9a-f]{7,40})$/, second: 'commit'}
};

const markOf = line => {
  const kind = /^(used|implemented):/.exec(line)?.[1];
  if (kind === undefined) return [];
  const {form, second} = MARKS[kind];
  const parts = form.exec(line.slice(kind.length + 1).trim());
  if (parts === null)
    throw new SyntaxError(`the ${kind} line needs a note and its ${second}: ${line}`);
  return [{kind, note: parts[1], [second]: parts[2]}];
};

/** The file the agent writes, as {title, summary, body, marks}; throws on a part missing. */
export const logOf = text => {
  const lines = text.split(/\r?\n/);
  const rule = lines.indexOf('---');
  if (rule < 0) throw new SyntaxError('the file needs a --- line between its header and the body');
  const header = lines.slice(0, rule);
  const field = name => {
    const prefix = `${name}:`;
    const line = header.find(l => l.startsWith(prefix));
    return line === undefined ? '' : line.slice(prefix.length).trim();
  };
  const log = {
    title: field('title'),
    summary: field('summary'),
    body: lines
      .slice(rule + 1)
      .join('\n')
      .trim()
  };
  for (const [name, value] of Object.entries(log)) {
    if (!value) throw new SyntaxError(`the file has no ${name}`);
  }
  return {...log, body: `${log.body}\n`, marks: header.flatMap(markOf)};
};

const landed = (answer, what) => {
  if (answer === null) throw new Error(`${what}: no answer`);
  if (answer.status >= 300)
    throw new Error(`${what}: ${answer.status} ${answer.text.slice(0, 300)}`);
};

// A mark that names no lesson renews none, and nothing would say so later. A note that could not be read,
// or whose title can't be, stops no wrap.
const checkUsed = async (marks, api) => {
  const answers = new Map();
  const lost = [];
  for (const {note, heading} of marks) {
    if (!answers.has(note)) answers.set(note, await api(`/notes/${note}`));
    const answer = answers.get(note);
    if (answer === null || (answer.status >= 300 && answer.status !== 404)) continue;
    const text = answer.status === 404 ? '' : answer.text;
    const title = titleIn(text);
    const isNamed = namerOf(lessonsOf(note, text, title))({note, heading}).length > 0;
    if (!isNamed && (title !== null || !/^title:/m.test(text))) lost.push(`  ${note} ${heading}`);
  }
  if (lost.length)
    throw new Error(
      `these used lines name no lesson, so nothing was written. Copy the lesson's "## " heading, or its bullet's first words, as its note has them, or take the line out, and run this again:\n${lost.join('\n')}`
    );
};

// The person's day names the log, as the logs written by hand do; `at` and the month stay in UTC,
// as the session's end line has them.
const localDay = date =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n, i) => String(n).padStart(i === 0 ? 4 : 2, '0'))
    .join('-');

const USAGE = `usage:
  wrap.mjs <file> [--slug SLUG] [--project NAME [--new]]
  wrap.mjs baseline   the checkout's state alone
<file> holds a \`title:\` line, a \`summary:\` line, a \`---\` line, then the log's body`;

export const run = async (
  argv,
  {
    env = process.env,
    cwd = process.cwd(),
    out = line => console.log(line),
    now = () => new Date(),
    versionsOf
  } = {}
) => {
  if (asksHelp(argv)) {
    out(USAGE);
    return;
  }
  const takes = argv[0] === 'baseline' ? {} : {values: ['slug', 'project'], flags: ['new']};
  const opts = argsOf(argv, {words: 1, ...takes, usage: USAGE});
  const [file] = opts._;
  if (!file) throw new TypeError(USAGE);
  const conn = keyedConnection(env);
  const api = (path, o = {}) => request(conn, path, {...o, env});
  if (file === 'baseline') {
    const top = topOf(cwd);
    if (!top) throw new Error('no checkout here: run this in the project checkout');
    const {name: project} = await recordedOf(conn, await projectAt(conn, top, api, env), api, env);
    const written = await refreshBaseline({api, top, project, versionsOf});
    landed(written, 'the baseline');
    out(`baseline: projects/${project}/state.md`);
    if (written.warning !== null) out(written.warning);
    return;
  }
  const session = sessionOf(env);
  if (!SESSION_ID.test(session)) {
    throw new Error(
      "no session id: run this from an agent's session (CLAUDE_CODE_SESSION_ID or ANTIGRAVITY_CONVERSATION_ID)"
    );
  }
  const top = topOf(cwd);
  const named = opts.project;
  if (named === undefined ? !top : !PROJECT.test(named)) {
    throw new Error('no project: run this in the project checkout, or name it with --project');
  }
  const found = top
    ? await projectAt(conn, top, api, env).catch(error => {
        if (named === undefined) throw error;
        return null;
      })
    : null;
  const {title, summary, body, marks} = logOf(readFileSync(file, 'utf8'));
  const own = found !== null && (named === undefined || named === found.name);
  const project = own
    ? (await recordedOf(conn, found, api, env)).name
    : await namedProject(conn, named, {
        top,
        ask: api,
        writes: true,
        fresh: opts.new === true,
        env
      });
  const byProject = Map.groupBy(marks, mark => mark.note.split('/')[1]);
  for (const name of byProject.keys()) {
    if (name !== project) await namedProject(conn, name, {top, ask: api, env});
  }
  await checkUsed(
    marks.filter(mark => mark.kind === 'used'),
    api
  );
  const date = now();
  const at = date.toISOString().slice(0, 19) + 'Z';
  const day = localDay(date);
  const sessions = `projects/${project}/data/sessions`;
  const bodyPath = `${sessions}/logs/${day}-${sessionTagOf(session)}-${slugOf(opts.slug ?? title)}.markdown`;
  const holder = holderOf(session);
  // Before the log: a run again after a later step failed repeats a mark, which says nothing new.
  for (const [name, group] of byProject) {
    const path = `projects/${name}/data/notes/marks/${at.slice(0, 7)}.jsonl`;
    const text = group.map(mark => JSON.stringify({...mark, day, at, holder}) + '\n').join('');
    landed(await api(`/data/${path}`, {method: 'POST', body: text}), 'the marks');
    out(`marks: ${path} (${group.length})`);
  }
  landed(await api(`/data/${bodyPath}`, {method: 'PUT', body}), "the log's body");
  out(`log: ${bodyPath}`);
  const started = startedAt(session, env);
  const line = {
    kind: 'log',
    at,
    ...(started ? {started} : {}),
    holder,
    ...personOf(conn, env),
    title: `${project}: ${title} (${day})`,
    summary,
    body: bodyPath
  };
  const month = `${sessions}/${at.slice(0, 7)}.jsonl`;
  landed(
    await api(`/data/${month}`, {method: 'POST', body: JSON.stringify(line) + '\n'}),
    "the log's line"
  );
  out(`line: ${month}`);
  // The file has served once its log and line landed, so the agent removes nothing, a removal a
  // harness may stop to ask about.
  try {
    removeSpent(file);
  } catch {
    // a file that can't be removed stops no baseline
  }
  if (!own) {
    out(`baseline: not written, since no checkout of ${project} is here`);
    return;
  }
  const written = await refreshBaseline({api, top, project, versionsOf});
  landed(written, 'the baseline');
  out(`baseline: projects/${project}/state.md`);
  if (written.warning !== null) out(written.warning);
};

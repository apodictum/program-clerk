// `/pc reflect`: the person's messages in pages for reader agents, then what the readers found as
// proposals, Inbox items, and counts. No quote is filed that is not in the pages.

import {mkdirSync, readdirSync, rmSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {teamRulesFor} from './account-rules.mjs';
import {modelFor} from './agents-model.mjs';
import {asksHelp, commandOf} from './args.mjs';
import {
  NO_KEY,
  cacheDir,
  connectionOf,
  fileSafe,
  pruneOlder,
  readText,
  sessionOf,
  stateDir,
  writePrivate
} from './common.mjs';
import {identityOf, remoteOf, topOf} from './checkout.mjs';
import {callerOf} from './harness.mjs';
import {appOf, jsonOf, refusalOf, request} from './http.mjs';
import {isUndecided, personOf, projectAt, questionOf, recordedOf} from './project.mjs';
import {fileItem, listItems} from './queue.mjs';
import {noteOf, placeOf, sectionsOf} from './rules-cli.mjs';
import {readerOf} from './sessions/index.mjs';
import {unreadSessions} from './turns.mjs';

export const USAGE = `usage:
  reflect.mjs start [--model=NAME]   write the person's unread messages in pages for the readers
  reflect.mjs file <run folder>      file what the readers found, and remove the pages`;

const COMMANDS = {start: {values: ['model']}, file: {words: 1}};

const PAGE_MAX = 40_000;
export const READER_MAX = 180_000;
export const READERS = 3;
// Measured on six runs of the readers, pages and rules together.
const CHARS_A_TOKEN = 2.4;
const RUNS_KEPT_MS = 864e5;
// Claude Code keeps a transcript for less, so a state this old says nothing.
const STATES_KEPT_MS = 180 * 864e5;
const ONCE_KEPT_MS = 90 * 864e5;
const ONCE_KEPT = 100;
const PROPOSED_KEPT = 50;
const FOUND_MAX = 10;

const runsDir = env => join(cacheDir(env), 'reflect');
const stateFile = (name, env) => join(stateDir(env), 'reflect', `${fileSafe(name)}.json`);
const readState = (name, env) => jsonOf(readText(stateFile(name, env))) ?? {};
const saveState = (name, state, env) =>
  writePrivate(stateFile(name, env), `${JSON.stringify(state)}\n`);
// What one person's sessions share, whatever the project; no project's name holds a capital.
const PERSON = 'PERSON';
// What was read is one harness's sessions.
const stateNameOf = (harness, project) => `${harness.name}-${project}`;

const CHOSEN_BY = {
  command: 'this command',
  person: "the person's own",
  account: "the account's default"
};

const plural = (n, what) => `${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}`;
const about = n => (Math.round(n / 1000) * 1000).toLocaleString('en-US');
const dayOf = at => at.slice(0, 10);

// ── start ───────────────────────────────────────────────────────────────

const blockOf = ({id, at, before, words, after}) =>
  `## ${id} ${at.slice(0, 16)}Z\n\nAGENT BEFORE: ${before || '(nothing)'}\n\nPERSON: ${words}\n\nAGENT AFTER: ${after || '(nothing)'}\n\n`;

// The newest sessions first, until the readers are full; a session cut short goes on in the next run.
const fitting = sessions => {
  const newest = sessions.toSorted((a, b) => (a.turns.at(-1).at < b.turns.at(-1).at ? 1 : -1));
  const taken = [];
  let left = READER_MAX * READERS;
  for (const {id, turns, changed} of newest) {
    const fits = [];
    for (const turn of turns) {
      const size = blockOf({...turn, id: 'S000.000'}).length;
      if (size > left) break;
      left -= size;
      fits.push(turn);
    }
    const whole = fits.length === turns.length;
    if (fits.length) taken.push({id, turns: fits, upTo: whole ? changed : fits.at(-1).at});
    if (!whole) break;
  }
  return taken.toSorted((a, b) => (a.turns[0].at < b.turns[0].at ? -1 : 1));
};

const pagesOf = sessions => {
  const readers = [['']];
  let size = 0;
  const add = text => {
    if (size + text.length > READER_MAX && readers.length < READERS) {
      readers.push(['']);
      size = 0;
    }
    const pages = readers.at(-1);
    if (pages.at(-1) && pages.at(-1).length + text.length > PAGE_MAX) pages.push('');
    pages[pages.length - 1] += text;
    size += text.length;
  };
  for (const [i, {turns}] of sessions.entries()) {
    const title = `# Session S${i + 1}, ${dayOf(turns[0].at)}\n\n`;
    for (const [j, turn] of turns.entries())
      add((j === 0 ? title : '') + blockOf({...turn, id: `S${i + 1}.${j + 1}`}));
  }
  return readers;
};

const answered = async (api, path, what) => {
  const answer = await api(path);
  if (answer === null) throw new Error(`${what}: no answer from the server`);
  return answer;
};

// The rules an agent works by here: those Program Clerk holds, and the files its harness loads.
const rulesInForce = async ({reader, api, project, top, env}) => {
  const path = `projects/${project}/feedback.md`;
  const own = await answered(api, `/notes/${path}`, "the project's rules could not be read");
  if (own.status !== 200 && own.status !== 404)
    throw refusalOf(own, "the project's rules could not be read");
  const person = await noteOf(api, 'me');
  const team = await teamRulesFor(api, () => [identityOf(top).identity, remoteOf(top)]);
  const notes = [
    {whose: 'project', path, rules: own.status === 200 ? sectionsOf(own.text) : []},
    {whose: 'person', ...person},
    ...(team.digest ? [{whose: 'team', ...(await noteOf(api, 'team'))}] : [])
  ];
  const files = reader
    .ruleFiles(top, env)
    .map(([file, path]) => ({file, text: readText(path).trim()}))
    // One file can stand at two of the paths, by a link.
    .filter(({text}, i, all) => text && all.findIndex(other => other.text === text) === i);
  return {notes, files};
};

const proposalsOf = async (api, notes, status) => {
  const items = [];
  for (const {path} of notes.filter(note => note.path)) {
    const answer = await answered(
      api,
      `/proposals?status=${status}&path=${encodeURIComponent(path)}`,
      'the proposals could not be read'
    );
    if (answer.status !== 200) throw refusalOf(answer, 'the proposals could not be read');
    for (const {heading} of jsonOf(answer.text)?.items ?? []) items.push({path, heading});
  }
  return items;
};

const QUESTION = 'A question';

const listOf = lines => lines.map(line => `- ${line}`).join('\n') || 'None.';

// What is settled and what waits is the project's and the person's, whatever agent found it.
const rulesText = ({reader, inForce: {notes, files}, open, rejected, questions, once}) =>
  [
    `# THE SESSIONS ARE\n\n${reader.name}'s.`,
    ...notes
      .filter(note => note.path)
      .map(
        ({path, rules}) =>
          `# SOURCE ${path}\n\n${rules.map(r => `${r.heading}\n\n${r.body}`).join('\n\n') || 'No rules yet.'}`
      ),
    ...files.map(({file, text}) => `# SOURCE ${file}\n\n${text}`),
    `# PROPOSED, WAITING FOR THE PERSON\n\n${listOf(open.map(p => p.heading))}`,
    `# REJECTED BY THE PERSON\n\n${listOf(rejected.map(p => p.heading))}`,
    `# ASKED, WAITING FOR AN ANSWER\n\n${listOf(questions.map(item => item.title))}`,
    `# MET ONCE, IN AN EARLIER RUN\n\n${listOf(once.map(o => `${o.id} (${o.day}, ${o.project}): ${o.about}`))}`
  ].join('\n\n');

const contextOf = async (env, cwd) => {
  const conn = connectionOf(env);
  if (conn === null) throw new Error(NO_KEY);
  const top = topOf(cwd);
  if (!top) throw new Error("run it in the project's checkout: this folder is in none");
  const api = (path, o = {}) => request(conn, path, {...o, env});
  const project = await projectAt(conn, top, api, env);
  if (isUndecided(project)) throw new Error(questionOf(project));
  return {conn, top, api, project};
};

const start = async ({opts, env, cwd, now}) => {
  const harness = callerOf([], env);
  const reader = readerOf(harness);
  if (reader === null)
    return {
      status: 'none',
      said: "It reads Claude Code's and Codex's sessions alone: run /pc reflect in one of them."
    };
  const {top, api, project} = await contextOf(env, cwd);
  const state = readState(stateNameOf(harness, project.name), env);
  const read = state.read ?? {};
  const found = unreadSessions({
    reader,
    tops: [top, cwd],
    read,
    current: sessionOf(env),
    env,
    now
  });
  const sessions = fitting(found.sessions);
  const turns = sessions.flatMap(s => s.turns);
  const waiting = found.sessions.flatMap(s => s.turns).length - turns.length;
  const open = found.open
    ? `${plural(found.open, 'session')} still open, left for a later run`
    : '';
  if (turns.length === 0) {
    const since = state.last ? ` since the last run, on ${dayOf(state.last.at)}` : '';
    return {status: 'none', said: `No message of yours to read here${since}.`, open};
  }

  // Before a page is written, since it can refuse the name.
  const {model, from} = await modelFor(api, {
    harness,
    job: 'reflect',
    named: opts.model,
    env,
    inherits: true
  });
  const inForce = await rulesInForce({reader, api, project: project.name, top, env});
  const person = readState(PERSON, env);
  const inbox = await listItems(api, project.name, {section: 'inbox'});
  const rules = rulesText({
    reader,
    inForce,
    open: await proposalsOf(api, inForce.notes, 'open'),
    rejected: await proposalsOf(api, inForce.notes, 'rejected'),
    questions: inbox.filter(item => item.title.startsWith(QUESTION)),
    once: person.once ?? []
  });

  pruneOlder(join(stateDir(env), 'reflect'), STATES_KEPT_MS, {now});
  pruneOlder(runsDir(env), RUNS_KEPT_MS, {now});
  const run = join(runsDir(env), `${fileSafe(project.name)}-${now.toString(36)}`);
  const readers = pagesOf(sessions).map((pages, i) => {
    const folder = join(run, `reader-${i + 1}`);
    mkdirSync(join(folder, 'found'), {recursive: true, mode: 0o700});
    writePrivate(join(folder, 'rules.md'), rules);
    for (const [j, page] of pages.entries()) writePrivate(join(folder, `page-${j + 1}.md`), page);
    return {folder, pages: pages.length, characters: rules.length + pages.join('').length};
  });
  writePrivate(
    join(run, 'run.json'),
    JSON.stringify({
      project: project.name,
      started: new Date(now).toISOString(),
      kept: found.kept,
      read: Object.fromEntries(sessions.map(s => [s.id, s.upTo])),
      turns: Object.fromEntries(
        sessions.flatMap((s, i) => s.turns.map((turn, j) => [`S${i + 1}.${j + 1}`, turn.at]))
      ),
      sessions: sessions.length
    })
  );
  const tokens = readers.reduce((sum, r) => sum + r.characters, 0) / CHARS_A_TOKEN;
  return {
    status: 'read',
    said: `${plural(sessions.length, 'session')} since ${dayOf(turns.map(t => t.at).toSorted()[0])}, ${plural(turns.length, 'message')} of yours, about ${about(tokens)} tokens to read.`,
    last: state.last?.tokens ? `The last run here read ${about(state.last.tokens)} tokens.` : '',
    waiting: waiting ? `${plural(waiting, 'older message')} left for the next run.` : '',
    open,
    model,
    modelFrom: CHOSEN_BY[from],
    run,
    readers: readers.map(({folder, pages}) => ({folder, pages}))
  };
};

// ── file ────────────────────────────────────────────────────────────────

const oneLine = text => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '');
const firstParagraph = body => body.split(/\n\s*\n/)[0];
const headingOf = title => `## ${oneLine(title).replace(/^#+\s*/, '')}`;

const foundBy = folder => {
  const dir = join(folder, 'found');
  const text = readText(join(dir, 'findings.json'));
  if (!text) throw new Error(`${dir} holds no findings.json: the reader did not finish`);
  const list = jsonOf(text)?.findings;
  if (!Array.isArray(list))
    throw new Error(`${join(dir, 'findings.json')} holds no "findings" list`);
  const words = readdirSync(folder)
    .filter(name => name.startsWith('page-'))
    .flatMap(name => [...readText(join(folder, name)).matchAll(/^PERSON: (.*)$/gm)])
    .map(match => match[1]);
  return list.map(finding => {
    const quote = oneLine(finding?.quote);
    return {...finding, quote, real: quote !== '' && words.some(line => line.includes(quote))};
  });
};

// A team reads a proposal and an Inbox item, and a paste can hold anyone's words.
const keptHere = quote =>
  `  the sentence of yours behind it, which your team doesn't see: "${quote}"`;

const sentFor = async (api, proposal, quoteless) => {
  const answer = await api('/proposals', {method: 'POST', body: proposal});
  // The person's own sentence held something like a key: the rule goes without it.
  const secret = answer !== null && jsonOf(answer.text)?.code === 'secretDetected';
  return secret && quoteless ? api('/proposals', {method: 'POST', body: quoteless}) : answer;
};

const countIn = (counts = {}, findings, headings, day) => {
  const next = Object.fromEntries(
    Object.entries(counts).filter(([heading]) => headings.has(heading))
  );
  for (const {heading, sessions} of findings)
    next[heading] = {sessions: (next[heading]?.sessions ?? 0) + sessions, last: day};
  return next;
};

// Other machines' runs write the same file, so a write lands on the version it read.
const keepCounts = async (api, project, findings, headings, day) => {
  const path = `/data/projects/${project}/data/rules-repeated.json`;
  for (let i = 0; i < 3; ++i) {
    const held = await answered(api, path, "the rules' counts could not be read");
    if (held.status !== 200 && held.status !== 404)
      throw refusalOf(held, "the rules' counts could not be read");
    const before = held.status === 200 ? jsonOf(held.text)?.rules : {};
    const etag = held.status === 200 ? held.headers.get('etag') : null;
    const body = `${JSON.stringify({rules: countIn(before, findings, headings, day)}, null, 2)}\n`;
    const answer = await api(path, {
      method: 'PUT',
      body,
      headers: etag ? {'if-match': etag} : {}
    });
    if (answer === null) throw new Error("the rules' counts: no answer from the server");
    if (answer.status < 300) return;
    if (answer.status !== 412) throw refusalOf(answer, "the rules' counts");
  }
};

const repeatItem = entries =>
  `Found by \`/pc reflect\`: rules on record that had to be said again. Rules in a file of yours are yours to edit; a check, such as a hook, holds a rule whose words are clear already.\n\n${entries
    .map(({source, existing, sessions, rule, check}) =>
      [
        `- **${oneLine(existing)}** (${source}), in ${plural(sessions, 'session')}.`,
        rule ? `  - Clearer words: ${oneLine(rule)}` : '',
        check ? `  - What a check would look for: ${oneLine(check)}` : ''
      ]
        .filter(Boolean)
        .join('\n')
    )
    .join('\n')}`;

const file = async ({folder, env, cwd, now, out}) => {
  // The folder goes at the end, so it is one `start` made.
  const ours = dirname(resolve(folder)) === resolve(runsDir(env));
  const run = ours ? jsonOf(readText(join(folder, 'run.json'))) : null;
  if (run === null) throw new TypeError(`no run is at ${folder}\n${USAGE}`);
  const readers = readdirSync(folder).filter(name => name.startsWith('reader-'));
  const all = readers.flatMap(name => foundBy(join(folder, name)));

  const {conn, top, api, project} = await contextOf(env, cwd);
  if (project.name !== run.project)
    throw new Error(`the run is ${run.project}'s: file it from that project's checkout`);
  const {name} = await recordedOf(conn, project, api, env);
  const harness = callerOf([], env);
  const reader = readerOf(harness);
  if (reader === null) throw new Error(`file the run from the agent that started it`);
  const {notes} = await rulesInForce({reader, api, project: name, top, env});
  const waiting = await proposalsOf(api, notes, 'open');
  const app = await appOf(conn, {env});
  const day = dayOf(new Date(now).toISOString());
  const state = readState(stateNameOf(harness, name), env);
  const person = readState(PERSON, env);
  const noteFor = whose => notes.find(note => note.whose === whose);
  const sessionsOf = ({turns}) =>
    new Set(
      (Array.isArray(turns) ? turns : []).filter(id => id in run.turns).map(id => id.split('.')[0])
    ).size;

  const findings = all
    .filter(f => f.real && sessionsOf(f) > 0)
    .slice(0, FOUND_MAX * readers.length);
  const dropped = all.length - findings.length;
  const refused = [];
  const proposed = [];
  const propose = async (note, heading, change, quote, said) => {
    // One of the same rule waits already, as after a run cut short.
    if (waiting.some(p => p.path === note.path && p.heading === heading)) return;
    const why = `\n\n**Why:** ${change.why}`;
    const words = quote && reader.marksPastes ? ` Their words on ${change.day}: "${quote}"` : '';
    const base = {path: note.path, heading};
    const answer = change.edit
      ? await sentFor(api, {...base, edit: change.edit})
      : await sentFor(
          api,
          {...base, body: `${change.rule}${why}${words}`},
          words && {...base, body: `${change.rule}${why}`}
        );
    if (answer?.status !== 201) {
      refused.push(answer === null ? `${heading}: no answer` : refusalOf(answer, heading).message);
      return;
    }
    proposed.push({path: note.path, heading, at: day});
    out(`${said} ${placeOf(app, jsonOf(answer.text)?.id)}`);
    if (quote && !reader.marksPastes) out(keptHere(quote));
  };

  const repeated = [];
  const forItem = [];
  for (const f of findings.filter(f => f.kind === 'broken')) {
    const note = notes.find(n => n.path === f.source);
    const held = note?.rules.find(r => oneLine(r.heading) === headingOf(f.existing));
    const sessions = sessionsOf(f);
    if (note && !held) continue;
    if (held) repeated.push({whose: note.whose, heading: held.heading, sessions});
    out(`said again, in ${plural(sessions, 'session')}: "${oneLine(f.existing)}" (${f.source})`);
    const rule = oneLine(f.rule);
    if (held && rule && note.whose !== 'team') {
      const edit = {from: firstParagraph(held.body), to: rule};
      await propose(note, held.heading, {edit}, '', `clearer words proposed for "${f.existing}":`);
    }
    const file = !note || note.whose === 'team';
    if ((file && rule) || oneLine(f.check)) forItem.push({...f, sessions, rule: file ? rule : ''});
  }

  for (const f of findings.filter(f => f.kind === 'new' && oneLine(f.title) && oneLine(f.rule))) {
    const note = noteFor(f.scope === 'every project' ? 'person' : 'project');
    const heading = headingOf(f.title);
    if (!note?.path) {
      out(`for every project, and this key has no rules note of a person's: ${f.rule}`);
      continue;
    }
    if (note.rules.some(r => r.heading === heading)) continue;
    const first = f.turns.find(id => id in run.turns);
    const why = oneLine(f.why) || 'The person kept having to say it.';
    const change = {rule: f.rule.trim(), why, day: dayOf(run.turns[first])};
    const reach = note.whose === 'person' ? 'for every project' : 'for this project';
    await propose(note, heading, change, f.quote, `proposed ${reach}, "${f.title}": ${f.about}`);
  }

  const filed = async (title, body) => {
    const {path} = await fileItem(api, name, {title, section: 'inbox', body});
    out(`filed in the Inbox: ${title} (${path})`);
  };
  if (forItem.length)
    // The run's own time: an item of the same title would be replaced, another agent's or person's too.
    await filed(
      `Rules that had to be said again in ${reader.name} (found ${run.started.slice(0, 16).replace('T', ' ')} UTC)`,
      repeatItem(forItem)
    );
  const question = findings.find(f => f.kind === 'question' && oneLine(f.about));
  if (question) {
    const who = personOf(conn, env).person;
    const readings = (Array.isArray(question.readings) ? question.readings : []).map(oneLine);
    const words = reader.marksPastes ? ` You said: "${question.quote}"` : '';
    await filed(
      `${QUESTION}${who ? ` for ${who}` : ''}: ${oneLine(question.about)}`,
      `Found by \`/pc reflect\` in ${reader.name} on ${day}.${words}\n\n${readings.map((r, i) => `${i + 1}. ${r}`).join('\n')}`
    );
    if (!words) out(keptHere(question.quote));
  }

  const ofProject = repeated.filter(r => r.whose === 'project');
  const headings = new Set(noteFor('project').rules.map(r => r.heading));
  if (ofProject.length) await keepCounts(api, name, ofProject, headings, day);

  // Whether a rule an earlier run proposed, and the person accepted, held since.
  const accepted = (person.proposed ?? []).filter(p =>
    notes.some(n => n.path === p.path && n.rules.some(r => r.heading === p.heading))
  );
  for (const {heading} of accepted) {
    const times = repeated.find(r => r.heading === heading)?.sessions ?? 0;
    const title = heading.replace(/^#+\s*/, '');
    out(
      times
        ? `"${title}" did not hold: you had to repeat it in ${plural(times, 'session')}`
        : `"${title}" held: no repeat in ${plural(run.sessions, 'session')}`
    );
  }

  const once = findings
    .filter(f => f.kind === 'once' && oneLine(f.about))
    .map((f, i) => ({
      id: `O${now.toString(36)}-${i + 1}`,
      day,
      project: name,
      about: oneLine(f.about)
    }));
  const since = new Date(now - ONCE_KEPT_MS).toISOString().slice(0, 10);
  const own = new Set(noteFor('person').rules.map(r => r.heading));
  // Read again: another agent's run may have written it since.
  const latest = readState(PERSON, env);
  saveState(
    PERSON,
    {
      once: [...(latest.once ?? []), ...once].filter(o => o.day >= since).slice(-ONCE_KEPT),
      repeated: countIn(
        latest.repeated,
        repeated.filter(r => r.whose === 'person'),
        own,
        day
      ),
      proposed: [...(latest.proposed ?? []), ...proposed].slice(-PROPOSED_KEPT)
    },
    env
  );

  const usage = reader.usageSince(run.started, env);
  const readersUsage = (usage ?? []).filter(row => row.who === 'agents');
  const tokens = readersUsage.reduce((sum, row) => sum + row.input + row.output, 0);
  const kept = new Set(run.kept);
  const read = Object.fromEntries(
    Object.entries({...state.read, ...run.read}).filter(([id]) => kept.has(id))
  );
  saveState(
    stateNameOf(harness, name),
    {read, last: {at: new Date(now).toISOString(), tokens}},
    env
  );
  rmSync(folder, {recursive: true, force: true});

  for (const line of refused) out(`not filed: ${line}`);
  if (dropped)
    out(`${plural(dropped, 'finding')} dropped: the quote or the turns are not in the pages`);
  if (proposed.length + forItem.length === 0 && !question) out('nothing to propose');
  for (const {model, agents, cacheRead, input, output} of readersUsage)
    out(
      `${plural(agents, 'reader')} on ${model}: ${about(input)} tokens read, ${about(cacheRead)} of them from the cache, and ${about(output)} written`
    );
  return refused.length ? 1 : 0;
};

export const run = async (
  argv,
  {env = process.env, cwd = process.cwd(), now = Date.now(), out = line => console.log(line)} = {}
) => {
  if (asksHelp(argv)) {
    out(USAGE);
    return 0;
  }
  const {command, opts} = commandOf(argv, COMMANDS, USAGE);
  if (command === 'start') {
    out(JSON.stringify(await start({opts, env, cwd, now}), null, 2));
    return 0;
  }
  const [folder] = opts._;
  if (!folder) throw new TypeError(USAGE);
  return file({folder, env, cwd, now, out});
};

// `/pc reflect`: the person's messages in pages for reader agents, then what the readers found as
// proposals, Inbox items, and counts. No quote is filed that is not in the pages. Where the harness marks
// no paste, any of it can be a stranger's words, so nothing is filed before the person picks, and the pick
// is read from their own message.

import {readdirSync, rmSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {teamRulesFor} from './account-rules.mjs';
import {alikeTo, listOfAlike, sameIn} from './alike.mjs';
import {modelFor} from './agents-model.mjs';
import {asksHelp, commandOf} from './args.mjs';
import {fileSafe, pruneOlder, readText, sessionOf, writePrivate} from './common.mjs';
import {identityOf, remoteOf, topOf} from './checkout.mjs';
import {callerOf} from './harness.mjs';
import {appOf, jsonOf, refusalOf, keyedConnection, request, strictly} from './http.mjs';
import {isUndecided, personOf, projectAt, questionOf, recordedOf} from './project.mjs';
import {fileItem, listItems} from './queue.mjs';
import {isSentence, repeats} from './quotes.mjs';
import {RUN, RUNS_KEPT_MS, kindOf, openRunsOf, runIn, runsDir} from './reflect-hold.mjs';
import {PERSON, readState, saveState, stateNameOf, statesDir} from './reflect-state.mjs';
import {CHARS_A_TOKEN, firstParagraph, noteOf, oneLine, placeOf, sectionsOf} from './rules-cli.mjs';
import {agentFolder, dropAgentFolder, pagesFolder, stopInSandbox} from './sandbox.mjs';
import {READ_NAMES, readerOf} from './sessions/index.mjs';
import {lastTypedSince, pickedIn, sessionHere, unreadSessions} from './turns.mjs';

export const USAGE = `usage:
  reflect.mjs start [--model=NAME]   write the person's unread messages in pages for the readers
  reflect.mjs file <run folder>      file what the readers found, and remove the pages; where the
                                     person has to pick first, list it, and once they answered,
                                     file what they picked
      [--same=1a,2b|none]            which rule of another project says what a wish does, once it
                                     listed the nearest
  reflect.mjs drop <run folder>      end a run with nothing filed, and remove the pages, once the person
                                     said so`;

const COMMANDS = {start: {values: ['model']}, file: {words: 1, values: ['same']}, drop: {words: 1}};

const PAGE_MAX = 40_000;
export const READER_MAX = 180_000;
export const READERS = 3;
// Claude Code keeps a transcript for less, so a state this old says nothing.
const STATES_KEPT_MS = 180 * 864e5;
const ONCE_KEPT_MS = 90 * 864e5;
const ONCE_KEPT = 100;
const PROPOSED_KEPT = 50;
// Ten, and five met once, as the readers are told.
export const FOUND_MAX = 15;
const FINDINGS = 'findings.json';

export const CHOSEN_BY = {
  command: 'this command',
  person: "the person's own",
  account: "the account's default"
};

export const plural = (n, what) => `${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}`;
const listed = new Intl.ListFormat('en');
export const about = n => (Math.round(n / 1000) * 1000).toLocaleString('en-US');
const dayOf = at => at.slice(0, 10);

/** A run of the command `kind`. Its folder goes at its end, so it is one `start` made. */
export const runAt = (folder, env, {kind = 'reflect', usage = USAGE} = {}) => {
  const ours = dirname(resolve(folder)) === resolve(runsDir(env));
  const run = ours ? runIn(folder) : null;
  if (run === null || kindOf(run) !== kind) throw new TypeError(`no run is at ${folder}\n${usage}`);
  return run;
};

export const endRun = (folder, {readers}) => {
  for (const {folder, found} of readers) for (const dir of [found, folder]) dropAgentFolder(dir);
  rmSync(folder, {recursive: true, force: true});
};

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
  const team = await teamRulesFor(strictly(api, "the team's rules"), () => [
    identityOf(top).identity,
    remoteOf(top)
  ]);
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
  const conn = keyedConnection(env);
  const top = topOf(cwd);
  if (!top) throw new Error("run it in the project's checkout: this folder is in none");
  const api = (path, o = {}) => request(conn, path, {...o, env});
  const project = await projectAt(conn, top, api, env);
  if (isUndecided(project)) throw new Error(questionOf(project));
  return {conn, top, api, project};
};

export const lastSaid = (last, what = 'The last run here') => {
  if (!last) return '';
  return last.tokens
    ? `${what} read ${about(last.tokens)} tokens.`
    : `${what} was on ${dayOf(last.at)}.`;
};

const start = async ({opts, env, cwd, now}) => {
  const harness = callerOf([], env);
  const reader = readerOf(harness, env);
  if (reader === null)
    return {
      status: 'none',
      said: `It reads the sessions of ${listed.format(READ_NAMES)} alone: run it in one of them.`
    };
  const lacks = reader.lacks?.();
  if (lacks) return {status: 'none', said: `${lacks}, and this is ${process.version}.`};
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
  const open = [
    found.open && `${plural(found.open, 'session')} still open, left for a later run`,
    found.compressed &&
      `${plural(found.compressed, 'session')}, of any folder, that ${reader.name} compressed and a run can't read`
  ]
    .filter(Boolean)
    .join('; ');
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

  pruneOlder(statesDir(env), STATES_KEPT_MS, {now});
  pruneOlder(runsDir(env), RUNS_KEPT_MS, {now});
  // One this session gave up: it read the same messages, and would hold the account's tools.
  const session = sessionOf(env);
  for (const folder of openRunsOf(session, env, now)) endRun(folder, runIn(folder));
  const run = join(runsDir(env), `${fileSafe(project.name)}-${now.toString(36)}`);
  const readers = pagesOf(sessions).map((pages, i) => {
    const folder = pagesFolder(join(run, `reader-${i + 1}`), env);
    const found = agentFolder(join(folder, 'found'), env);
    writePrivate(join(folder, 'rules.md'), rules);
    for (const [j, page] of pages.entries()) writePrivate(join(folder, `page-${j + 1}.md`), page);
    return {folder, found, pages: pages.length, characters: rules.length + pages.join('').length};
  });
  writePrivate(
    join(run, RUN),
    JSON.stringify({
      session,
      project: project.name,
      started: new Date(now).toISOString(),
      kept: found.kept,
      read: Object.fromEntries(sessions.map(s => [s.id, s.upTo])),
      turns: Object.fromEntries(
        sessions.flatMap((s, i) => s.turns.map((turn, j) => [`S${i + 1}.${j + 1}`, turn.at]))
      ),
      sessions: sessions.length,
      readers: readers.map(({folder, found}) => ({folder, found}))
    })
  );
  const tokens = readers.reduce((sum, r) => sum + r.characters, 0) / CHARS_A_TOKEN;
  return {
    status: 'read',
    said: `${plural(sessions.length, 'session')} since ${dayOf(turns.map(t => t.at).toSorted()[0])}, ${plural(turns.length, 'message')} of yours, about ${about(tokens)} tokens to read.`,
    last: lastSaid(state.last),
    waiting: waiting ? `${plural(waiting, 'older message')} left for the next run.` : '',
    open,
    model,
    modelFrom: CHOSEN_BY[from],
    run,
    // Named whole: an agent given a folder to write in can write onto it.
    readers: readers.map(({folder, found, pages}) => ({
      folder,
      findings: join(found, FINDINGS),
      pages
    }))
  };
};

/** What the run's readers used, a row a model. */
export const usageOfReaders = (reader, {started}, env) =>
  (reader?.usageSince(started, env) ?? []).filter(row => row.who === 'agents');

export const usageLine = ({model, agents, cacheRead, input, output}) =>
  `${plural(agents, 'reader')} on ${model}: ${about(input)} tokens read, ${about(cacheRead)} of them from the cache, and ${about(output)} written`;

// ── file ────────────────────────────────────────────────────────────────

const headOf = text => (text.length > 80 ? `${text.slice(0, 80)}…` : text);
// A rule's words to find it by: with no mark, no number, and no last stop, in one case.
const plainOf = text =>
  oneLine(text)
    .replace(/[*_`]/g, '')
    .replace(/^\s*(?:[-+#>]+\s+)?(?:\d+(?:\.\d+)*[.)]?\s+)?/, '')
    .replace(/[.:;,]$/, '')
    .toLowerCase();
const BLOCK = /\n\s*\n|\n(?=\s*(?:[-+*]|\d+[.)])\s)/;
// Whether a paragraph or a list item of `body` starts with `words`, which end where a word does.
const opensWith = (body, words) =>
  words !== '' &&
  body.split(BLOCK).some(block => {
    const text = plainOf(block);
    return text.startsWith(words) && !/[\p{L}\p{N}]/u.test(text.charAt(words.length));
  });
const headingOf = title => `## ${oneLine(title).replace(/^#+\s*/, '')}`;

const foundBy = ({folder, found: dir}) => {
  const text = readText(join(dir, FINDINGS));
  if (!text)
    throw new Error(
      `${join(dir, FINDINGS)} is not there: its reader is still at work, or did not finish`
    );
  const list = jsonOf(text)?.findings;
  if (!Array.isArray(list)) throw new Error(`${join(dir, FINDINGS)} holds no "findings" list`);
  const words = readdirSync(folder)
    .filter(name => name.startsWith('page-'))
    .flatMap(name => [...readText(join(folder, name)).matchAll(/^PERSON: (.*)$/gm)])
    .map(match => match[1]);
  return list.map(finding => {
    const quote = oneLine(finding?.quote);
    return {...finding, quote, real: quote !== '' && words.some(line => line.includes(quote))};
  });
};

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

// A file under the home folder, or one a tool keeps out of git by its name, is the person's alone.
const OWN_FILE = /^~\/|\.local\.md$/;

const isWish = f => f.kind === 'new' && oneLine(f.title) !== '' && oneLine(f.rule) !== '';

/**
 * What the findings come to: the `offers` for the rules notes and the Inbox, each with `what` it is to the
 * person, and what stays on this machine. A repeated rule of the person's own, and anything that would carry
 * the words of one, is `said` to them alone, since the team reads each offer.
 */
const judged = ({findings, run, notes, files, reader, who, day}) => {
  const offers = [];
  const said = [];
  const repeated = [];
  const forItem = [];
  // A paste with no mark could be another's words, and a reader can copy more than it was told to.
  const maySay = ({quote}) => reader.marksPastes && isSentence(quote);
  const noteFor = whose => notes.find(note => note.whose === whose);
  const textOf = (notes, files) =>
    [
      ...notes.flatMap(({rules}) => rules.map(({heading, body}) => `${heading}\n\n${body}`)),
      ...files.map(({text}) => text)
    ].join('\n\n');
  const isSharedNote = ({whose}) => whose !== 'person';
  const isSharedFile = ({file}) => !OWN_FILE.test(file);
  const isOwnWords = repeats(
    textOf(
      notes.filter(note => !isSharedNote(note)),
      files.filter(file => !isSharedFile(file))
    ),
    textOf(notes.filter(isSharedNote), files.filter(isSharedFile))
  );
  const tellsOwn = (...texts) => texts.some(text => isOwnWords(oneLine(text)));

  for (const f of findings.filter(f => f.kind === 'broken')) {
    const note = notes.find(n => n.path === f.source);
    const words = plainOf(f.existing);
    // A rule can stand in a section with others, under no heading of its own.
    const held = note?.rules.find(r => plainOf(r.heading) === words);
    if (note && !held && !note.rules.some(r => opensWith(r.body, words))) {
      said.push(`left out, since ${f.source} holds no such rule: "${oneLine(f.existing)}"`);
      continue;
    }
    if (held) repeated.push({whose: note.whose, heading: held.heading, sessions: f.sessions});
    said.push(
      `said again, in ${plural(f.sessions, 'session')}: "${oneLine(f.existing)}" (${f.source})`
    );
    const rule = oneLine(f.rule);
    const check = oneLine(f.check);
    const isNew = rule !== '' && rule !== oneLine(firstParagraph(held?.body ?? ''));
    const isShared = note
      ? isSharedNote(note)
      : files.some(file => file.file === f.source && isSharedFile(file));
    if (!isShared || tellsOwn(f.existing, rule, check)) {
      if (isNew) said.push(`  clearer words, shown to you alone: ${rule}`);
      if (check) said.push(`  what a check would look for, shown to you alone: ${check}`);
      continue;
    }
    if (isNew && held && note.whose === 'project')
      offers.push({
        path: note.path,
        heading: held.heading,
        edit: {from: firstParagraph(held.body), to: rule},
        quotes: [f.quote],
        offered: `clearer words for the rule "${f.existing}"`,
        what: `clearer words proposed for "${f.existing}":`
      });
    const isForItem = !held || note.whose === 'team';
    if ((isForItem && rule) || check) forItem.push({...f, rule: isForItem ? rule : ''});
  }

  const standsAlready = ({path}, title) =>
    said.push(`not proposed, since ${path} has a rule of that heading: "${oneLine(title)}"`);
  for (const f of findings.filter(isWish)) {
    const mine = noteFor('person');
    if (f.same && mine.path) {
      const {project, heading, body} = f.same;
      const title = heading.replace(/^#+\s*/, '');
      if (mine.rules.some(r => r.heading === heading)) {
        standsAlready(mine, title);
        continue;
      }
      offers.push({
        ...{path: mine.path, heading, body, words: '', quotes: [f.quote], project},
        offered: `the rule "${title}" of ${project}, for every project: ${f.about}`,
        what: `proposed for every project, "${title}", which ${project} has already: ${f.about}`
      });
      continue;
    }
    if (tellsOwn(f.title, f.rule, f.why, f.about)) {
      said.push(
        `not proposed, since its words repeat your own rules: "${oneLine(f.title)}": ${oneLine(f.rule)}`
      );
      continue;
    }
    const note = noteFor(f.scope === 'every project' ? 'person' : 'project');
    const heading = headingOf(f.title);
    if (!note?.path) {
      said.push(`for every project, and this key has no rules note of a person's: ${f.rule}`);
      continue;
    }
    if (note.rules.some(r => r.heading === heading)) {
      standsAlready(note, f.title);
      continue;
    }
    const first = f.turns.find(id => id in run.turns);
    const why = oneLine(f.why) || 'The person kept having to say it.';
    const reach = note.whose === 'person' ? 'for every project' : 'for this project';
    offers.push({
      path: note.path,
      heading,
      body: `${f.rule.trim()}\n\n**Why:** ${why}`,
      words: maySay(f) ? ` Their words on ${dayOf(run.turns[first])}: "${f.quote}"` : '',
      quotes: [f.quote],
      offered: `a rule ${reach}, "${f.title}": ${f.about}`,
      what: `proposed ${reach}, "${f.title}": ${f.about}`
    });
  }

  const item = (title, body, quotes, words = '') =>
    offers.push({
      ...{title, body, words, quotes},
      offered: `an item for the project's Inbox, "${title}"`,
      what: `filed in the Inbox: ${title}`
    });
  if (forItem.length)
    // The run's own time: an item of the same title would be replaced, another agent's or person's too.
    item(
      `Rules that had to be said again in ${reader.name} (found ${run.started.slice(0, 16).replace('T', ' ')} UTC)`,
      repeatItem(forItem),
      forItem.map(f => f.quote)
    );
  for (const question of findings.filter(f => f.kind === 'question' && oneLine(f.about))) {
    const readings = (Array.isArray(question.readings) ? question.readings : []).map(oneLine);
    if (tellsOwn(question.about, ...readings)) {
      said.push(
        `a question to you, not filed, since its words repeat your own rules: ${oneLine(question.about)} ${readings.join(' ')}`
      );
      continue;
    }
    item(
      `${QUESTION}${who ? ` for ${who}` : ''}: ${oneLine(question.about)}`,
      `Found by \`/pc reflect\` in ${reader.name} on ${day}.\n\n${readings.map((r, i) => `${i + 1}. ${r}`).join('\n')}`,
      [question.quote],
      maySay(question) ? `\n\nYou said: "${question.quote}"` : ''
    );
  }

  const once = findings
    .filter(f => f.kind === 'once' && oneLine(f.about))
    .map(f => oneLine(f.about));
  return {offers, said, repeated, once};
};

/** Files one offer. Its address or its path, or why the server refused it. */
const sent = async ({api, app, name}, {path, heading, edit, body, words, title}) => {
  if (title !== undefined) {
    const put = text => fileItem(api, name, {title, section: 'inbox', body: text});
    try {
      const item = await put(body + words).catch(err => {
        if (err.code !== 'secretDetected' || !words) throw err;
        return put(body);
      });
      return {place: `(${item.path})`};
    } catch (err) {
      // A refusal would come at each try, so the run goes on; after an outage, it is filed again.
      if (!(err.status >= 400 && err.status < 500)) throw err;
      return {refused: err.message};
    }
  }
  const base = {path, heading};
  const answer = edit
    ? await sentFor(api, {...base, edit})
    : await sentFor(api, {...base, body: body + words}, words && {...base, body});
  if (answer?.status === 201) return {place: placeOf(app, jsonOf(answer.text)?.id)};
  return {
    refused: answer === null ? `${heading}: no answer` : refusalOf(answer, heading).message
  };
};

const HELD = 'held.json';
const ALIKE = 'alike.json';

const listOfOffers = ({offers, reader}) => [
  `Nothing is filed yet: ${reader.name} doesn't mark what you paste, so any of these can come from a text you pasted. Your team can read what you keep.`,
  ...offers.flatMap(({offered, edit, body, quotes}, i) => [
    '',
    `${i + 1}. ${offered}`,
    '   What your team would read:',
    ...(edit ? edit.to : body)
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => `     ${line}`),
    `   The sentence behind it, which your team doesn't see: ${quotes.map(quote => `"${quote}"`).join(', ')}`
  ]),
  '',
  'Which do you keep? Answer all, none, or the numbers, such as 1, 3.'
];

// An agent that a hold refused would end the run to get past it, so a run ends on the person's word alone.
export const drop = ({folder, env, cwd, out}, {as, again = 'the same messages'} = {}) => {
  stopInSandbox(env);
  const run = runAt(folder, env, as);
  const reader = readerOf(callerOf([], env), env);
  if (reader === null) throw new Error('give the run up in the agent that started it');
  if (!lastTypedSince(run.started, sessionHere(reader, cwd, env)))
    throw new Error(
      `[pc] Only the person gives a run up, and ${reader.name}'s record of this session has no message of theirs since it began. The session asks them; an agent of the run never does.`
    );
  endRun(folder, run);
  out(`nothing filed, and the pages are gone: the next run reads ${again} again`);
  return 0;
};

// A wish that another project has as a rule is a second copy here, so the session compares them first.
const nearestRules = async ({api, wishes, name, out}) => {
  try {
    return await alikeTo(api, wishes, name);
  } catch (err) {
    out(
      `The other projects' rules could not be searched, so a rule proposed here may stand in one already: ${err.message}`
    );
    return [];
  }
};

const file = async ({folder, same, env, cwd, now, out}) => {
  stopInSandbox(env);
  const run = runAt(folder, env);
  const {readers} = run;
  const held = jsonOf(readText(join(folder, HELD)));
  const asked = held ? null : jsonOf(readText(join(folder, ALIKE)));
  const all = held?.all ?? asked?.all ?? readers.flatMap(foundBy);
  // Every reader is done, so the account can be written to again, by what follows first.
  const at = new Date(now).toISOString();
  if (!run.found) writePrivate(join(folder, RUN), JSON.stringify({...run, found: at}));

  const {conn, top, api, project} = await contextOf(env, cwd);
  if (project.name !== run.project)
    throw new Error(`the run is ${run.project}'s: file it from that project's checkout`);
  const {name} = await recordedOf(conn, project, api, env);
  const harness = callerOf([], env);
  const reader = readerOf(harness, env);
  if (reader === null) throw new Error(`file the run from the agent that started it`);
  const {notes, files} = await rulesInForce({reader, api, project: name, top, env});
  const waiting = await proposalsOf(api, notes, 'open');
  const app = await appOf(conn, {env});
  const day = dayOf(new Date(now).toISOString());
  const noteFor = whose => notes.find(note => note.whose === whose);
  const sessionsOf = ({turns}) =>
    new Set(
      (Array.isArray(turns) ? turns : []).filter(id => id in run.turns).map(id => id.split('.')[0])
    ).size;

  const quoted = all
    .map((f, at) => ({...f, at, sessions: sessionsOf(f)}))
    .filter(f => f.real && f.sessions > 0);
  const real = quoted.slice(0, FOUND_MAX * readers.length);
  if (!held) {
    const wishes =
      asked?.wishes ?? (await nearestRules({api, wishes: real.filter(isWish), name, out}));
    const said = asked && same !== undefined ? sameIn(same, wishes, USAGE) : null;
    if (wishes.length && said === null) {
      writePrivate(join(folder, ALIKE), JSON.stringify({all, wishes}));
      for (const line of listOfAlike(wishes)) out(line);
      return 0;
    }
    for (const [at, rule] of said ?? []) all[at].same = rule;
  }
  const findings = real.map(f => ({...f, same: all[f.at].same}));
  const dropped = all.length - quoted.length;
  const past = quoted.length - real.length;
  const who = personOf(conn, env).person;
  const {offers, said, repeated, once} = judged({findings, run, notes, files, reader, who, day});
  // One of the same rule waits already, as after a run cut short.
  const isWaiting = ({path, heading}) =>
    waiting.some(p => p.path === path && p.heading === heading);
  let picked = offers;
  if (held) {
    const answer = lastTypedSince(held.at, sessionHere(reader, cwd, env));
    picked = pickedIn(answer, held.offers);
    if (picked === null) {
      for (const line of listOfOffers({offers: held.offers, reader})) out(line);
      out(
        answer
          ? `(Still waiting: their last message, "${headOf(oneLine(answer))}", is not all, none, or numbers of this list.)`
          : `(Still waiting: ${reader.name}'s record of this session has no message of theirs since the list.)`
      );
      return 0;
    }
  } else {
    for (const line of said) out(line);
    const asked = offers.filter(offer => !isWaiting(offer));
    if (!reader.marksPastes && asked.length) {
      writePrivate(join(folder, HELD), JSON.stringify({at, all, offers: asked}));
      for (const line of listOfOffers({offers: asked, reader})) out(line);
      return 0;
    }
  }

  const refused = [];
  const proposed = [];
  let items = 0;
  for (const offer of picked.filter(offer => !isWaiting(offer))) {
    const {path, heading, what} = offer;
    const {place, refused: why} = await sent({api, app, name}, offer);
    if (why) {
      refused.push(why);
      continue;
    }
    if (path) proposed.push({path, heading, at: day});
    else ++items;
    out(`${what} ${place}`);
    if (offer.project)
      out(
        `${offer.project} keeps its own copy: once you accept the rule, ${reader.command} rules can retire that one`
      );
  }

  const ofProject = repeated.filter(r => r.whose === 'project');
  const headings = new Set(noteFor('project').rules.map(r => r.heading));
  if (ofProject.length) await keepCounts(api, name, ofProject, headings, day);

  // Whether a rule an earlier run proposed, and the person accepted, held since.
  const person = readState(PERSON, env);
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

  const met = once.map((about, i) => ({
    id: `O${now.toString(36)}-${i + 1}`,
    day,
    project: name,
    about
  }));
  const since = new Date(now - ONCE_KEPT_MS).toISOString().slice(0, 10);
  const own = new Set(noteFor('person').rules.map(r => r.heading));
  // Read again: another agent's run may have written it since.
  const latest = readState(PERSON, env);
  saveState(
    PERSON,
    {
      once: [...(latest.once ?? []), ...met].filter(o => o.day >= since).slice(-ONCE_KEPT),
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

  const readersUsage = usageOfReaders(reader, run, env);
  const tokens = readersUsage.reduce((sum, row) => sum + row.input + row.output, 0);
  const kept = new Set(run.kept);
  const state = readState(stateNameOf(harness, name), env);
  const read = Object.fromEntries(
    Object.entries({...state.read, ...run.read}).filter(([id]) => kept.has(id))
  );
  saveState(
    stateNameOf(harness, name),
    {read, last: {at: new Date(now).toISOString(), tokens}},
    env
  );
  endRun(folder, run);

  for (const line of refused) out(`not filed: ${line}`);
  if (dropped)
    out(`${plural(dropped, 'finding')} dropped: the quote or the turns are not in the pages`);
  if (past) out(`${plural(past, 'finding')} left out: a run takes ${FOUND_MAX} a reader`);
  if (proposed.length + items === 0) out(held ? 'nothing filed' : 'nothing to propose');
  for (const row of readersUsage) out(usageLine(row));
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
  return (command === 'file' ? file : drop)({folder, same: opts.same, env, cwd, now, out});
};

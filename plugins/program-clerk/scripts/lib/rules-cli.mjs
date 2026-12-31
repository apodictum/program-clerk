// Only a person accepts a rule, so a section leaves the person's own file, such as `CLAUDE.md`, only once
// their note holds its text and each session of the agent has it whole: by a file this machine keeps, or, with
// the person's word for the risk, by what a start gives it.

import {createHash} from 'node:crypto';
import {existsSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {givesWhole, rulesFileOf} from './account-rules.mjs';
import {asksHelp, commandOf} from './args.mjs';
import {SESSION_ID, cacheDir, readText, sessionOf, writePrivate} from './common.mjs';
import {callerOf} from './harness.mjs';
import {appOf, jsonOf, refusalOf, keyedConnection, request} from './http.mjs';
import {rulesGiven} from './lease.mjs';
import {PROJECT, topOf} from './checkout.mjs';
import {linesOf} from './markdown.mjs';
import {
  CLAUDE_CODE,
  CODEX,
  GOOSE,
  KIRO,
  allMemory,
  claudeCodeElsewhere,
  cutNote,
  dropRecord,
  isChanged,
  keepImports,
  keepRecord,
  readRecord
} from './memory.mjs';
import {projectAt} from './project.mjs';
import {stopInSandbox} from './sandbox.mjs';
import {ownFilesOf, readerOf} from './sessions/index.mjs';
import {lastTypedSince, pickedIn, sessionHere} from './turns.mjs';

// Measured on six runs of `/pc reflect`'s readers, pages and rules together.
export const CHARS_A_TOKEN = 2.4;

export const USAGE = `usage:
  rules.mjs show                                the notes above the project, and the rules each holds
  rules.mjs import                              where each section of the person's own files stands
  rules.mjs propose (--all | "<heading>" ...)   propose sections for the person's note
  rules.mjs cut (--all | "<heading>" ...)       in Claude Code: cut the sections it loads from the note
  rules.mjs cut                                 in Codex: cut the sections the person's answer picks
  rules.mjs memory [<number> ...]               the notes an agent keeps of its own, and the ones picked, whole
  rules.mjs memory-file <file> --heading "<heading>" [--project[=<name>] | --note <path>]
                                                propose a note's words as a rule, or append them to a note
  rules.mjs memory-file <file> --as (recorded | stale)
                                                keep that a note needs no write
  rules.mjs memory-cut (--all | <file> ...)     remove the notes the account now holds, and their index lines`;

/** A rule's text as the server hashes it, for a proposal that changes the rule. */
export const ruleHashOf = body => createHash('sha256').update(body).digest('hex');

export const sectionsOf = text => {
  const sections = [];
  let open = null;
  const close = at => {
    if (open === null) return;
    const body = text.slice(open.start, at).replace(/\r\n/g, '\n').trim();
    sections.push({heading: open.heading, body, from: open.from, to: at});
    open = null;
  };
  for (const {line, whole, index, fenced} of linesOf(text)) {
    if (fenced || !/^#{1,2} \S/.test(line)) continue;
    close(index);
    if (line.startsWith('## ')) open = {heading: line, from: index, start: index + whole.length};
  }
  close(text.length);
  return sections;
};

const STANDS = {
  new: 'not proposed',
  proposed: 'proposed: it waits for you',
  rejected: 'rejected on the proposals page',
  held: 'accepted: a session started from now on loads it, and then it can be cut',
  ready: 'accepted and loaded on this machine: ready to cut',
  offer: 'accepted, and given whole as each session starts: it can be cut, at the cost named below',
  stays:
    'accepted: it stays in the file too, since a session of this agent is not given the whole note as it starts',
  bound:
    'its file opens with settings that say when it applies, and a rule in the note applies everywhere: propose it by its heading where that is meant',
  differs: 'the note holds this heading with other text',
  twice: 'the heading stands more than once',
  empty: 'no text under it'
};

// Where a person settles one proposal. The app is the one the server names, never a guess.
export const placeOf = (app, id) =>
  app ? `at ${app}/ui/proposals#${encodeURIComponent(id)}` : "on the account's proposals page";

const byHeading = sections => new Map(sections.map(s => [s.heading, s.body]));

const readOk = async (api, path, what) => {
  const answer = await api(path);
  if (answer === null) throw new Error(`${what}: no answer from the server`);
  if (answer.status !== 200) throw refusalOf(answer, what);
  return answer.text;
};

export const oneLine = text => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '');

/** What a session is shown of a rule. */
export const firstParagraph = body => body.split(/\n\s*\n/)[0];

// The note's path, which the route names before there is a note, and the rules it holds.
export const noteOf = async (api, whose) => {
  const what = `the ${whose === 'me' ? "person's" : "team's"} rules could not be read`;
  const answer = await api(`/rules/${whose}`);
  if (answer === null) throw new Error(`${what}: no answer from the server`);
  const body = jsonOf(answer.text);
  if (answer.status === 404) return {path: body?.details?.path ?? null, rules: []};
  if (answer.status !== 200 || typeof body?.path !== 'string') throw refusalOf(answer, what);
  const text = await readOk(api, `/notes/${body.path}`, what);
  return {path: body.path, rules: sectionsOf(text), text};
};

const NO_PERSON =
  "this key is no person's, so it has no rules note: pair the machine with a key of your own";

const standOf = (section, {times, held, loaded, loads, proposals}) => {
  if (times.get(section.heading) > 1) return 'twice';
  if (section.body === '') return 'empty';
  if (held.has(section.heading)) {
    if (held.get(section.heading) !== section.body) return 'differs';
    if (loaded === null) return 'stays';
    return loaded.get(section.heading) === section.body ? loads : 'held';
  }
  const last = proposals.find(p => p.heading === section.heading)?.status;
  if (last === 'open') return 'proposed';
  if (last === 'rejected') return 'rejected';
  return section.isBound ? 'bound' : 'new';
};

// What each session has of the note whole: the file that Claude Code loads, or the lines of a start, where
// its model takes them whole, as Codex's does, and the person trusts the hooks. Null for a short form.
const loadedBy = (harness, {path, rules, text = ''}, env) => {
  if (harness.rulesFolder) return byHeading(sectionsOf(readText(rulesFileOf(env))));
  if (!harness.contextMax || !givesWhole(harness, path, text)) return null;
  const session = sessionOf(env);
  return byHeading(SESSION_ID.test(session) && rulesGiven(session, env, 'me') ? rules : []);
};

// A file can open with settings, such as the files that it applies to. Claude Code reads `paths` alone.
const isBound = (text, harness) => {
  const settings = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1].trim() ?? '';
  if (harness.rulesFolder) return /^paths\s*:/m.test(settings);
  return settings !== '' && !/^(?:inclusion: *always|trigger: *always_on)\s*$/m.test(settings);
};

const fileState = async (api, env) => {
  const harness = callerOf([], env);
  const own = ownFilesOf(harness, env);
  if (own.length === 0)
    throw new Error('there is no file of rules of your own that this agent loads in every project');
  const note = await noteOf(api, 'me');
  if (note.path === null) throw new Error(NO_PERSON);
  const listed = jsonOf(
    await readOk(
      api,
      `/proposals?path=${encodeURIComponent(note.path)}`,
      'the proposals could not be read'
    )
  );
  const found = own.map(({path, text}) => ({
    ...{file: realpathSync(path), text},
    sections: sectionsOf(text).map(section => ({...section, isBound: isBound(text, harness)}))
  }));
  const times = new Map();
  for (const {heading} of found.flatMap(({sections}) => sections))
    times.set(heading, (times.get(heading) ?? 0) + 1);
  const against = {
    times,
    held: byHeading(note.rules),
    loaded: loadedBy(harness, note, env),
    loads: harness.rulesFolder ? 'ready' : 'offer',
    proposals: listed?.items ?? []
  };
  const files = found.map(({sections, ...file}) => ({
    ...file,
    sections: sections.map(section => ({
      ...section,
      stands: standOf(section, against),
      proposal: against.proposals.find(p => p.heading === section.heading)?.id
    }))
  }));
  return {harness, path: note.path, files, sections: files.flatMap(({sections}) => sections)};
};

const headingOf = name => (name.startsWith('## ') ? name : `## ${name}`).trim();

const chosen = (sections, {all, names}, takes) =>
  all
    ? sections.filter(s => s.stands === takes[0])
    : names.map(name => {
        const heading = headingOf(name);
        const section = sections.find(s => s.heading === heading);
        if (section === undefined) throw new Error(`no such section: ${heading}`);
        if (!takes.includes(section.stands)) {
          throw new Error(`${heading}: ${STANDS[section.stands]}`);
        }
        return section;
      });

const counted = n => `${n} section${n === 1 ? '' : 's'}`;

const show = async (api, out) => {
  for (const [name, whose] of [
    ['person', 'me'],
    ['team', 'team']
  ]) {
    const {path, rules} = await noteOf(api, whose);
    if (path === null) out(`${name}: ${NO_PERSON}`);
    else out(`${name}: ${path}${rules.length ? '' : ', with no rules yet'}`);
    for (const {heading} of rules) out(`  ${heading}`);
  }
  return 0;
};

// When the person was last shown what a cut costs in this session, and the sections they pick from.
const offerFile = env => join(cacheDir(env), 'sessions', `${sessionOf(env)}.cut-offer`);

const costOf = offered => {
  const characters = offered.reduce((sum, {from, to}) => sum + to - from, 0);
  const tokens = Math.max(10, Math.round(characters / CHARS_A_TOKEN / 10) * 10);
  return [
    '',
    `What a cut of the ${counted(offered.length)} above means:`,
    `- Today each session reads them twice, from the file and from the note: about ${tokens.toLocaleString('en-US')} tokens more.`,
    "- After it, a session whose start hooks don't run has none of them, as before the person approves the plugin's hooks, or after an update that changes them.",
    '- One that starts while the server is out of reach has the last copy this machine got.',
    'Tell the person all of this, and ask which of these to cut:',
    ...offered.map(({heading}, i) => `${i + 1}. ${heading}`),
    'They answer all, none, or the numbers, such as 1, 3. Nothing is cut on any other answer.'
  ];
};

const list = async (conn, {files, path, sections}, {env, now}, out) => {
  out(`note: ${path}`);
  const waits = sections.some(s => s.stands === 'proposed');
  const app = waits ? await appOf(conn, {env}) : null;
  for (const {file, text, sections} of files) {
    out(`file: ${file}`);
    if (sections.length === 0) {
      out('no `## ` section to import');
      continue;
    }
    for (const s of sections) {
      const where = s.stands === 'proposed' ? ` ${placeOf(app, s.proposal)}` : '';
      out(`${s.heading} (${s.to - s.from} characters): ${STANDS[s.stands]}${where}`);
    }
    const outside = text.length - sections.reduce((sum, s) => sum + s.to - s.from, 0);
    if (outside > 0) out(`outside any section: ${outside} characters, left in the file`);
  }
  const offered = sections.filter(s => s.stands === 'offer');
  if (offered.length) {
    const at = new Date(now).toISOString();
    writePrivate(offerFile(env), JSON.stringify({at, headings: offered.map(s => s.heading)}));
    for (const line of costOf(offered)) out(line);
  }
  return 0;
};

const propose = async (api, conn, {path, sections}, pick, env, out) => {
  const picked = chosen(sections, pick, ['new', 'rejected', 'bound']);
  if (picked.length === 0) {
    out('no section is left to propose');
    return 0;
  }
  const app = await appOf(conn, {env});
  let sent = 0;
  for (const {heading, body} of picked) {
    const answer = await api('/proposals', {method: 'POST', body: {path, heading, body}});
    if (answer?.status === 201) {
      ++sent;
      out(`proposed: ${heading}, to accept ${placeOf(app, jsonOf(answer.text)?.id)}`);
      continue;
    }
    if (answer === null) throw new Error(`${heading}: no answer from the server`);
    out(refusalOf(answer, heading).message);
    if (jsonOf(answer.text)?.code === 'tooManyProposals') break;
  }
  out(`${sent} of ${picked.length} proposed`);
  return sent === picked.length ? 0 : 1;
};

// The headings that the person's own answer to the list picks: the agent can say that they agreed, and its
// harness asks them nothing.
const answeredIn = (harness, {env, cwd}) => {
  const {at, headings} = jsonOf(readText(offerFile(env))) ?? {};
  const reader = readerOf(harness, env);
  const said = at && reader ? lastTypedSince(at, sessionHere(reader, cwd, env)) : '';
  if (!said)
    throw new Error(
      'nothing is cut: show the person the list of `rules.mjs import` with its cost, and run this again once they have answered'
    );
  const names = pickedIn(said, headings);
  if (names === null)
    throw new Error(
      `nothing is cut: the person's last message, "${oneLine(said).slice(0, 80)}", is not all, none, or numbers of the list. Ask them for one of these, and run this again once they have answered`
    );
  return names;
};

const cut = ({harness, files, sections}, pick, where, out) => {
  const stands = harness.rulesFolder ? 'ready' : 'offer';
  if (!sections.some(s => s.stands === stands) && pick.names.length === 0) {
    out('no section is ready to cut');
    return 0;
  }
  const names = harness.rulesFolder ? pick.names : answeredIn(harness, where);
  const picked = chosen(sections, {...pick, names}, [stands]);
  if (picked.length === 0) out(`${counted(0)} cut from ${files[0].file}`);
  for (const {file, text, sections} of files) {
    const gone = sections.filter(section => picked.includes(section));
    if (gone.length === 0) continue;
    let left = text;
    for (const {from, to} of gone.toSorted((a, b) => b.from - a.from))
      left = left.slice(0, from) + left.slice(to);
    writeFileSync(file, left);
    for (const {heading} of gone) out(`cut: ${heading}`);
    out(`${counted(gone.length)} cut from ${file}`);
  }
  rmSync(offerFile(where.env), {force: true});
  return 0;
};

const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

// The project of a note's working folder, or why there is none.
const projectFor = async (conn, api, cwd, env) => {
  if (!cwd) return {why: 'no transcript beside it says which checkout it is'};
  const top = topOf(cwd);
  if (!top)
    return {
      why: `its working folder, ${cwd}, is ${existsSync(cwd) ? 'no git checkout' : 'not on this machine'}`
    };
  try {
    return {project: (await projectAt(conn, top, api, env)).name};
  } catch (error) {
    return {why: error.message};
  }
};

const placeOfNote = (conn, api, note, env) => {
  if (note.global) return {global: true};
  return note.why ? {why: note.why} : projectFor(conn, api, note.cwd, env);
};

const labelOf = ({agent, project, global, why}) => {
  if (global) return `${agent}, for every project`;
  return project ? `${agent}, ${project}` : `${agent}, no project found, since ${why}`;
};

// The rank of a folder's place: an agent's folder for every project, then by project, then none.
const rankOf = ({global, project}) => {
  if (global) return 0;
  return project === undefined ? 2 : 1;
};

// By agent and project, the folders with none last; a number for each note, which the person's pick names.
const memory = async (conn, api, picks, env, now, out) => {
  const notes = allMemory(env);
  const elsewhere = claudeCodeElsewhere(env);
  const {notes: became} = readRecord(env, notes);
  const stands = await standingsOf(api, became);
  const folders = [];
  // A folder, and the working folder its notes name: Codex keeps every project's in one file.
  const keyOf = note => [note.folder, note.global ? '' : (note.scope ?? note.cwd)].join('\t');
  for (const key of new Set(notes.map(keyOf))) {
    const inside = notes.filter(note => keyOf(note) === key);
    const place = await placeOfNote(conn, api, inside[0], env);
    folders.push({folder: inside[0].folder, key, agent: inside[0].agent, notes: inside, ...place});
  }
  folders.sort(
    (a, b) =>
      a.agent.localeCompare(b.agent) ||
      rankOf(a) - rankOf(b) ||
      (a.project ?? '').localeCompare(b.project ?? '')
  );
  const listed = folders.flatMap(({notes}) => notes);
  const numbers = picks.map(word => {
    const n = Number(word);
    if (!Number.isInteger(n) || n < 1 || n > listed.length)
      throw new RangeError(`no note ${word} in the list, which runs from 1 to ${listed.length}`);
    return n;
  });
  if (numbers.length) {
    for (const n of [...new Set(numbers)].sort((a, b) => a - b)) {
      const note = listed[n - 1];
      out(`${n}. ${labelOf(folders.find(({key}) => key === keyOf(note)))}: ${note.file}`);
      out(note.text.trimEnd());
    }
    // The person picked these from the list, so they saw the rest of each folder too.
    const seen = numbers.map(n => listed[n - 1].folder);
    keepImports(env, seen, new Date(now).toISOString(), notes);
    return 0;
  }
  if (listed.length === 0) out('No agent keeps a memory of its own on this machine');
  else {
    const characters = listed.reduce((sum, note) => sum + note.text.length, 0);
    const tokens = Math.max(100, Math.round(characters / CHARS_A_TOKEN / 100) * 100);
    out(
      `The memory that agents keep of their own: ${plural(listed.length, 'note')} in ${plural(folders.length, 'folder')}, about ${tokens.toLocaleString('en-US')} tokens to read whole`
    );
  }
  let n = 0;
  for (const place of folders) {
    const {folder, notes} = place;
    out(`${labelOf(place)}: ${plural(notes.length, 'note')} in ${folder}`);
    for (const note of notes) {
      const {kind, day, about, file, from = file} = note;
      const name = from.slice(folder.length + 1).replace(/#entry-[0-9a-f]{8}$/, '');
      const mark = markOf(note, became[file], stands.get(file));
      out(`  ${++n}. ${kind || 'no kind'}, ${day}: ${oneLine(about)} (${name})${mark}`);
    }
  }
  if (elsewhere)
    out(
      `Claude Code keeps its memory in ${elsewhere}, by its autoMemoryDirectory setting, which this list does not read`
    );
  return 0;
};

const SETTLED = ['recorded', 'stale'];

const PROPOSAL_STANDS = {
  waits: ', waiting for you',
  rejected: ', rejected',
  gone: ', and its note holds no such rule'
};

// Claude Code's files are the person's to edit; another agent's memory is removed in that agent.
const REMOVED_IN = {
  [CODEX]: 'held in Codex, which rebuilds its memory from its sessions',
  [GOOSE]: 'ready to remove in Goose',
  [KIRO]: 'ready to remove in Kiro'
};
const readyIn = agent => (agent === CLAUDE_CODE ? 'ready to cut' : REMOVED_IN[agent]);

const TELL = {
  [CODEX]: 'in Codex, no note is removed alone, since it rebuilds its memory from its sessions:',
  [GOOSE]: 'in Goose, have it forget this one, which the account now holds:',
  [KIRO]: 'in Kiro, remove this one under /memories, which the account now holds:'
};

const takenAs = ({as, note, whose}) => {
  if (as) return `; settled as ${as}`;
  return note ? `; written in ${note}` : `; proposed for ${whose}`;
};

const markOf = (note, became, stand) => {
  if (became === undefined) return '';
  const taken = takenAs(became);
  if (isChanged(note, became)) return `${taken}, and changed since: take it again`;
  if (stand !== 'ready') return `${taken}${PROPOSAL_STANDS[stand]}`;
  return `${taken}${became.proposal ? ', accepted' : ''}: ${readyIn(note.agent)}`;
};

const proposalStand = (status, isHeld) => {
  if (status === 'open') return 'waits';
  if (status === 'rejected') return 'rejected';
  return isHeld ? 'ready' : 'gone';
};

// A rules note's proposals, and the rules it holds, by heading.
const rulesAt = async (api, path) => {
  const listed = jsonOf(
    await readOk(
      api,
      `/proposals?path=${encodeURIComponent(path)}`,
      'the proposals could not be read'
    )
  )?.items;
  const answer = await api(`/notes/${path}`);
  if (answer === null) throw new Error(`${path}: no answer from the server`);
  if (answer.status !== 200 && answer.status !== 404) throw refusalOf(answer, path);
  const held = byHeading(sectionsOf(answer.status === 200 ? answer.text : ''));
  return {listed: listed ?? [], held};
};

// A taken note is ready to cut once the account holds its words: a proposal, once its note holds the rule.
const standingsOf = async (api, became) => {
  const read = new Map();
  const stands = new Map();
  for (const [file, {proposal, path, heading}] of Object.entries(became)) {
    if (proposal === undefined) {
      stands.set(file, 'ready');
      continue;
    }
    if (!read.has(path)) read.set(path, await rulesAt(api, path));
    const {listed, held} = read.get(path);
    const status = listed.find(p => p.id === proposal)?.status;
    stands.set(file, proposalStand(status, held.has(heading)));
  }
  return stands;
};

// The notes the person picked, of those the account holds: each of Claude Code's files goes, and its
// index lines; another agent's is removed in that agent.
const cutMemory = async (api, {all, names}, env, out) => {
  const notes = allMemory(env);
  const {notes: became} = readRecord(env, notes);
  const stands = await standingsOf(api, became);
  const isReady = note => stands.get(note.file) === 'ready' && !isChanged(note, became[note.file]);
  const picked = all
    ? notes.filter(isReady)
    : names.map(name => {
        const note = notes.find(n => n.file === resolve(name));
        if (note === undefined)
          throw new RangeError(`${name} is no note of an agent's memory on this machine`);
        if (!isReady(note)) {
          const mark =
            markOf(note, became[note.file], stands.get(note.file)) || '; nothing filed from it';
          throw new Error(`nothing cut: ${note.file} is not ready${mark}`);
        }
        return note;
      });
  if (picked.length === 0) {
    out('no note is ready to cut');
    return 0;
  }
  const own = picked.filter(note => note.agent === CLAUDE_CODE);
  for (const note of picked.filter(note => note.agent !== CLAUDE_CODE))
    out(`${TELL[note.agent]} ${oneLine(note.about)}`);
  for (const note of own) {
    const lines = cutNote(note);
    out(`cut: ${note.file}${lines ? '' : ', which no line of MEMORY.md names'}`);
  }
  if (own.length === 0) return 0;
  dropRecord(
    env,
    own.map(note => note.file),
    notes
  );
  out(`${plural(own.length, 'note')} cut from Claude Code's memory`);
  return 0;
};

// What a note taken before does to the rule it became: replaces the proposal that waits, or changes the
// rule that the note holds.
const inPlaceOf = async (api, earlier, path, heading) => {
  if (earlier?.path !== path) return {};
  const {listed, held} = await rulesAt(api, path);
  const waits = listed.some(({id, status}) => id === earlier.proposal && status === 'open');
  return {
    ...(waits && {replaces: earlier.proposal}),
    ...(earlier.heading === heading &&
      held.has(heading) && {baseHash: ruleHashOf(held.get(heading))})
  };
};

// One note: a rule proposed, a fact appended to a note, or settled with no write.
const fileMemory = async (conn, api, {file, heading, project, note: target, as}, env, out) => {
  const notes = allMemory(env);
  const note = notes.find(n => n.file === resolve(file));
  if (note === undefined)
    throw new RangeError(`${file} is no note of an agent's memory on this machine`);
  const keep = became => keepRecord(env, note, became, notes);
  if (as) {
    keep({as});
    out(`settled as ${as}: ${note.file}`);
    return 0;
  }
  const head = headingOf(heading);
  const {body} = note;
  if (target) {
    const answer = await api('/notes/edit', {
      method: 'POST',
      body: {path: target, op: 'append', text: `\n${head}\n\n${body}\n`}
    });
    if (answer === null) throw new Error(`${target}: no answer from the server`);
    if (answer.status !== 200) {
      out(refusalOf(answer, target).message);
      return 1;
    }
    keep({note: target});
    out(`written: ${head}, in ${target}`);
    return 0;
  }
  let path = null;
  let whose = 'every project';
  if (typeof project === 'string') {
    whose = project;
    path = `projects/${whose}/feedback.md`;
  } else if (project) {
    const found = await placeOfNote(conn, api, note, env);
    if (found.project === undefined)
      throw new Error(
        `${note.file} has no project, since ${found.why ?? 'its agent keeps it for every project'}`
      );
    whose = found.project;
    path = `projects/${whose}/feedback.md`;
  } else {
    ({path} = await noteOf(api, 'me'));
    if (path === null) throw new Error(NO_PERSON);
  }
  const earlier = readRecord(env, notes).notes[note.file];
  const answer = await api('/proposals', {
    method: 'POST',
    body: {path, heading: head, body, ...(await inPlaceOf(api, earlier, path, head))}
  });
  if (answer === null) throw new Error(`${head}: no answer from the server`);
  if (answer.status !== 201) {
    out(refusalOf(answer, head).message);
    return 1;
  }
  const id = jsonOf(answer.text)?.id;
  keep({proposal: id, path, whose, heading: head});
  out(`proposed for ${whose}: ${head}, to accept ${placeOf(await appOf(conn, {env}), id)}`);
  return 0;
};

const PICKING = {words: Infinity, flags: ['all']};
const COMMANDS = {
  ...{show: {}, import: {}, propose: PICKING, cut: PICKING, memory: {words: Infinity}},
  'memory-file': {words: 1, values: ['heading', 'note', 'as'], either: ['project']},
  'memory-cut': PICKING
};

const optionsOf = (argv, env) => {
  const {command, opts} = commandOf(argv, COMMANDS, USAGE);
  const {_: names, all = false} = opts;
  if (command === 'memory-file') {
    const {heading, note, as, project = false} = opts;
    const refuse = () => {
      throw new TypeError(USAGE);
    };
    if (names.length !== 1) refuse();
    if (as !== undefined) {
      if (!SETTLED.includes(as) || heading !== undefined || project || note !== undefined) refuse();
    } else {
      if (heading === undefined || (project && note !== undefined)) refuse();
      if (typeof project === 'string' && !PROJECT.test(project)) refuse();
    }
    return {command, file: names[0], heading, note, as, project};
  }
  const isNamed = names.length > 0;
  // Only in Claude Code does a cut cost no session a rule, so elsewhere the person picks, never the call.
  const isAnswered = command === 'cut' && !callerOf([], env).rulesFolder;
  if (COMMANDS[command] === PICKING && (isAnswered ? all || isNamed : all === isNamed))
    throw new TypeError(USAGE);
  return {command, all, names};
};

export const run = async (
  argv,
  {env = process.env, cwd = process.cwd(), now = Date.now(), out = text => console.log(text)} = {}
) => {
  if (asksHelp(argv)) {
    out(USAGE);
    return 0;
  }
  const pick = optionsOf(argv, env);
  // Some of these send nothing, or write before they send.
  stopInSandbox(env);
  const conn = keyedConnection(env);
  const api = (path, o = {}) => request(conn, path, {...o, env});
  if (pick.command === 'show') return show(api, out);
  if (pick.command === 'memory') return memory(conn, api, pick.names, env, now, out);
  if (pick.command === 'memory-file') return fileMemory(conn, api, pick, env, out);
  if (pick.command === 'memory-cut') return cutMemory(api, pick, env, out);
  const state = await fileState(api, env);
  if (pick.command === 'import') return list(conn, state, {env, now}, out);
  if (pick.command === 'cut') return cut(state, pick, {env, cwd}, out);
  return propose(api, conn, state, pick, env, out);
};

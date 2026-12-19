// Only a person accepts a rule, so a section leaves the person's own file, such as `CLAUDE.md`, only once
// their note holds its text and this machine has a copy of it that the agent loads.

import {realpathSync, writeFileSync} from 'node:fs';
import {rulesFileOf} from './account-rules.mjs';
import {asksHelp, commandOf} from './args.mjs';
import {readText} from './common.mjs';
import {callerOf} from './harness.mjs';
import {appOf, jsonOf, refusalOf, keyedConnection, request} from './http.mjs';
import {ownFilesOf} from './sessions/index.mjs';

export const USAGE = `usage:
  rules.mjs show                                the notes above the project, and the rules each holds
  rules.mjs import                              where each section of the person's own files stands
  rules.mjs propose (--all | "<heading>" ...)   propose sections for the person's note
  rules.mjs cut (--all | "<heading>" ...)       cut the sections the agent loads from the note`;

const FENCE = /^ {0,3}(`{3,}|~{3,})([^`]*)$/;

export const sectionsOf = text => {
  const sections = [];
  let open = null;
  let fence = null;
  const close = at => {
    if (open === null) return;
    const body = text.slice(open.start, at).replace(/\r\n/g, '\n').trim();
    sections.push({heading: open.heading, body, from: open.from, to: at});
    open = null;
  };
  for (const {0: whole, index} of text.matchAll(/[^\n]+\n?|\n/g)) {
    const line = whole.trimEnd();
    const mark = FENCE.exec(line);
    if (fence !== null) {
      const closes = mark?.[1].startsWith(fence) && mark[2].trim() === '';
      if (closes) fence = null;
      continue;
    }
    if (mark !== null) fence = mark[1];
    if (!/^#{1,2} \S/.test(line)) continue;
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
  stays:
    'accepted: it stays in the file too, since this agent keeps no copy of the note on this machine',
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
  return {path: body.path, rules: sectionsOf(await readOk(api, `/notes/${body.path}`, what))};
};

const NO_PERSON =
  "this key is no person's, so it has no rules note: pair the machine with a key of your own";

const standOf = (section, {times, held, loaded, proposals}) => {
  if (times.get(section.heading) > 1) return 'twice';
  if (section.body === '') return 'empty';
  if (held.has(section.heading)) {
    if (held.get(section.heading) !== section.body) return 'differs';
    if (loaded === null) return 'stays';
    return loaded.get(section.heading) === section.body ? 'ready' : 'held';
  }
  const last = proposals.find(p => p.heading === section.heading)?.status;
  if (last === 'open') return 'proposed';
  if (last === 'rejected') return 'rejected';
  return section.isBound ? 'bound' : 'new';
};

// Kiro's files can open with settings, such as the files that one applies to.
const isBound = text => {
  const settings = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1].trim() ?? '';
  return settings !== '' && !/^inclusion: *always$/.test(settings);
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
    sections: sectionsOf(text).map(section => ({...section, isBound: isBound(text)}))
  }));
  const times = new Map();
  for (const {heading} of found.flatMap(({sections}) => sections))
    times.set(heading, (times.get(heading) ?? 0) + 1);
  const against = {
    times,
    held: byHeading(note.rules),
    // The others have the note from the server as each session starts, so one in an outage has none of it.
    loaded: harness.rulesFolder ? byHeading(sectionsOf(readText(rulesFileOf(env)))) : null,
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
  return {path: note.path, files, sections: files.flatMap(({sections}) => sections)};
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

const list = async (conn, {files, path, sections}, env, out) => {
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

// Only Claude Code's sections come to be ready, and it has one file.
const cut = ({files: [{file, text}], sections}, pick, out) => {
  const picked = chosen(sections, pick, ['ready']);
  if (picked.length === 0) {
    out('no section is ready to cut');
    return 0;
  }
  let left = text;
  for (const {from, to} of picked.toSorted((a, b) => b.from - a.from)) {
    left = left.slice(0, from) + left.slice(to);
  }
  writeFileSync(file, left);
  for (const {heading} of picked) out(`cut: ${heading}`);
  out(`${counted(picked.length)} cut from ${file}`);
  return 0;
};

const PICKING = {words: Infinity, flags: ['all']};
const COMMANDS = {show: {}, import: {}, propose: PICKING, cut: PICKING};

const optionsOf = argv => {
  const {command, opts} = commandOf(argv, COMMANDS, USAGE);
  const {_: names, all = false} = opts;
  if (COMMANDS[command] === PICKING && all === names.length > 0) throw new TypeError(USAGE);
  return {command, all, names};
};

export const run = async (argv, {env = process.env, out = text => console.log(text)} = {}) => {
  if (asksHelp(argv)) {
    out(USAGE);
    return 0;
  }
  const pick = optionsOf(argv);
  const conn = keyedConnection(env);
  const api = (path, o = {}) => request(conn, path, {...o, env});
  if (pick.command === 'show') return show(api, out);
  const state = await fileState(api, env);
  if (pick.command === 'import') return list(conn, state, env, out);
  if (pick.command === 'cut') return cut(state, pick, out);
  return propose(api, conn, state, pick, env, out);
};

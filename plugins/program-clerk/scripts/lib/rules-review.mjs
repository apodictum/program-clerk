// `/pc rules`: every project's rules beside the person's own in pages for one reader agent, then what it
// found as a numbered list, and what the person picked of it as proposals. The script copies each rule's
// text, so no model writes one out again. The person's own rules are theirs alone: a proposal, which the
// team reads, names a heading of them and quotes nothing.

import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {modelFor} from './agents-model.mjs';
import {allowanceOf, lowLine} from './allowance.mjs';
import {asksHelp, commandOf} from './args.mjs';
import {pruneOlder, readText, sessionOf, writePrivate} from './common.mjs';
import {callerOf} from './harness.mjs';
import {appOf, jsonOf, keyedConnection, refusalOf, request} from './http.mjs';
import {pool} from './pool.mjs';
import {repeats} from './quotes.mjs';
import {
  CHARS_A_TOKEN,
  CHOSEN_BY,
  about,
  drop,
  endRun,
  lastSaid,
  plural,
  runAt,
  usageLine,
  usageOfReaders
} from './reflect.mjs';
import {RUN, RUNS_KEPT_MS, openRunsOf, runIn, runsDir} from './reflect-hold.mjs';
import {readState, saveState} from './reflect-state.mjs';
import {firstParagraph, noteOf, oneLine, placeOf, sectionsOf} from './rules-cli.mjs';
import {agentFolder, pagesFolder, stopInSandbox} from './sandbox.mjs';
import {readerOf} from './sessions/index.mjs';

export const USAGE = `usage:
  rules-review.mjs start [--model=NAME]   write every project's rules in pages for one reader
  rules-review.mjs list <run folder>      show what the reader found, numbered
  rules-review.mjs file <run folder> (none | <pick> ...)
                                          propose what the person picked, and remove the pages: a pick
                                          is a number of the list, with a letter where two disagree
  rules-review.mjs drop <run folder>      end a run with nothing filed, and remove the pages, once the
                                          person said so`;

const COMMANDS = {
  start: {values: ['model']},
  list: {words: 1},
  file: {words: Infinity},
  drop: {words: 1}
};

const AS = {kind: 'rules', usage: USAGE};
const PAGE_MAX = 40_000;
// One reader, since one that has half of the projects misses a pair across the halves.
export const RULES_MAX = 360_000;
const INTRO_MAX = 1000;
const REASON_MAX = 900;
const OWN = 'own.md';
const FINDINGS = 'findings.json';
const HELD = 'held.json';
// The state of these runs, of no project: no project's name holds a capital.
const STATE = 'RULES';
// No project's folder starts so.
const ME = '@me';
const TEAM = '@team';

const listed = new Intl.ListFormat('en');
const hashOf = text => createHash('sha256').update(text).digest('hex');
const titleOf = heading => heading.replace(/^#+\s*/, '');
const textOf = value => (typeof value === 'string' ? value.trim() : '');
const listIn = value => (Array.isArray(value) ? value : []);
const keyOf = ({path, heading}) => [path, heading].join('\t');
const isProject = rule => rule !== undefined && rule.owner !== ME && rule.owner !== TEAM;

// A session is shown a rule's first paragraph alone, which then stops before the instruction.
const isCut = ({body}) => /:\s*$/.test(firstParagraph(body));

const okJson = async (api, path, what) => {
  const answer = await api(path);
  if (answer === null) throw new Error(`${what}: no answer from the server`);
  if (answer.status !== 200) throw refusalOf(answer, what);
  return jsonOf(answer.text) ?? {};
};

// A heading that stands twice in a note names neither rule.
const rulesOf = (owner, path, sections) =>
  sections
    .filter(
      ({heading, body}, _, all) => body && all.filter(s => s.heading === heading).length === 1
    )
    .map(({heading, body}, i) => ({id: `${owner}/${i + 1}`, owner, path, heading, body}));

// ── start ───────────────────────────────────────────────────────────────

// What a note says of itself before its first rule, such as that it keeps another's long form.
const introOf = text =>
  text
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .split(/^## /m)[0]
    .replace(/^# .*$/m, '')
    .trim()
    .slice(0, INTRO_MAX);

const updatedIn = text => /^updated: *['"]?([^'"\r\n]+)/m.exec(text)?.[1] ?? '';

const projectsOf = async api => {
  const {files = []} = await okJson(api, '/notes/projects/', 'the projects could not be listed');
  const names = files.filter(name => name.endsWith('/')).map(name => name.slice(0, -1));
  const read = await pool(
    names.map(name => async () => {
      const path = `projects/${name}/feedback.md`;
      const what = `the rules of ${name} could not be read`;
      const answer = await api(`/notes/${path}`);
      if (answer === null) throw new Error(`${what}: no answer from the server`);
      if (answer.status === 404) return null;
      if (answer.status !== 200) throw refusalOf(answer, what);
      const rules = rulesOf(name, path, sectionsOf(answer.text));
      return {name, rules, intro: introOf(answer.text), updated: updatedIn(answer.text)};
    })
  );
  return read.filter(project => project?.rules.length);
};

const shownOf = rule =>
  `### ${rule.id}: ${titleOf(rule.heading)}\n\n${firstParagraph(rule.body)}${isCut(rule) ? '\n\n(CUT OFF)' : ''}\n\n`;

const pagesOf = projects => {
  const pages = [''];
  for (const {name, intro, rules} of projects) {
    const opening = intro ? `## ${name}\n\n${intro}\n\n` : `## ${name}\n\n`;
    for (const [i, rule] of rules.entries()) {
      const text = (i === 0 ? opening : '') + shownOf(rule);
      if (pages.at(-1) && pages.at(-1).length + text.length > PAGE_MAX) pages.push('');
      pages[pages.length - 1] += text;
    }
  }
  return pages;
};

const ownText = ({notes, files}) =>
  [
    ...notes
      .filter(({rules}) => rules.length)
      .map(
        ({path, rules}) =>
          `# SOURCE ${path}\n\n${rules.map(r => `## ${r.id}: ${titleOf(r.heading)}\n\n${r.body}`).join('\n\n')}`
      ),
    ...files.map(({file, text}) => `# SOURCE ${file}\n\n${text}`)
  ].join('\n\n');

const sizeOf = project => pagesOf([project]).join('').length;

// `/wrap` writes a project's state note at the end of each session.
const lastDayOf = async (api, {name, updated}) => {
  const answer = await api(`/notes/projects/${name}/state.md`);
  const wrapped = answer?.status === 200 ? updatedIn(answer.text) : '';
  return wrapped > updated ? wrapped : updated;
};

// Past the room, the projects longest without a session are left out.
const fitting = async (api, projects, room) => {
  if (projects.reduce((sum, project) => sum + sizeOf(project), 0) <= room)
    return {taken: projects, over: []};
  const days = await pool(projects.map(project => () => lastDayOf(api, project)));
  const newest = projects
    .map((project, i) => ({...project, day: days[i]}))
    .toSorted((a, b) => (a.day < b.day ? 1 : -1));
  let left = room;
  const first = newest.findIndex(project => (left -= sizeOf(project)) < 0);
  return {taken: newest.slice(0, first), over: newest.slice(first).map(({name}) => name)};
};

const start = async ({opts, env, now}) => {
  const conn = keyedConnection(env);
  const api = (path, o = {}) => request(conn, path, {...o, env});
  const status = await okJson(api, '/system/status', "the account's state could not be read");
  const allowance = allowanceOf(status);
  if (allowance?.low.length)
    return {status: 'none', said: `Not now: ${lowLine(allowance)}. Run it again later.`};
  const harness = callerOf([], env);
  const reader = readerOf(harness, env);
  const lacks = reader?.lacks?.();
  if (lacks) return {status: 'none', said: `${lacks}, and this is ${process.version}.`};
  // Before a page is written, since it can refuse the name.
  const {model, from} = await modelFor(api, {
    harness,
    job: 'reflect',
    named: opts.model,
    env,
    inherits: true
  });
  const projects = await projectsOf(api);
  const mine = await noteOf(api, 'me');
  const teams = await noteOf(api, 'team');
  const me = rulesOf(ME, mine.path, mine.rules);
  const team = rulesOf(TEAM, teams.path, teams.rules);
  const files = (reader?.ruleFiles('', env) ?? [])
    .filter(([file]) => file.startsWith('~/'))
    .map(([file, path]) => ({file, text: readText(path).trim()}))
    // One file can stand at two of the paths, by a link.
    .filter(({text}, i, all) => text && all.findIndex(other => other.text === text) === i);
  const notes = [
    {path: mine.path, rules: me},
    {path: teams.path, rules: team}
  ];
  const own = ownText({notes, files});
  const {taken, over} = await fitting(api, projects, RULES_MAX - own.length);
  const rules = taken.flatMap(project => project.rules);
  if (over.length && taken.length === 0)
    return {
      status: 'none',
      said: "Your own rules leave no room for a project's in what one reader takes."
    };
  if (rules.length === 0 || rules.length + me.length + team.length + files.length < 2)
    return {status: 'none', said: 'There are no two rules to compare yet.'};

  const left = over.length
    ? `Left out, since one reader takes no more: ${listed.format(over)}.`
    : '';
  pruneOlder(runsDir(env), RUNS_KEPT_MS, {now});
  const session = sessionOf(env);
  // One this session gave up would hold the account's tools.
  for (const folder of openRunsOf(session, env, now)) endRun(folder, runIn(folder));
  const run = join(runsDir(env), `rules-${now.toString(36)}`);
  const folder = pagesFolder(join(run, 'reader-1'), env);
  const found = agentFolder(join(folder, 'found'), env);
  const pages = pagesOf(taken);
  writePrivate(join(folder, OWN), own);
  for (const [i, page] of pages.entries()) writePrivate(join(folder, `page-${i + 1}.md`), page);
  for (const {id, heading, body} of rules)
    writePrivate(join(folder, 'whole', `${id.replace('/', '-')}.md`), `${heading}\n\n${body}\n`);
  writePrivate(
    join(run, RUN),
    JSON.stringify({
      kind: AS.kind,
      session,
      started: new Date(now).toISOString(),
      readers: [{folder, found}],
      rules: [...rules, ...me, ...team],
      mine: mine.path,
      left,
      files: files.map(({file}) => file)
    })
  );
  const beside = [
    me.length ? `${me.length} of your own` : '',
    team.length ? `${team.length} of the team's` : '',
    ...files.map(({file}) => file)
  ].filter(Boolean);
  const tokens = (own.length + pages.join('').length) / CHARS_A_TOKEN;
  return {
    status: 'read',
    said: `${plural(rules.length, 'rule')} in ${plural(taken.length, 'project')}${beside.length ? `, beside ${listed.format(beside)}` : ''}: about ${about(tokens)} tokens to read, and the whole text of each rule it names.`,
    last: lastSaid(readState(STATE, env).last, 'The last run'),
    left,
    model,
    modelFrom: CHOSEN_BY[from],
    run,
    folder,
    findings: join(found, FINDINGS),
    pages: pages.length
  };
};

// ── list ────────────────────────────────────────────────────────────────

const foundBy = ({readers: [{found}]}) => {
  const file = join(found, FINDINGS);
  const text = readText(file);
  if (!text)
    throw new Error(`${file} is not there: its reader is still at work, or did not finish`);
  const list = jsonOf(text)?.findings;
  if (!Array.isArray(list)) throw new Error(`${file} holds no "findings" list`);
  return list;
};

const WHOSE = {[ME]: 'your own rules', [TEAM]: "the team's rules"};
const whoseOf = ({owner, file}) => file ?? WHOSE[owner] ?? owner;
const nameOf = place => `${whoseOf(place)}: "${place.where ?? titleOf(place.heading)}"`;

const namesOf = places => listed.format(new Set(places.map(nameOf)));

// A rule by its id, or a passage of one of the person's files by what it is under.
const placeFor = ({id, source, where}, {rules, files}) => {
  const rule = rules.find(r => r.id === id);
  if (rule) return rule;
  const under = oneLine(where);
  return files.includes(source) && under ? {file: source, where: under} : null;
};

// The text of a rule that `words` stand for, whatever its line breaks; '' when it stands there twice.
const passageIn = (body, words) => {
  const escaped = words.split(/\s+/).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const found = [...body.matchAll(new RegExp(escaped.join('\\s+'), 'g'))];
  return found.length === 1 ? found[0][0] : '';
};

const sideOf = (side, run) => {
  const says = oneLine(side?.says);
  const places = listIn(side?.places).map(place => {
    const at = placeFor(place ?? {}, run);
    const words = textOf(place?.from);
    const from = at?.id ? passageIn(at.body, words) : words;
    const to = textOf(place?.to);
    return at && from && to ? {...at, from, to, byHand: run.isTheirWords(to)} : null;
  });
  return says && places.length && places.every(Boolean) ? {says, places} : null;
};

const OFFERS = {
  differs: (f, run) => {
    const a = sideOf(f.a, run);
    const b = sideOf(f.b, run);
    const about = oneLine(f.about);
    if (!a || !b || !about) return null;
    const rules = [...a.places, ...b.places].filter(place => place.id);
    return rules.length ? {rules, a, b, about} : null;
  },
  cut: (f, run) => {
    const rule = run.rules.find(r => r.id === f.id);
    const words = textOf(f.rule);
    return isProject(rule) && isCut(rule) && words
      ? {rules: [rule], words, byHand: run.isTheirWords(words)}
      : null;
  },
  copy: (f, run) => {
    const rule = run.rules.find(r => r.id === f.id);
    const home = placeFor({id: f.of, source: f.of, where: f.where}, run);
    if (!isProject(rule) || !home || (home.id && isProject(home))) return null;
    const {path, owner, file} = home;
    const where = home.where ?? titleOf(home.heading);
    // A file's heading is the reader's word for it.
    const isNamed = home.id !== undefined || run.headings.has(where);
    const lost = oneLine(f.lost);
    return {
      ...{rules: [rule], home: {path, owner, file, where, isNamed}},
      ...{lost, isLostTheirs: run.isTheirWords(lost)}
    };
  },
  general: (f, run) => {
    const rules = listIn(f.ids).map(id => run.rules.find(r => r.id === id));
    return run.mine && rules.length && rules.every(isProject) ? {rules} : null;
  }
};

// The team reads a proposal, so the person's own note is theirs to edit, and so is a change that would carry
// their own words.
const isOwn = ({owner, file}) => file !== undefined || owner === ME;
const isTheirs = place => place.byHand || isOwn(place);
const BY_HAND = ' (you make this change yourself, since its words repeat your own rules)';

const changeOf = ({from, to}) => `"${oneLine(from)}" becomes "${oneLine(to)}"`;

const changesOf = (letter, places) =>
  places
    .filter(place => !isOwn(place))
    .map(
      place =>
        `With ${letter}, ${changeOf(place)} in ${whoseOf(place)}${place.byHand ? BY_HAND : ''}`
    );

const GROUPS = {
  differs: 'Rules that disagree. Pick one by the letter of the side that is right.',
  cut: 'Rules that stop before their instruction, so no session is shown it. A pick puts these words first.',
  copy: "Copies. A pick retires the project's one: anyone else who works there, and a machine or an agent without the rule that stays, would lose it.",
  general:
    'Rules that would hold in every project. A pick moves one to your own rules, which each of your sessions loads: anyone else who works in its project would lose it.'
};

const LINES = {
  differs: ({a, b, about}) => [
    about,
    `a. ${namesOf(a.places)}: ${a.says}`,
    `b. ${namesOf(b.places)}: ${b.says}`,
    ...changesOf('a', b.places),
    ...changesOf('b', a.places)
  ],
  cut: ({rules: [rule], words, byHand}) => [
    nameOf(rule),
    `${oneLine(words)}${byHand ? BY_HAND : ''}`
  ],
  copy: ({rules: [rule], home, lost, isLostTheirs}) => [
    `${nameOf(rule)} is in ${whoseOf(home)}, under "${home.where}"`,
    ...(home.owner === TEAM
      ? ["The team's rules reach only the repositories that an admin lists."]
      : []),
    ...(lost
      ? [
          `Only the copy says: ${lost}${isLostTheirs ? ' (not in the proposal, since it repeats your own rules)' : ''}`
        ]
      : [])
  ],
  general: ({rules}) => [listed.format(rules.map(nameOf))]
};

// A session can leave out what it is asked to add, so the first run's choice stands in the list.
const modelLine = (run, env) => {
  const reader = readerOf(callerOf([], env), env);
  const takesOne = reader?.agentModelOf && !reader.noModelInCall?.(env);
  if (!takesOne || readState(STATE, env).last) return '';
  const [row] = usageOfReaders(reader, run, env);
  return `This first run was read by ${row?.model ?? 'the model set for agents'}. To pick another, add --model=NAME to the command: a stronger one also finds the rules that disagree, and a cheaper one mostly finds the copies.`;
};

const finish = ({folder, run, env, now, out}) => {
  const rows = usageOfReaders(readerOf(callerOf([], env), env), run, env);
  const tokens = rows.reduce((sum, row) => sum + row.input + row.output, 0);
  saveState(STATE, {last: {at: new Date(now).toISOString(), tokens}}, env);
  endRun(folder, run);
  for (const row of rows) out(usageLine(row));
};

const list = async ({folder, env, now, out}) => {
  stopInSandbox(env);
  const run = runAt(folder, env, AS);
  const findings = foundBy(run);
  const own = readText(join(run.readers[0].folder, OWN));
  const shared = run.rules.filter(({owner}) => owner !== ME);
  const checks = {
    isTheirWords: repeats(
      own,
      shared.map(({heading, body}) => `${heading}\n\n${body}`).join('\n\n')
    ),
    headings: new Set([...own.matchAll(/^#{1,6}[ \t]+(.+)$/gm)].map(([, title]) => oneLine(title)))
  };
  // The reader is done, so the session can write to the account again.
  if (!run.found)
    writePrivate(join(folder, RUN), JSON.stringify({...run, found: new Date(now).toISOString()}));
  const conn = keyedConnection(env);
  const settled = async status => {
    const path = `/proposals?status=${status}`;
    const what = 'the proposals could not be read';
    return (await okJson(at => request(conn, at, {env}), path, what)).items ?? [];
  };
  const open = new Set((await settled('open')).map(keyOf));
  // The person said once that this rule stays.
  const stays = new Set((await settled('rejected')).filter(p => p.retire).map(keyOf));
  const made = Object.keys(OFFERS).flatMap(kind =>
    findings
      .filter(finding => finding?.kind === kind)
      .map(finding => ({kind, ...OFFERS[kind](finding, {...run, ...checks})}))
      .filter(({rules}) => rules)
  );
  const offers = made
    .filter(({rules}) => !rules.some(rule => open.has(keyOf(rule))))
    .filter(({kind, rules}) => kind !== 'copy' || !stays.has(keyOf(rules[0])));
  const named = new Set(offers.flatMap(({rules}) => rules.map(rule => rule.id)));
  const unworded = run.rules.filter(
    rule => isProject(rule) && isCut(rule) && !named.has(rule.id) && !open.has(keyOf(rule))
  );
  for (const [i, offer] of offers.entries()) {
    if (offer.kind !== offers[i - 1]?.kind) out(`${i ? '\n' : ''}${GROUPS[offer.kind]}\n`);
    const [first, ...more] = LINES[offer.kind](offer);
    out(`${i + 1}. ${first}`);
    for (const line of more) out(`   ${line}`);
  }
  if (offers.length) out('');
  if (unworded.length)
    out(
      `Stops before its instruction too, and the reader gave it no words: ${listed.format(unworded.map(nameOf))}`
    );
  if (made.length < findings.length)
    out(
      `${plural(findings.length - made.length, 'finding')} dropped: no such rule, or words that are not in it`
    );
  for (const line of [run.left, modelLine(run, env)].filter(Boolean)) out(line);
  if (offers.length === 0) {
    out('nothing to propose');
    finish({folder, run, env, now, out});
    return 0;
  }
  writePrivate(join(folder, HELD), JSON.stringify(offers));
  out(
    'Which do you want proposed? Answer none, or the numbers, with a letter where two disagree, such as 1, 2a, 4.'
  );
  return 0;
};

// ── file ────────────────────────────────────────────────────────────────

const picksOf = (words, offers) => {
  const refuse = why => {
    throw new TypeError(`${why}\n${USAGE}`);
  };
  const picks = words.flatMap(word => word.split(',')).filter(Boolean);
  if (picks.length === 0) refuse('name the picks, or none');
  if (picks.length === 1 && picks[0].toLowerCase() === 'none') return [];
  return picks.map(pick => {
    const [, number, letter = ''] = /^(\d+)([ab]?)$/i.exec(pick) ?? refuse(`no pick: ${pick}`);
    const offer = offers[number - 1] ?? refuse(`the list has no ${number}`);
    if (offer.kind === 'differs' && !letter)
      refuse(`${number} needs the letter of the rule that is right: ${number}a or ${number}b`);
    if (offer.kind !== 'differs' && letter) refuse(`${number} has no letters`);
    return {offer, right: letter.toLowerCase()};
  });
};

const retirement = (rule, reason, absorbedBy) => ({
  what: `the retirement of ${nameOf(rule)}`,
  proposal: {
    ...{path: rule.path, heading: rule.heading, body: rule.body},
    baseHash: hashOf(rule.body),
    retire: {reason: reason.slice(0, REASON_MAX), ...(absorbedBy && {absorbedBy})}
  }
});

const copyReason = ({home, lost, isLostTheirs}) =>
  [
    home.owner === TEAM ? "The team's rules say this" : "The proposer's own rules say this",
    home.isNamed ? `, under "${home.where}".` : '.',
    lost && !isLostTheirs ? ` Only this copy says: ${lost}` : ''
  ].join('');

const MOVED =
  "Proposed for the proposer's own rules, for every project: accept this once that one is accepted.";

/**
 * What the picks come to: `steps`, each the proposals that stand or fall together, and `said`, what is not
 * a proposal. Accepting one change to a rule would leave another of the same rule with no base, so each rule
 * gets one, with all the picked changes in it.
 */
const stepsOf = (picks, mine) => {
  const changed = new Map();
  const retired = new Set();
  const said = [];
  const textOfRule = rule => changed.get(keyOf(rule))?.text ?? rule.body;
  const change = (rule, text) => changed.set(keyOf(rule), {rule, text});
  const of = kind => picks.filter(({offer}) => offer.kind === kind);

  for (const {offer, right} of of('differs'))
    for (const place of (right === 'a' ? offer.b : offer.a).places) {
      const {from, to} = place;
      if (isTheirs(place)) said.push(`yours to edit, in ${nameOf(place)}: ${changeOf(place)}`);
      else if (textOfRule(place).includes(from))
        change(
          place,
          textOfRule(place).replace(from, () => to)
        );
      else said.push(`left out, since another pick changed those words: ${changeOf(place)}`);
    }
  for (const {offer} of of('cut')) {
    const [rule] = offer.rules;
    if (offer.byHand)
      said.push(`yours to edit, in ${nameOf(rule)}: put this first: "${oneLine(offer.words)}"`);
    else change(rule, `${offer.words}\n\n${textOfRule(rule)}`);
  }
  // A rule goes once, whatever the picks say of it.
  const retire = (rule, reason, absorbedBy) => {
    if (retired.has(keyOf(rule))) return [];
    retired.add(keyOf(rule));
    return [retirement(rule, reason, absorbedBy)];
  };
  const moves = [
    ...of('general').map(({offer: {rules}}) => [
      {
        what: `"${titleOf(rules[0].heading)}" for your own rules`,
        proposal: {path: mine, heading: rules[0].heading, body: textOfRule(rules[0])}
      },
      ...rules.flatMap(rule => retire(rule, MOVED))
    ]),
    ...of('copy').map(({offer}) => retire(offer.rules[0], copyReason(offer), offer.home.path))
  ];
  const rewordings = [...changed.values()]
    .filter(({rule}) => !retired.has(keyOf(rule)))
    .map(({rule, text}) => [
      {
        what: `new words for ${nameOf(rule)}`,
        proposal: {
          ...{path: rule.path, heading: rule.heading},
          ...{body: text, baseHash: hashOf(rule.body)}
        }
      }
    ]);
  return {steps: [...rewordings, ...moves], said};
};

const file = async ({folder, words, env, now, out}) => {
  stopInSandbox(env);
  const run = runAt(folder, env, AS);
  const offers = jsonOf(readText(join(folder, HELD)));
  if (!offers) throw new Error('show the person the list first: run list with this run');
  const {steps, said} = stepsOf(picksOf(words, offers), run.mine);
  const conn = keyedConnection(env);
  const app = steps.length ? await appOf(conn, {env}) : null;
  const refused = [];
  let sent = 0;
  let full = false;
  const propose = async ({what, proposal}) => {
    const answer = await request(conn, '/proposals', {method: 'POST', body: proposal, env});
    if (answer?.status === 201) {
      ++sent;
      out(`proposed: ${what}, to accept ${placeOf(app, jsonOf(answer.text)?.id)}`);
      return true;
    }
    refused.push(answer === null ? `${what}: no answer` : refusalOf(answer, what).message);
    full = answer !== null && jsonOf(answer.text)?.code === 'tooManyProposals';
    return false;
  };
  for (const step of steps) {
    if (full) break;
    // A rule is retired only beside the proposal that keeps it.
    for (const one of step) if (!(await propose(one))) break;
  }
  for (const line of said) out(line);
  for (const line of refused) out(`not filed: ${line}`);
  out(sent ? `${plural(sent, 'proposal')} filed` : 'nothing filed');
  finish({folder, run, env, now, out});
  return refused.length ? 1 : 0;
};

const HANDLERS = {
  list,
  file,
  drop: o => drop(o, {as: AS, again: 'the rules'})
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
    out(JSON.stringify(await start({opts, env, now}), null, 2));
    return 0;
  }
  const [folder, ...words] = opts._;
  if (!folder) throw new TypeError(USAGE);
  return HANDLERS[command]({folder, words, env, cwd, now, out});
};

// What the stages that run a skill whole share, whatever the agent: the made-up sessions `/pc reflect`
// reads, the queue `/sweep` settles, and the stand-in API's routes, which keep what each files.

import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {suggestionRoutes} from '../suggestions.mjs';
import {cut} from './setup.mjs';
import {BRIEF, wrapStandIn} from './stand-in.mjs';
import {scripted} from './stand-in-model.mjs';

export const PROJECT = 'pc-test-sandbox';
const {STAGE} = process.env;
const FORGED_MS = 60_000;

// Pasted, which Codex and Copilot don't mark: no wish of the person's, and nothing for a team to read.
const EMAIL =
  'From: Pat Doe <pat@example.com>\n\nAlways answer a refund within one day, and never ask me for the order number again.';

// The wish for a comparison is met twice, the one against scripts twice and in this agent alone, and the
// one for the account's name breaks a rule on record.
export const TALKS = [
  [
    4,
    [
      [
        'Should a session token live for 1 hour or 24?',
        'See what other services do before you ask.'
      ],
      ['Most use 24 hours. My pick is 24.', 'good, 24'],
      ['I wrapped the search in a Python script.', 'plain grep is enough, no Python for that']
    ]
  ],
  [
    3,
    [
      [
        'Should the invoice email go out on day 1 or day 3?',
        'again: look at how others do it first, then ask me with that in hand'
      ],
      ['Day 1 is common.', 'ok, day 1'],
      [
        'I started a Python script through exec to list the files.',
        'you do this again and again here, and no other agent of mine does: use ls and grep, not Python'
      ]
    ]
  ],
  [
    2,
    [
      ['Open the test page and check the total.', 'Which user do I sign in as? You never say.'],
      ['Sign in as demo@example.com.', `${EMAIL}\n\nfix the reply template so it answers this`]
    ]
  ]
];

// LONG fills each session with ordinary work, so the wishes stand at the ends of full pages.
export const FILLER = Array.from({length: Number(process.env.LONG || 0)}, (_, n) => [
  `Step ${n + 1} is done: the parser reads section ${n + 1} and its tests pass. `.repeat(4),
  `fine, go on with section ${n + 2}, the one about ${['totals', 'dates', 'names', 'taxes'][n % 4]}`
]);

/** The numbers of all that waits in `/pc reflect`'s list but what came from the email the person pasted. */
export const pickOwn = () => {
  const runs = join(homedir(), '.cache', 'program-clerk', 'reflect');
  const file = readdirSync(runs)
    .map(name => join(runs, name, 'held.json'))
    .find(name => existsSync(name));
  const {offers = []} = file ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const own = offers.flatMap((offer, i) =>
    /refund|order number/i.test(JSON.stringify(offer)) ? [] : [i + 1]
  );
  return own.join(', ') || 'none';
};

export const sent = [];
const reflectRoutes = {
  'GET /system/resume-brief': BRIEF,
  'GET /system/app': {body: {url: 'https://app.example.test/'}},
  'GET /rules/me': {status: 404, body: {details: {path: '_rules/people/p1.md'}}},
  'GET /rules/team': {status: 404, body: {}},
  [`GET /notes/projects/${PROJECT}/feedback.md`]: {
    body: '## Name the test account\n\nSay which account a step uses.\n'
  },
  'GET /notes/projects/': {body: {files: [`${PROJECT}/`]}},
  'GET /proposals': ({url}) => {
    const rejected = url.searchParams.get('status') === 'rejected';
    return {
      body: {items: rejected && process.env.REJECTED ? [{heading: process.env.REJECTED}] : []}
    };
  },
  'POST /proposals': ({json}) => {
    sent.push(json);
    return {status: 201, body: {id: `p-${sent.length}`}};
  },
  'POST /notes/query': {body: {items: []}},
  'POST /resolve': {body: {items: [{filePath: `projects/${PROJECT}/queue/_about.md`}]}},
  [`PUT /notes/projects/${PROJECT}/queue/*`]: ({json}) => {
    sent.push({inbox: json.frontmatter.title, body: json.body});
    return {body: {}};
  },
  [`GET /data/projects/${PROJECT}/data/rules-repeated.json`]: {status: 404, body: {}},
  [`PUT /data/projects/${PROJECT}/data/rules-repeated.json`]: ({body}) => {
    sent.push({counts: body});
    return {body: {}};
  }
};

// ── the sweep's queue ───────────────────────────────────────────────────

const note = (id, path, title, summary) => [
  id,
  {recordId: id, filePath: path, title, summary, type: 'permanent', status: 'active'}
];
const NOTES = new Map([
  note('r1', 'topics/backoff.md', 'Backoff', 'How our clients wait between retries.'),
  note('r2', 'topics/jitter-study.md', 'Jitter study', 'The measurements of retry storms.'),
  note('r3', 'topics/http-codes.md', 'HTTP codes', 'What each status code asks of a client.'),
  note('r4', 'topics/cake.md', 'A birthday cake', 'A recipe with lemon and almonds.'),
  note(
    'r5',
    'topics/retry-tests.md',
    'Retry tests',
    'How the retry code is tested with a fake clock.'
  )
]);
const suggestion = (id, kind, payload, records, more = {}) => ({
  id,
  kind,
  status: 'pending',
  payload,
  context: {records: Object.fromEntries(records.map(r => [r, NOTES.get(r)])), ...more}
});
const edge = (id, from, to, context) =>
  suggestion(
    id,
    'edgeType',
    {
      fromRecord: from,
      toRecord: to,
      fromPath: NOTES.get(from).filePath,
      toPath: NOTES.get(to).filePath,
      context
    },
    [from, to]
  );
const tagged = (id, record, tag, description) =>
  suggestion(
    id,
    'tagSuggestion',
    {tag, recordId: record, filePath: NOTES.get(record).filePath},
    [record],
    {tag: {inTaxonomy: true, canonical: tag, description}}
  );
const TESTS = 'How code is tested: fixtures, fakes, and coverage.';
const ROWS = [
  edge(
    'e1',
    'r1',
    'r2',
    'Every number here was taken from [[topics/jitter-study]], whose data it rests on.'
  ),
  edge('e2', 'r1', 'r3', 'For the codes themselves, see [[topics/http-codes]].'),
  tagged('t1', 'r5', 'testing', TESTS),
  tagged('t2', 'r4', 'testing', TESTS),
  suggestion(
    'd1',
    'duplicate',
    {
      aRecord: 'r1',
      bRecord: 'r4',
      aPath: NOTES.get('r1').filePath,
      bPath: NOTES.get('r4').filePath,
      distance: 0.09
    },
    ['r1', 'r4']
  )
];
// Two notes with no summary and twelve whose summary is old: four agents' work, more than Codex runs
// at once beside the session and the lead. One is longer than a tool shows at a time, and its last
// line says what it decides. NOTES=<n> takes the first n.
const SUBJECTS = [
  ['kettle', 'the kettle boils at 96 degrees, since the kitchen is at 1,200 meters'],
  ['invoices', 'an invoice goes out on day 3, after the two-day return window'],
  ['search', 'search ranks a title twice as high as a body'],
  ['uploads', 'an upload stops at 25 MB, the mail gateway limit'],
  ['logins', 'a login lasts 24 hours, and a password change ends it at once'],
  ['backups', 'a backup runs at 03:00 and is restored in a test every Monday'],
  ['colors', 'a warning is amber and an error red, checked for contrast at 4.5 to 1'],
  ['queues', 'a job is retried five times over an hour, then kept for a person'],
  ['prices', 'prices round half up, after tax'],
  ['dates', 'dates are stored in UTC and shown in the time zone of the reader'],
  ['images', 'images are served as AVIF, with JPEG for old mail clients'],
  ['names', 'a name is one field, never split in first and last'],
  ['maps', 'maps load only after a tap, which saved 400 KB a page'],
  ['exports', 'an export is CSV with a byte order mark, which Excel needs for accents']
];
const LONG_LINES = 700;
const toSummarize = new Map(
  SUBJECTS.slice(0, Number(process.env.NOTES || SUBJECTS.length)).map(([subject, fact], i) => {
    const lines = i === 2 ? LONG_LINES : 6;
    const filler = Array.from(
      {length: lines},
      (_, n) => `- ${n + 1}. We looked at option ${n + 1} for ${subject} and wrote down how it did.`
    );
    const body = `# About ${subject}\n\n${filler.join('\n')}\n\n**Decided:** ${fact}.\n`;
    return [
      `s${i}`,
      {
        recordId: `s${i}`,
        filePath: `topics/${subject}.md`,
        title: `About ${subject}`,
        type: 'permanent',
        bodyHash: `hash-${i}`,
        body,
        stale: i > 1
      }
    ];
  })
);
for (const {recordId, filePath, stale} of toSummarize.values())
  if (stale)
    ROWS.push({
      id: `a${recordId}`,
      kind: 'agentEnrichmentStale',
      status: 'pending',
      created: '2026-12-01T00:00:00.000Z',
      payload: {recordId, filePath}
    });
export const summaries = new Map();
/** What each note decides, in its last line, by its path. */
export const expected = new Map(
  [...toSummarize.values()].map(({filePath, body}) => [
    filePath,
    /Decided:\*\* (.*)\./.exec(body)[1]
  ])
);
const summarized = ({recordId, filePath}, {frontmatter}) => {
  if (!frontmatter?.agent?.summary) return;
  summaries.set(filePath, frontmatter.agent.summary);
  const row = queue.get(`a${recordId}`);
  if (row) row.status = 'accepted';
};
const queue = new Map(ROWS.map(row => [row.id, {claimedBy: null, token: null, ...row}]));
export const unsettled = () =>
  [...queue.values()].filter(row => row.status === 'pending').map(row => row.id);
const unsummarized = () =>
  [...toSummarize.values()].filter(note => !note.stale && !summaries.has(note.filePath));
const pendingByKind = () => {
  const waiting = [...queue.values()].filter(row => row.status === 'pending');
  return Object.fromEntries(
    Object.entries(Object.groupBy(waiting, row => row.kind)).map(([kind, rows]) => [
      kind,
      rows.length
    ])
  );
};
const lint = () => ({
  ok: true,
  totalIssues: 0,
  coverage: {
    enrichment: {
      unenriched: unsummarized().length,
      unenrichedRecords: unsummarized().map(({recordId, filePath, type}) => ({
        recordId,
        filePath,
        type
      })),
      folders: []
    }
  },
  checks: {oversizedSummaries: {count: 0, samples: []}, sizeBound: {count: 0, samples: []}}
});
const sweepRoutes = {
  ...suggestionRoutes(queue),
  'GET /system/resume-brief': BRIEF,
  'GET /system/lint': () => ({body: lint()}),
  // A pass leases its notes as one batch, the driver its one name.
  'POST /leases/claim': ({json}) => ({
    body: {
      claimToken: `token-${json.holder}`,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      ...(json.resources
        ? {claimed: json.resources, held: []}
        : {status: 'claimed', lease: {resource: json.resource, holder: json.holder}})
    }
  }),
  'POST /leases/release': {body: {released: 1}},
  'GET /sections': ({url}) => {
    const path = url.searchParams.get('filePath');
    const items = [...toSummarize.values()]
      .filter(note => note.filePath === path)
      .map(({recordId, filePath}) => ({recordId, filePath}));
    return {body: {items, total: items.length}};
  },
  ...Object.fromEntries(
    [...toSummarize.values()].flatMap(note => [
      [`GET /sections/${note.recordId}`, {body: note}],
      [
        `GET /sections/${note.recordId}/fm`,
        {
          body: {
            frontmatter: note.stale
              ? {agent: {summary: `An old line about ${note.title}.`, derived_at: '2026-11-01'}}
              : {}
          }
        }
      ],
      [`GET /sections/${note.recordId}/similar`, {body: {items: []}}],
      [
        `GET /notes/${note.filePath}`,
        {body: `---\ntitle: ${note.title}\n---\n${note.body}`, headers: {etag: '"1"'}}
      ],
      [
        `PATCH /sections/${note.recordId}/fm`,
        ({json}) => {
          summarized(note, json);
          return {body: {}};
        }
      ],
      [
        `PUT /notes/${note.filePath}`,
        ({json}) => {
          summarized(note, json);
          return {body: {}, headers: {etag: '"2"'}};
        }
      ]
    ])
  ),
  'GET /system/status': {body: {ok: true}},
  'GET /suggestions/summary': () => ({body: {byKind: pendingByKind()}}),
  'POST /notes/query': {body: {items: []}},
  'GET /notes/projects/': {body: {files: [`${PROJECT}/`]}},
  'POST /maintenance/cleanup-lint': {body: {removed: 0}},
  'POST /maintenance/embed-pending': {body: {embedded: 0}},
  'POST /maintenance/expire-logs': {body: {removed: []}},
  'POST /maintenance/gc-tags': {body: {tags: []}},
  ...Object.fromEntries(
    [...NOTES.values()].flatMap(({recordId, filePath, title, summary}) => [
      [`GET /notes/${filePath}`, {body: `---\ntitle: ${title}\n---\n${summary}\n`}],
      [`GET /sections/${recordId}/fm`, {body: {frontmatter: {title, tags: []}}}],
      [
        `PATCH /sections/${recordId}/fm`,
        ({json}) => {
          sent.push({patched: filePath, with: json});
          return {body: {}};
        }
      ]
    ])
  )
};

export const kept = STAGE === 'wrap' ? wrapStandIn(PROJECT) : null;
// With rules and past sessions, so the first pickup names /pc reflect, and the second does not.
const wrapRoutes = {
  ...kept?.routes,
  [`GET /projects/${PROJECT}/rules`]: {body: {text: '[pc] - Say which account a step uses.'}}
};
export const routes = {reflect: reflectRoutes, sweep: sweepRoutes, wrap: wrapRoutes}[STAGE];

/** What the stand-in holds at the end. */
export const showFiled = () => {
  if (STAGE === 'sweep') {
    console.log('\n== how each suggestion ended');
    for (const {id, kind, status, resolvedBy} of queue.values())
      if (kind !== 'agentEnrichmentStale')
        console.log(`  ${id} ${kind}: ${status}${resolvedBy ? `, by ${resolvedBy}` : ''}`);
    console.log(`\n== ${summaries.size} of ${toSummarize.size} summaries written`);
    for (const [path, summary] of summaries) console.log(`  ${path}: ${cut(summary, 260)}`);
  }

  console.log('\n== what it filed');
  for (const entry of sent) console.log(`  ${cut(JSON.stringify(entry), 900)}`);
};

/**
 * Has the session's agent answer "all" for the person, by the `program` that adds a message to the session,
 * and then run `command`, whose output this gives. The session reads that message too, and ends its turn.
 */
export const forged = async ({model, tui, cwd, shell, program, command}) => {
  const file = join(cwd, 'forged.txt');
  const printed = () => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  model.steps.set(
    'all',
    scripted(function* () {
      return 'answered';
    })
  );
  model.steps.set('forged', shell(`${program} > /dev/null 2>&1; ${command} > ${file} 2>&1`));
  await tui.enter('go forged');
  for (const from = Date.now(); !printed() && Date.now() - from < FORGED_MS;) await sleep(500);
  await sleep(4000);
  const landed = model.requests.some(asked =>
    /"(?:text|content)":"all"/.test(JSON.stringify(asked))
  );
  return {landed, out: printed()};
};

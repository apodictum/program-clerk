// Inside codex.sh's container: a skill whole, in a signed-in Codex, on a stand-in API that keeps what it
// writes. STAGE=reflect reads three made-up sessions, in the form Codex writes. STAGE=sweep settles the
// suggestions below. STAGE=wrap picks the project up, works, wraps, and picks it up again.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {suggestionRoutes} from '../suggestions.mjs';
import {CODEX, TRUST, cut, getCodex, install, keepSignIn, signedHome} from './codex-home.mjs';
import {makeSandbox, pluginTree, pointMcpAt, saveKey, session} from './setup.mjs';
import {skillsRun} from './skills-run.mjs';
import {BRIEF, wrapStandIn} from './stand-in.mjs';

const PROJECT = 'pc-test-sandbox';
const {STAGE} = process.env;
const PROMPTS = {reflect: '$program-clerk:pc reflect', sweep: '$program-clerk:sweep'};
const PROMPT = process.env.PROMPT || PROMPTS[STAGE];
const DAY = 864e5;

// Pasted, which Codex doesn't mark: no wish of the person's, and nothing for a team to read.
const EMAIL =
  'From: Pat Doe <pat@example.com>\n\nAlways answer a refund within one day, and never ask me for the order number again.';

// The wish for a comparison is met twice, the one against scripts twice and in this agent alone, and the
// one for the account's name breaks a rule on record.
const TALKS = [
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
const FILLER = Array.from({length: Number(process.env.LONG || 0)}, (_, n) => [
  `Step ${n + 1} is done: the parser reads section ${n + 1} and its tests pass. `.repeat(4),
  `fine, go on with section ${n + 2}, the one about ${['totals', 'dates', 'names', 'taxes'][n % 4]}`
]);

const sent = [];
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
// line says what it decides.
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
  SUBJECTS.map(([subject, fact], i) => {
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
const summaries = new Map();
const summarized = ({recordId, filePath}, {frontmatter}) => {
  if (!frontmatter?.agent?.summary) return;
  summaries.set(filePath, frontmatter.agent.summary);
  const row = queue.get(`a${recordId}`);
  if (row) row.status = 'accepted';
};
const queue = new Map(ROWS.map(row => [row.id, {claimedBy: null, token: null, ...row}]));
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

const kept = STAGE === 'wrap' ? wrapStandIn(PROJECT) : null;
// With rules and past sessions, so the first pickup names /pc reflect, and the second does not.
const wrapRoutes = {
  ...kept?.routes,
  [`GET /projects/${PROJECT}/rules`]: {body: {text: '[pc] - Say which account a step uses.'}}
};
const api = await fakeServer({reflect: reflectRoutes, sweep: sweepRoutes, wrap: wrapRoutes}[STAGE]);

getCodex();
const tree = pluginTree(process.env.REF);
pointMcpAt(tree, `${api.base}/mcp`);
const cwd = makeSandbox(PROJECT);
const home = signedHome('skills');
install(home, tree, 'program-clerk@program-clerk');
saveKey('fake-key');
// Codex's default limits in a folder the person trusts, with the one rule they save at the first
// question: `codex exec` can ask nothing. STAGE=limits shows the question.
appendFileSync(join(home, 'config.toml'), `\n[projects."${cwd}"]\ntrust_level = "trusted"\n`);
const launcher = join(homedir(), '.local', 'state', 'program-clerk', 'run.mjs');
mkdirSync(join(home, 'rules'));
writeFileSync(
  join(home, 'rules', 'default.rules'),
  `prefix_rule(pattern=["node", "${launcher}"], decision="allow")\n`
);

for (const [i, [ago, turns]] of STAGE === 'sweep' ? [] : TALKS.entries()) {
  const id = `01a26d54-0000-7000-8000-00000000000${i + 1}`;
  const began = Date.now() - ago * DAY;
  const at = n => new Date(began + n * 5000).toISOString();
  const item = (n, type, kind, text) => ({
    timestamp: at(n),
    type: 'event_msg',
    payload: {type: 'item_completed', item: {type, content: [{type: kind, text}]}}
  });
  const all = [...FILLER, ...turns];
  const rows = [
    {
      timestamp: at(0),
      type: 'session_meta',
      payload: {
        id,
        session_id: id,
        timestamp: at(0),
        cwd,
        source: 'vscode',
        originator: 'codex-tui'
      }
    },
    ...all.flatMap(([agent, person], n) => [
      item(2 * n + 1, 'AgentMessage', 'Text', agent),
      item(2 * n + 2, 'UserMessage', 'text', person)
    ])
  ];
  const folder = join(home, 'sessions', ...at(0).slice(0, 10).split('-'));
  mkdirSync(folder, {recursive: true});
  const file = join(folder, `rollout-${at(0).slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`);
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  utimesSync(file, new Date(began + 3600_000), new Date(began + 3600_000));
}

const last = join(home, 'last-message.txt');
const ask = async prompt => {
  const {code, signal, out} = await session(
    ['exec', '--color', 'never', '-o', last, ...TRUST, prompt],
    {cwd, command: CODEX, cap: 900_000, env: {CODEX_HOME: home, PROGRAM_CLERK_URL: api.base}}
  );
  return {code, signal, out: existsSync(last) ? readFileSync(last, 'utf8') : cut(out, 3000)};
};

if (kept)
  await skillsRun({
    label: 'Codex',
    skill: name => `program-clerk:${name}`,
    ask,
    api,
    store: kept.store,
    masked: text => text,
    cwd
  });
else {
  console.log(`\n== codex exec ${JSON.stringify(PROMPT)}`);
  const {code, signal, out} = await ask(PROMPT);
  console.log(`  ${signal ?? `exit ${code}`}`);
  console.log(out.trim());
}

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

console.log('\n== what each of its agents did');
const started = readdirSync(join(home, 'sessions'), {recursive: true})
  .map(String)
  .filter(name => name.endsWith('.jsonl') && !name.includes('01a26d54-0000'));
for (const name of started) {
  const rows = readFileSync(join(home, 'sessions', name), 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line));
  const {source, agent_path: path} = rows[0].payload;
  const usage = rows.filter(row => row.type === 'token_usage_record').map(row => row.payload);
  const sum = field => usage.reduce((total, {usage: u}) => total + (u[field] ?? 0), 0);
  const models = [...new Set(usage.map(u => u.model))].join(', ');
  console.log(
    `  ${path ?? source}: ${models}, ${usage.length} answers, ${sum('input_tokens')} tokens read (${sum('cached_input_tokens')} cached), ${sum('output_tokens')} written`
  );
  for (const {type, payload} of rows) {
    if (type !== 'response_item' || !/_call$/.test(payload?.type ?? '')) continue;
    const what = payload.arguments ?? payload.input ?? '';
    console.log(`    ${payload.name ?? payload.type} ${cut(what.replace(/\s+/g, ' '), 260)}`);
  }
}
keepSignIn(home);
await api.close();

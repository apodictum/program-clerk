// Inside codex.sh's container, for STAGE=reflect: /pc reflect whole, in a signed-in Codex, on a stand-in
// API that keeps what it files. Its three sessions are made up, in the form Codex writes.

import {mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fakeServer} from '../helpers.mjs';
import {CODEX, TRUST, cut, getCodex, install, keepSignIn, signedHome} from './codex-home.mjs';
import {makeSandbox, pluginTree, pointMcpAt, saveKey, session} from './setup.mjs';
import {BRIEF} from './stand-in.mjs';

const PROJECT = 'pc-test-sandbox';
const PROMPT = process.env.PROMPT || '$program-clerk:pc reflect';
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

getCodex();
const sent = [];
const api = await fakeServer({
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
});

const tree = pluginTree(process.env.REF);
pointMcpAt(tree, `${api.base}/mcp`);
const cwd = makeSandbox(PROJECT);
const home = signedHome('skills');
install(home, tree, 'program-clerk@program-clerk');
saveKey('fake-key');

for (const [i, [ago, turns]] of TALKS.entries()) {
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

console.log(`\n== codex exec ${JSON.stringify(PROMPT)}`);
const last = join(home, 'last-message.txt');
const result = await session(
  [
    'exec',
    '--dangerously-bypass-approvals-and-sandbox',
    '--color',
    'never',
    '-o',
    last,
    ...TRUST,
    PROMPT
  ],
  {cwd, command: CODEX, cap: 900_000, env: {CODEX_HOME: home, PROGRAM_CLERK_URL: api.base}}
);
console.log(`  ${result.signal ?? `exit ${result.code}`}`);
try {
  console.log(readFileSync(last, 'utf8').trim());
} catch {
  console.log(cut(result.out, 3000));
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

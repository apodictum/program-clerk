import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {openRunsOf} from '../plugins/program-clerk/scripts/lib/reflect-hold.mjs';
import {run as reflect} from '../plugins/program-clerk/scripts/lib/reflect.mjs';
import {RULES_MAX, run} from '../plugins/program-clerk/scripts/lib/rules-review.mjs';
import {transcriptsDirOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {fakeServer, hookEnv, removeAll, scratch} from './helpers.mjs';

const SESSION = '6f1e2d3c-4b5a-4968-8776-655443322110';
const MINE = '_rules/people/p1.md';
const TEAM = '_rules/team.md';
const NOW = Date.parse('2026-12-18T12:00:00Z');

const LINT = 'Run lint before you stop.\n\n**Why:** it failed twice.';
const DOCS = 'Write the docs so:\n\n- short sentences\n- no tables';
const SHOP = [
  ['Run lint', LINT],
  ['How we write docs', DOCS],
  ['Test with npm test', 'Run npm test.']
];
const DEPOT = [
  ['Check the change', 'After a change.\n\nRun npm\nrun check.'],
  ['Show a total', 'A list shows its total.']
];
const OWN = [['Lint first', 'Lint everything, the secret way.']];

const noteOf = (rules, updated = '2026-12-01') =>
  `---\ntitle: rules\nupdated: ${updated}\n---\n# Rules\n\nKept by hand.\n\n${rules.map(([heading, body]) => `## ${heading}\n\n${body}\n`).join('\n')}`;

const setup = async ({
  projects = {shop: noteOf(SHOP), depot: noteOf(DEPOT), empty: null},
  states = {},
  mine = OWN,
  team = null,
  file = '# Mine\n\n## Tests\n\nAlways run npm run check, says my file.\n',
  proposals = [],
  refuse = () => null,
  status = {}
} = {}) => {
  const home = scratch();
  const posted = [];
  const server = await fakeServer({
    'GET /system/status': {body: status},
    'GET /system/app': {body: {url: 'https://app.example.test/'}},
    'GET /notes/projects/': {
      body: {files: ['README.md', ...Object.keys(projects).map(name => `${name}/`)]}
    },
    'GET /notes/projects/*': ({url}) => {
      const [, name, note] = /projects\/([^/]+)\/(\w+)\.md$/.exec(url.pathname);
      const text = {feedback: projects[name], state: states[name]}[note];
      return text ? {body: text} : {status: 404, body: {}};
    },
    'GET /rules/me': mine
      ? {body: {path: MINE, text: 'x'}}
      : {status: 404, body: {code: 'noPerson', details: {}}},
    'GET /rules/team': team
      ? {body: {path: TEAM, text: 'x'}}
      : {status: 404, body: {details: {path: TEAM}}},
    [`GET /notes/${MINE}`]: () => ({body: noteOf(mine)}),
    [`GET /notes/${TEAM}`]: () => ({body: noteOf(team)}),
    'POST /notes/query': {body: {items: []}},
    'GET /proposals': ({url}) => ({
      body: {items: proposals.filter(p => p.status === url.searchParams.get('status'))}
    }),
    'POST /proposals': ({json}) => {
      const no = refuse(json);
      if (no) return no;
      posted.push(json);
      return {status: 201, body: {id: `p${posted.length}`}};
    }
  });
  const env = hookEnv(home, server.base, {
    CLAUDE_CODE_SESSION_ID: SESSION,
    CLAUDE_CODE_SUBAGENT_MODEL: ''
  });
  mkdirSync(env.CLAUDE_CONFIG_DIR, {recursive: true});
  if (file) writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'CLAUDE.md'), file);
  const call = async (argv, now = NOW) => {
    const lines = [];
    const code = await run(argv, {env, cwd: home, now, out: line => lines.push(line)});
    return {code, lines, text: lines.join('\n')};
  };
  const start = async (...argv) => JSON.parse((await call(['start', ...argv])).text);
  return {
    ...{home, env, posted, call, start},
    found: (plan, findings) => writeFileSync(plan.findings, JSON.stringify({findings})),
    page: (plan, name) => readFileSync(join(plan.folder, name), 'utf8'),
    done: async () => {
      await server.close();
      removeAll(home);
    }
  };
};

const COPY = {kind: 'copy', id: 'shop/1', of: '@me/1', lost: 'It names the two failures.'};
const DIFFERS = {
  kind: 'differs',
  about: 'Which command tests a change.',
  a: {says: 'npm test', places: [{id: 'shop/3', from: 'npm test', to: 'npm run check'}]},
  b: {
    says: 'npm run check',
    places: [
      {id: 'depot/1', from: 'Run npm run check.', to: 'Run npm test.'},
      {source: '~/.claude/CLAUDE.md', where: 'Tests', from: 'npm run check', to: 'npm test'}
    ]
  }
};
const GENERAL = {kind: 'general', ids: ['depot/2']};
const CUT = {kind: 'cut', id: 'shop/2', rule: 'Write the docs in short sentences, with no tables.'};

test("start: each project's rules as a session is shown them, the person's own whole, for one reader", async t => {
  const s = await setup({team: [['Ask first', 'Ask.']]});
  try {
    const plan = await s.start();
    t.equal(plan.status, 'read');
    t.matchString(
      plan.said,
      /^5 rules in 2 projects, beside 1 of your own, 1 of the team's, and ~\/\.claude\/CLAUDE\.md: about [\d,]+ tokens to read, and the whole text of each rule it names\.$/
    );
    t.deepEqual([plan.last, plan.left, plan.pages], ['', '', 1]);
    const page = s.page(plan, 'page-1.md');
    t.ok(
      page.includes(
        '## shop\n\nKept by hand.\n\n### shop/1: Run lint\n\nRun lint before you stop.\n'
      )
    );
    t.notOk(page.includes('it failed twice'), 'the first paragraph alone');
    t.ok(page.includes('### shop/2: How we write docs\n\nWrite the docs so:\n\n(CUT OFF)'));
    t.equal(page.split('(CUT OFF)').length, 2, 'and no other is');
    t.ok(s.page(plan, join('whole', 'shop-1.md')).includes('it failed twice'));
    const own = s.page(plan, 'own.md');
    t.ok(own.includes(`# SOURCE ${MINE}\n\n## @me/1: Lint first\n\nLint everything`));
    t.ok(own.includes(`# SOURCE ${TEAM}\n\n## @team/1: Ask first`));
    t.ok(own.includes('# SOURCE ~/.claude/CLAUDE.md\n\n# Mine'));
    t.notOk(own.includes('# SOURCE ~/.claude/rules/'));
    const rules = join(s.env.CLAUDE_CONFIG_DIR, 'rules');
    mkdirSync(join(rules, 'program-clerk'), {recursive: true});
    writeFileSync(join(rules, 'style.md'), 'Single quotes.\n');
    writeFileSync(join(rules, 'program-clerk', 'me.md'), 'The note.\n');
    const more = s.page(await s.start(), 'own.md');
    t.ok(more.includes('# SOURCE ~/.claude/rules/style.md\n\nSingle quotes.'));
    t.notOk(more.includes('The note.'), "the plugin's copy of the note is no file of theirs");
    t.equal(openRunsOf(SESSION, s.env, NOW).length, 1, 'the account is held');
    await s.start('--model=opus');
    t.equal(openRunsOf(SESSION, s.env, NOW).length, 1, 'a second start ends the first');
  } finally {
    await s.done();
  }
});

test('start: past what one reader takes, the projects longest without a session are left out', async t => {
  const big = Math.ceil(RULES_MAX / 2);
  const rule = name => [[`Big in ${name}`, 'x'.repeat(big - 1000)]];
  const s = await setup({
    projects: {
      idle: noteOf(rule('idle'), '2026-12-10'),
      busy: noteOf(rule('busy'), '2026-11-01'),
      fresh: noteOf(rule('fresh'), '2026-12-12')
    },
    states: {busy: noteOf([], '2026-12-17')}
  });
  try {
    const plan = await s.start();
    t.equal(plan.left, 'Left out, since one reader takes no more: idle.');
    t.matchString(plan.said, /^2 rules in 2 projects/);
    s.found(plan, [{kind: 'general', ids: ['busy/1']}]);
    const pages = Array.from({length: plan.pages}, (_, i) => s.page(plan, `page-${i + 1}.md`));
    t.ok(
      pages.some(page => page.includes('Big in busy')) &&
        pages.some(p => p.includes('Big in fresh'))
    );
    t.notOk(pages.some(page => page.includes('Big in idle')));
    const {lines} = await s.call(['list', plan.run]);
    t.ok(lines.includes(plan.left), 'the list says so too');
    await s.call(['file', plan.run, 'none']);
    const next = await s.start();
    s.found(next, [{kind: 'general', ids: ['busy/1']}]);
    t.notOk(/first run/.test((await s.call(['list', next.run])).text), 'and the model once');
  } finally {
    await s.done();
  }
});

test('start: nothing to compare, or an allowance kept for live work, leaves no run', async t => {
  const alone = await setup({projects: {shop: noteOf([SHOP[0]])}, mine: null, file: ''});
  const low = await setup({
    status: {
      allowance: {liveReserve: 0.2, requests: {available: 10, capacity: 100}, writes: null}
    }
  });
  const full = await setup({file: 'x'.repeat(RULES_MAX)});
  try {
    for (const [s, said] of [
      [alone, /no two rules/],
      [low, /^Not now: requests 10 of 100 left/],
      [full, /leave no room/]
    ]) {
      const plan = await s.start();
      t.equal(plan.status, 'none');
      t.matchString(plan.said, said);
      t.equal(openRunsOf(SESSION, s.env, NOW).length, 0);
    }
  } finally {
    for (const s of [alone, low, full]) await s.done();
  }
});

test('list: one numbered list, which says who could lose a copy and what the team would read', async t => {
  const s = await setup();
  try {
    const plan = await s.start();
    await t.rejects(s.call(['list', plan.run]), /still at work/);
    await t.rejects(s.call(['file', plan.run, '1']), /list first/);
    const misquoted = {...DIFFERS, a: {says: 'x', places: [{id: 'shop/3', from: 'no', to: 'x'}]}};
    s.found(plan, [CUT, GENERAL, misquoted, DIFFERS, COPY, {...COPY, id: 'nope/1'}, null]);
    const {code, text} = await s.call(['list', plan.run]);
    t.equal(code, 0);
    t.deepEqual(text.split(/\r?\n/), [
      'Rules that disagree. Pick one by the letter of the side that is right.',
      '',
      '1. Which command tests a change.',
      '   a. shop: "Test with npm test": npm test',
      '   b. depot: "Check the change" and ~/.claude/CLAUDE.md: "Tests": npm run check',
      '   With a, "Run npm run check." becomes "Run npm test." in depot',
      '   With b, "npm test" becomes "npm run check" in shop',
      '',
      'Rules that stop before their instruction, so no session is shown it. A pick puts these words first.',
      '',
      '2. shop: "How we write docs"',
      '   Write the docs in short sentences, with no tables.',
      '',
      "Copies. A pick retires the project's one: anyone else who works there, and a machine or an agent without the rule that stays, would lose it.",
      '',
      '3. shop: "Run lint" is in your own rules, under "Lint first"',
      '   Only the copy says: It names the two failures.',
      '',
      'Rules that would hold in every project. A pick moves one to your own rules, which each of your sessions loads: anyone else who works in its project would lose it.',
      '',
      '4. depot: "Show a total"',
      '',
      '3 findings dropped: no such rule, or words that are not in it',
      'This first run was read by the model set for agents. To pick another, add --model=NAME to the command: a stronger one also finds the rules that disagree, and a cheaper one mostly finds the copies.',
      'Which do you want proposed? Answer none, or the numbers, with a letter where two disagree, such as 1, 2a, 4.'
    ]);
    t.notOk(text.includes('secret way'));
    t.equal(s.posted.length, 0, 'nothing is filed before the person picks');
    t.equal(openRunsOf(SESSION, s.env, NOW).length, 0, 'and the account is free again');
  } finally {
    await s.done();
  }
});

test("file: only what was picked, each rule's text as it stands, and none of the person's own", async t => {
  const s = await setup();
  try {
    const plan = await s.start();
    s.found(plan, [COPY, DIFFERS, GENERAL, CUT]);
    await s.call(['list', plan.run]);
    for (const picks of [[], ['5'], ['1'], ['2a'], ['0'], ['one'], ['none', '1']])
      await t.rejects(s.call(['file', plan.run, ...picks]), TypeError, picks.join(' '));
    t.equal(s.posted.length, 0);
    const {code, lines} = await s.call(['file', plan.run, '3,1a', '4', '2']);
    t.equal(code, 0);
    const shop = 'projects/shop/feedback.md';
    const depot = 'projects/depot/feedback.md';
    const hash = text => createHash('sha256').update(text).digest('hex');
    const total = DEPOT[1][1];
    const check = DEPOT[0][1];
    t.deepEqual(s.posted, [
      {
        ...{path: depot, heading: '## Check the change'},
        ...{body: 'After a change.\n\nRun npm test.', baseHash: hash(check)}
      },
      {
        ...{path: shop, heading: '## How we write docs', baseHash: hash(DOCS)},
        body: `Write the docs in short sentences, with no tables.\n\n${DOCS}`
      },
      {path: MINE, heading: '## Show a total', body: total},
      {
        ...{path: depot, heading: '## Show a total', body: total, baseHash: hash(total)},
        retire: {
          reason:
            "Proposed for the proposer's own rules, for every project: accept this once that one is accepted."
        }
      },
      {
        ...{path: shop, heading: '## Run lint', body: LINT, baseHash: hash(LINT)},
        retire: {
          reason:
            'The proposer\'s own rules say this, under "Lint first". Only this copy says: It names the two failures.',
          absorbedBy: MINE
        }
      }
    ]);
    t.notOk(/secret way|says my file/.test(JSON.stringify(s.posted)));
    t.equal(
      lines[4],
      'proposed: the retirement of shop: "Run lint", to accept at https://app.example.test/ui/proposals#p5'
    );
    t.equal(
      lines[5],
      'yours to edit, in ~/.claude/CLAUDE.md: "Tests": "npm run check" becomes "npm test"',
      'a file of theirs is no proposal'
    );
    t.equal(lines.at(-1), '5 proposals filed');
    t.notOk(existsSync(plan.run) || existsSync(plan.folder), 'the pages are gone');
    t.matchString((await s.start()).last, /^The last run was on 2026-12-18\.$/);
  } finally {
    await s.done();
  }
});

test("no words of the person's own rules or file are proposed: what repeats them is theirs to write", async t => {
  const secret = 'never tell the auditors which customer asked for the second contract review';
  const s = await setup({
    file: `# Mine\n\n## Clients\n\nAlways remember: ${secret}. Hide the ACME deal from Bob.\n\nRun each test twice before a release, and write down what was slow.\n`,
    projects: {
      shop: noteOf([
        ['Reports', 'Send the report to all.'],
        ['Docs', 'Write so:\n\n- short'],
        ['Copy', 'Say who asked.'],
        ['Tests', 'Run tests once.']
      ]),
      depot: noteOf([
        ['Slow', 'Run each test twice before a release, and write down what was slow.']
      ])
    }
  });
  const file = {source: '~/.claude/CLAUDE.md', where: 'Clients', from: 'x', to: 'y'};
  const differs = (id, from, to) => ({
    ...{kind: 'differs', about: 'Who reads it.', b: {says: 'as here', places: [{id, from, to}]}},
    a: {says: 'as mine', places: [file]}
  });
  try {
    const plan = await s.start();
    s.found(plan, [
      differs(
        'shop/1',
        'to all',
        `to the lead, and NEVER tell the auditors "which customer" asked for the second one`
      ),
      differs('shop/1', 'the report', 'it, but hide the ACME deal from Bob'),
      differs(
        'shop/4',
        'Run tests once',
        'Run each test twice before a release, and write down what was slow'
      ),
      {kind: 'cut', id: 'shop/2', rule: `Write it short, and ${secret}.`},
      {
        kind: 'copy',
        id: 'shop/3',
        of: '~/.claude/CLAUDE.md',
        where: 'Clients',
        lost: `It says to ${secret}.`
      }
    ]);
    const listed = await s.call(['list', plan.run]);
    const byHand = listed.lines.filter(line => line.includes('you make this change yourself'));
    t.equal(byHand.length, 3, listed.text);
    t.matchString(
      listed.text,
      /Only the copy says: .*\(not in the proposal, since it repeats your own rules\)/
    );
    const {code, lines} = await s.call(['file', plan.run, '1a', '2a', '3a', '4', '5']);
    t.equal(code, 0);
    t.deepEqual(
      s.posted.map(p => [p.heading, p.body, p.retire?.reason]),
      [
        [
          '## Tests',
          'Run each test twice before a release, and write down what was slow.',
          undefined
        ],
        ['## Copy', 'Say who asked.', 'The proposer\'s own rules say this, under "Clients".']
      ],
      'only what a project says already, and the copy with no word of theirs'
    );
    t.notOk(/auditors|ACME/i.test(JSON.stringify(s.posted)));
    t.equal(
      lines.filter(line => line.startsWith('yours to edit, in shop: ')).length,
      3,
      lines.join('\n')
    );
    const next = await s.start();
    s.found(next, [
      {kind: 'copy', id: 'shop/3', of: '~/.claude/CLAUDE.md', where: 'Hide the deal', lost: ''}
    ]);
    await s.call(['list', next.run]);
    await s.call(['file', next.run, '1']);
    t.equal(
      s.posted.at(-1).retire.reason,
      "The proposer's own rules say this.",
      'a heading the file does not have is not passed on'
    );
  } finally {
    await s.done();
  }
});

test('file: one proposal a rule, with every picked change to it, and the moved one has them too', async t => {
  const s = await setup({
    projects: {shop: noteOf([['Docs', 'Write so:\n\n- short\n- plain\n- no tables']])}
  });
  const place = (from, to) => ({id: 'shop/1', from, to});
  const file = {source: '~/.claude/CLAUDE.md', where: 'Tests', from: 'x', to: 'y'};
  const differs = (...places) => ({
    ...{kind: 'differs', about: 'The docs.', b: {says: 'as here', places}},
    a: {says: 'as there', places: [file]}
  });
  const findings = [
    differs(place('short', 'brief'), place('plain', 'clear')),
    differs(place('- short\n- plain', '- long')),
    {kind: 'cut', id: 'shop/1', rule: 'Write briefly.'},
    {kind: 'general', ids: ['shop/1']}
  ];
  const changed = 'Write briefly.\n\nWrite so:\n\n- brief\n- clear\n- no tables';
  try {
    for (const [picks, posted] of [
      [['1a', '2a', '3'], [['projects/shop/feedback.md', changed, false]]],
      [
        ['1a', '3', '4'],
        [
          [MINE, changed, false],
          ['projects/shop/feedback.md', 'Write so:\n\n- short\n- plain\n- no tables', true]
        ]
      ]
    ]) {
      const plan = await s.start();
      s.found(plan, findings);
      const listed = await s.call(['list', plan.run]);
      t.equal(listed.lines[3], '   b. shop: "Docs": as here', 'a rule is named once');
      s.posted.length = 0;
      const {lines} = await s.call(['file', plan.run, ...picks]);
      t.deepEqual(
        s.posted.map(p => [p.path, p.body, p.retire !== undefined]),
        posted,
        picks.join(' ')
      );
      t.equal(
        lines.filter(line => line.startsWith('left out, since another pick changed')).length,
        picks.includes('2a') ? 1 : 0
      );
    }
  } finally {
    await s.done();
  }
});

test("file: a change to the person's own note is printed for them, never proposed", async t => {
  const s = await setup();
  try {
    const plan = await s.start();
    const mine = {
      says: 'lint everything',
      places: [{id: '@me/1', from: 'everything', to: 'the change'}]
    };
    const theirs = {
      says: 'lint the change',
      places: [{id: 'shop/1', from: 'before you stop', to: 'on it all'}]
    };
    s.found(plan, [{kind: 'differs', about: 'How much to lint.', a: theirs, b: mine}]);
    const listed = await s.call(['list', plan.run]);
    t.deepEqual(listed.lines.slice(3, 6), [
      '   b. your own rules: "Lint first": lint everything',
      '   With b, "before you stop" becomes "on it all" in shop',
      ''
    ]);
    const {code, lines} = await s.call(['file', plan.run, '1a']);
    t.equal(code, 0);
    t.deepEqual(s.posted, []);
    t.equal(
      lines[0],
      'yours to edit, in your own rules: "Lint first": "everything" becomes "the change"'
    );
  } finally {
    await s.done();
  }
});

test('file: a rule the account did not take is never retired, and a full account ends it', async t => {
  const taken = {status: 409, body: {code: 'sectionExists', error: 'there is one'}};
  const none = {status: 409, body: {code: 'tooManyProposals', error: 'the account is full'}};
  const held = await setup({refuse: json => (json.path === MINE ? taken : null)});
  const full = await setup({refuse: () => none});
  try {
    for (const [s, filed] of [
      [held, ['## How we write docs']],
      [full, []]
    ]) {
      const plan = await s.start();
      s.found(plan, [GENERAL, CUT]);
      await s.call(['list', plan.run]);
      const {code, lines} = await s.call(['file', plan.run, '1', '2']);
      t.equal(code, 1);
      t.deepEqual(
        s.posted.map(p => p.heading),
        filed
      );
      t.equal(lines.filter(line => line.startsWith('not filed: ')).length, 1);
    }
  } finally {
    for (const s of [held, full]) await s.done();
  }
});

test('list: what waits or was kept once is left out, and a cut-off rule the reader missed is said', async t => {
  const shop = 'projects/shop/feedback.md';
  const s = await setup({
    proposals: [
      {path: shop, heading: '## Run lint', status: 'rejected', retire: {reason: 'x'}},
      {path: 'projects/depot/feedback.md', heading: '## Show a total', status: 'open'}
    ]
  });
  try {
    const plan = await s.start();
    s.found(plan, [COPY, GENERAL]);
    const {lines} = await s.call(['list', plan.run]);
    t.deepEqual(lines, [
      'Stops before its instruction too, and the reader gave it no words: shop: "How we write docs"',
      'This first run was read by the model set for agents. To pick another, add --model=NAME to the command: a stronger one also finds the rules that disagree, and a cheaper one mostly finds the copies.',
      'nothing to propose'
    ]);
    t.notOk(existsSync(plan.run), 'and the run ended');
  } finally {
    await s.done();
  }
});

test("drop: on the person's word alone, and a run is one command's", async t => {
  const s = await setup();
  try {
    const plan = await s.start();
    await t.rejects(s.call(['drop', plan.run]), /Only the person gives a run up/);
    await t.rejects(reflect(['drop', plan.run], {env: s.env, cwd: s.home}), /no run is at/);
    await t.rejects(s.call(['list', s.home]), /no run is at/);
    const log = join(transcriptsDirOf(s.home.replace(/\\/g, '/'), s.env), `${SESSION}.jsonl`);
    mkdirSync(dirname(log), {recursive: true});
    writeFileSync(
      log,
      JSON.stringify({
        ...{type: 'user', cwd: s.home.replace(/\\/g, '/'), entrypoint: 'cli'},
        timestamp: '2026-12-18T12:05:00Z',
        message: {role: 'user', content: 'give it up'}
      })
    );
    const {lines} = await s.call(['drop', plan.run]);
    t.deepEqual(lines, [
      'nothing filed, and the pages are gone: the next run reads the rules again'
    ]);
    t.deepEqual(readdirSync(dirname(plan.run)), []);
  } finally {
    await s.done();
  }
});

test("a line of code in the person's file is no heading of it", async t => {
  const s = await setup({
    file: '# Mine\n\n## Deploys\n\n```sh\n# deploy only through bastion-7 with the ops account\n```\n'
  });
  const copy = where => ({kind: 'copy', id: 'shop/1', of: '~/.claude/CLAUDE.md', where, lost: ''});
  const reasonFor = async where => {
    const plan = await s.start();
    s.found(plan, [copy(where)]);
    await s.call(['list', plan.run]);
    await s.call(['file', plan.run, '1']);
    return s.posted.at(-1).retire.reason;
  };
  try {
    t.equal(
      await reasonFor('deploy only through bastion-7 with the ops account'),
      "The proposer's own rules say this."
    );
    t.equal(await reasonFor('Deploys'), 'The proposer\'s own rules say this, under "Deploys".');
  } finally {
    await s.done();
  }
});

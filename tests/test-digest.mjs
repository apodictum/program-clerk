import test from 'tape-six';
import {readFileSync} from 'node:fs';
import {
  OPEN_KINDS,
  digestOf,
  hiddenBy,
  intakeOf,
  lastMessageOf,
  noticesOf,
  owedOf,
  peopleLine,
  readyIn,
  sectionOf,
  threadLines,
  threadsToFile,
  unplacedIn,
  upkeepLines
} from '../plugins/program-clerk/scripts/lib/digest.mjs';

const project = (extra = {}) => ({
  found: true,
  name: 'p',
  logs: [
    {
      title: 'p: did a thing (2026-11-02)',
      summary: 'Did the thing.',
      at: '2026-11-02T10:00:00Z',
      dataPath: 'projects/p/data/sessions/logs/x.markdown'
    }
  ],
  sessions: {unlogged: []},
  notices: [],
  changes: null,
  files: {stack: null, decisions: null, learnings: null},
  trackers: {primary: {kind: 'vault'}, trackers: [], problems: []},
  ...extra
});

const inputs = (extra = {}) => ({
  project: 'p',
  bundle: {project: project()},
  items: [],
  owed: [],
  plans: [],
  logBody: null,
  lastMessage: null,
  drift: {drifted: false, report: 'clean'},
  github: null,
  ...extra
});

const headings = text => text.split(/\r?\n/).filter(line => line.startsWith('## '));

test('a section is the text under its heading, to the next one, whatever its case', t => {
  const body = '# T\n\n## Done\n\nA.\n\n## Open\n\n- One.\n- Two.\n\n## Key files\n\nB.\n';
  t.equal(sectionOf(body, 'open'), '- One.\n- Two.');
  t.equal(sectionOf(body, 'next'), null);
  t.equal(sectionOf('## Open\n\n', 'open'), null, 'an empty section is none');
  t.equal(sectionOf('## Open\nLast.', 'open'), 'Last.', 'the last section runs to the end');
});

test('the last message is the newest assistant text, cut from its end', t => {
  const row = (type, content) => JSON.stringify({type, message: {content}});
  const jsonl = [
    'half a line from the tail cut',
    row('assistant', [{type: 'text', text: 'Earlier.'}]),
    row('assistant', [{type: 'text', text: 'The end.'}, {type: 'tool_use'}]),
    row('assistant', [{type: 'tool_use'}]),
    row('user', [{type: 'text', text: 'From him.'}]),
    ''
  ].join('\n');
  t.equal(lastMessageOf(jsonl), 'The end.');
  t.equal(lastMessageOf(row('user', [{type: 'text', text: 'x'}])), null);
  const long = row('assistant', [{type: 'text', text: `${'a'.repeat(2000)}Z`}]);
  t.equal(lastMessageOf(long).length, 1500);
  t.ok(lastMessageOf(long).endsWith('Z'), 'an open question ends a message, so the end stays');
});

test('a farewell gives way to the last substantial message, and stands when it is all there is', t => {
  const row = text =>
    JSON.stringify({type: 'assistant', message: {content: [{type: 'text', text}]}});
  const reply = `${'a'.repeat(200)} Which one?`;
  t.equal(lastMessageOf([row(reply), row('Bye for now.')].join('\n')), reply);
  t.equal(lastMessageOf(row('Bye for now.')), 'Bye for now.');
});

test('open threads are meta only, newest first, closed ones and CVE-assigned advisories out', t => {
  const lines = threadLines({
    items: {
      1: {
        isPr: true,
        title: 'A PR',
        state: 'open',
        author: 'ann',
        comments: 2,
        updatedAt: '2026-11-02T00:00:00Z',
        body: 'never shown'
      },
      2: {isPr: false, title: 'Closed', state: 'closed', author: 'x'},
      3: {
        isPr: false,
        title: 'An issue',
        state: 'open',
        author: 'dep',
        bot: true,
        comments: 0,
        updatedAt: '2026-11-01T00:00:00Z'
      }
    },
    discussions: {
      4: {
        title: 'A question',
        closed: false,
        author: 'bob',
        category: 'Q&A',
        updatedAt: '2026-11-03T00:00:00Z',
        excerpt: 'never shown'
      },
      5: {title: 'Done', closed: true}
    },
    advisories: {
      'GHSA-a': {cveId: null, summary: 'Bad', severity: 'high', state: 'draft'},
      'GHSA-b': {cveId: 'CVE-1', summary: 'Known', severity: 'low', state: 'published'}
    }
  });
  t.deepEqual(lines, [
    'discussion #4 "A question", by bob, Q&A, updated 2026-11-03',
    'PR #1 "A PR", by ann, 2 comments, updated 2026-11-02',
    'issue #3 "An issue", by dep (bot), 0 comments, updated 2026-11-01',
    'advisory GHSA-a "Bad", high, draft, no CVE'
  ]);
  t.deepEqual(threadLines({}), []);
});

test('a new thread lands where the tracker says', t => {
  t.equal(intakeOf({trackers: []}), 'active', 'no declaration reflects');
  const github = extra => ({trackers: [{kind: 'github', role: 'secondary', ...extra}]});
  t.equal(intakeOf(github({intake: 'reflect'})), 'active');
  t.equal(intakeOf(github({intake: 'triage'})), 'inbox');
  t.equal(intakeOf(github({intake: 'none'})), null);
  t.equal(intakeOf(github({role: 'primary', intake: 'reflect'})), null);
});

test('a person’s new thread and a CVE, with no mirroring item, are filed', t => {
  const events = [
    {kind: 'issue.new', repo: 'o/r', number: 1, title: 'New', url: 'u'},
    {kind: 'pr.new', repo: 'o/r', number: 2, title: 'Bot', bot: true},
    {kind: 'pr.new', repo: 'o/r', number: 3, title: 'Mirrored'},
    {kind: 'discussion.new', repo: 'o/r', number: 4, title: 'Talk'},
    {kind: 'advisory.new', repo: 'o/r', id: 'GHSA-x', summary: 'Hole'},
    {
      kind: 'advisory.cveAssigned',
      repo: 'o/r',
      id: 'GHSA-y',
      summary: 'Known',
      cveId: 'CVE-1',
      htmlUrl: 'h'
    },
    {kind: 'advisory.cveAssigned', repo: 'o/r', id: 'GHSA-z', summary: 'Open', cveId: 'CVE-2'},
    {kind: 'advisory.updated', repo: 'o/r', id: 'GHSA-y', summary: 'Known'},
    {kind: 'pr.comments', repo: 'o/r', number: 3, title: 'Mirrored'}
  ];
  const items = [{source: 'github o/r#3'}, {source: null}, {source: 'github o/r GHSA-z'}];
  t.deepEqual(threadsToFile(events, items, 'active'), [
    {
      source: 'github o/r#1',
      title: 'GitHub: o/r #1 New.',
      body: 'issue.new #1, u',
      section: 'inbox'
    },
    {
      source: 'github o/r discussion#4',
      title: 'GitHub: o/r #4 Talk.',
      body: 'discussion.new #4',
      section: 'inbox'
    },
    {
      source: 'github o/r GHSA-x',
      title: 'GitHub: o/r GHSA-x Hole.',
      body: 'advisory.new GHSA-x',
      section: 'inbox'
    },
    {
      source: 'github o/r GHSA-y',
      title: 'GitHub: o/r GHSA-y CVE-1 Known.',
      body: 'advisory.cveAssigned GHSA-y CVE-1, h',
      section: 'inbox'
    }
  ]);
});

test("a stranger's thread and every CVE file into the Inbox, a collaborator's where the tracker says", t => {
  const events = [
    {kind: 'issue.new', repo: 'o/r', number: 1, title: 'Owner', association: 'OWNER'},
    {kind: 'pr.new', repo: 'o/r', number: 2, title: 'Member', association: 'MEMBER'},
    {kind: 'discussion.new', repo: 'o/r', number: 3, title: 'Team', association: 'COLLABORATOR'},
    {kind: 'issue.new', repo: 'o/r', number: 4, title: 'Merged once', association: 'CONTRIBUTOR'},
    {kind: 'pr.new', repo: 'o/r', number: 5, title: 'First', association: 'FIRST_TIME_CONTRIBUTOR'},
    {kind: 'issue.new', repo: 'o/r', number: 6, title: 'Stranger', association: 'NONE'},
    {kind: 'issue.new', repo: 'o/r', number: 7, title: 'Unknown'},
    {kind: 'advisory.new', repo: 'o/r', id: 'GHSA-x', summary: 'Hole'}
  ];
  const sections = threads => threads.map(thread => `${thread.source} → ${thread.section}`);
  t.deepEqual(sections(threadsToFile(events, [], 'active')), [
    'github o/r#1 → active',
    'github o/r#2 → active',
    'github o/r discussion#3 → active',
    'github o/r#4 → inbox',
    'github o/r#5 → inbox',
    'github o/r#6 → inbox',
    'github o/r#7 → inbox',
    'github o/r GHSA-x → inbox'
  ]);
  t.ok(
    threadsToFile(events, [], 'inbox').every(thread => thread.section === 'inbox'),
    'a tracker that triages sends every thread to the Inbox'
  );
});

test('a quiet project reads how it finished, and no empty section', t => {
  t.deepEqual(headings(digestOf(inputs())), ['## How we finished']);
  t.ok(digestOf(inputs()).includes('Did the thing.'));
});

test("a note past its size bound is named under Open with lint's remedy, the largest first", t => {
  const past = [
    {
      id: 'r1',
      filePath: 'projects/p/plans/big.md',
      role: 'record',
      bytes: 29990,
      bound: 20480,
      remedy: 'trim it by hand'
    },
    {
      id: 'r2',
      filePath: 'topics/t.md',
      role: 'lessons',
      bytes: 20531,
      bound: 20480,
      remedy: 'split'
    }
  ];
  const text = digestOf(inputs({pastBound: past}));
  t.ok(headings(text).includes('## Open'));
  t.ok(
    text.includes(
      '- Past its size bound: projects/p/plans/big.md, 29,990 of 20,480 bytes; trim it by hand\n- Past its size bound: topics/t.md, 20,531 of 20,480 bytes; split'
    )
  );
  t.deepEqual(headings(digestOf(inputs({pastBound: []}))), ['## How we finished'], 'none: no line');
});

test("the last log's data path follows its summary, so the next read needs no guess", t => {
  t.ok(
    digestOf(inputs()).includes(
      '## How we finished\np: did a thing (2026-11-02)\nDid the thing.\nThe log: projects/p/data/sessions/logs/x.markdown, a data file (data_read).'
    )
  );
  const [log] = project().logs;
  const pathless = project({logs: [{...log, dataPath: undefined}]});
  t.notOk(digestOf(inputs({bundle: {project: pathless}})).includes('The log:'), 'none without one');
});

// What the server sends for a project with no notes: its logs, sessions, and handoffs come anyway.
const bare = (extra = {}) =>
  project({
    found: false,
    logs: [],
    sessions: {recent: [], unlogged: []},
    handoffs: {open: [], returned: [], claimed: 0},
    ...extra
  });

test('a project the account does not hold says so', t => {
  const text = digestOf(inputs({bundle: {project: bare()}}));
  t.equal(
    text,
    '# p\n\nProgram Clerk holds nothing for this project yet; a /wrap at the end of this session starts its log.'
  );
});

test("a project's first /wrap shows before the project has a note", t => {
  const {logs} = project();
  const logged = digestOf(inputs({bundle: {project: bare({logs})}}));
  const handedOnly = digestOf(
    inputs({bundle: {project: bare({handoffs: {open: [{id: 'h1'}], returned: [], claimed: 0}})}})
  );
  t.ok(
    handedOnly.includes('No session log yet; a /wrap at the end of this session starts it.'),
    'no log yet names the step'
  );
  t.ok(headings(logged).includes('## How we finished'), 'its log');
  t.matchString(logged, /did a thing/);
  t.notOk(/holds nothing/.test(logged));
  const unlogged = bare({
    sessions: {recent: [], unlogged: [{holder: 'h/s', ended: '2026-11-30T02:00:00Z'}]}
  });
  t.notOk(/holds nothing/.test(digestOf(inputs({bundle: {project: unlogged}}))), 'a session');
  const handed = bare({handoffs: {open: [{id: 'h1'}], returned: [], claimed: 0}});
  t.notOk(/holds nothing/.test(digestOf(inputs({bundle: {project: handed}}))), 'a handoff');
});

test("the account's deletion is the digest's last section, whether or not the project is held", t => {
  const deletions = ['An admin asked to delete this account.'];
  t.ok(
    digestOf(inputs({deletions})).endsWith(
      '\n\n## This account is to be deleted\nAn admin asked to delete this account.'
    ),
    'after every other section'
  );
  t.equal(
    digestOf(inputs({bundle: {project: bare()}, deletions})),
    '# p\n\nProgram Clerk holds nothing for this project yet; a /wrap at the end of this session starts its log.\n\n## This account is to be deleted\nAn admin asked to delete this account.'
  );
});

test('what waits for the person closes the digest: the proposed rules with their page, then the Inbox', t => {
  const owed = [
    {kind: 'triage', why: 'New.'},
    {kind: 'place', why: 'Placed.'},
    {kind: 'triage', why: 'Newer.'}
  ];
  const proposals = {count: 2, app: 'https://app.pc.example'};
  const deletions = ['An admin asked to delete this account.'];
  const rules = '- 2 proposed rules to accept or reject (https://app.pc.example/ui/proposals)';
  t.ok(
    digestOf(inputs({owed, proposals})).endsWith(
      `\n\n## Waiting for you\n${rules}\n- 2 items in the Inbox to triage, listed under Open`
    ),
    'after every other section'
  );
  t.ok(
    digestOf(inputs({owed, proposals, deletions})).endsWith(
      'listed under Open\n\n## This account is to be deleted\nAn admin asked to delete this account.'
    ),
    'and before a deletion'
  );
  t.ok(
    digestOf(inputs({proposals: {count: 1, app: null}})).endsWith(
      "\n\n## Waiting for you\n- 1 proposed rule to accept or reject, on the account's Proposals page"
    ),
    'with no app named, the page has no link'
  );
  t.ok(
    digestOf(inputs({owed: owed.slice(0, 1)})).endsWith(
      '\n\n## Waiting for you\n- 1 item in the Inbox to triage, listed under Open'
    ),
    'the Inbox alone'
  );
  for (const none of [null, {count: 0, app: null}]) {
    t.notOk(digestOf(inputs({proposals: none})).includes('Waiting for you'), 'nothing waits');
  }
  t.equal(
    digestOf(inputs({bundle: {project: bare()}, proposals})),
    `# p\n\nProgram Clerk holds nothing for this project yet; a /wrap at the end of this session starts its log.\n\n## Waiting for you\n${rules}`,
    "the proposals are the account's, so a project with nothing shows them"
  );
});

test("noticesOf: the texts of the server's notices of one kind, none from anything else", t => {
  const notices = [
    {id: 'deletion-2026-12-27T14:00:00Z', text: 'Deleted at noon.'},
    {id: 'terms-2026-12-20', text: 'Accept them at https://example.test/'},
    {id: 'storage-near', text: 'Near the limit.'},
    {text: 'No id.'}
  ];
  t.deepEqual(noticesOf(notices, 'deletion'), ['Deleted at noon.']);
  t.deepEqual(noticesOf(notices, 'terms'), ['Accept them at https://example.test/']);
  t.deepEqual(noticesOf(null, 'terms'), []);
  t.deepEqual(noticesOf({}, 'terms'), []);
});

test('terms that wait for the person close the digest, above a deletion, whether or not the project is held', t => {
  const terms = ['Accept them at https://example.test/'];
  const deletions = ['An admin asked to delete this account.'];
  const section = `\n\n## Terms to accept\n${terms[0]}`;
  t.ok(digestOf(inputs({terms})).endsWith(section), 'last, with its link');
  t.ok(
    digestOf(inputs({terms, deletions})).endsWith(
      `${section}\n\n## This account is to be deleted\n${deletions[0]}`
    ),
    'and the deletion after it'
  );
  t.ok(digestOf(inputs({bundle: {project: bare()}, terms})).endsWith(section), 'with nothing held');
  t.notOk(digestOf(inputs()).includes('Terms to accept'), 'none without a notice');
});

test('every section the digest owes, in order, from the log, the queue, and GitHub', t => {
  const text = digestOf(
    inputs({
      bundle: {
        project: project({
          notices: [
            {
              file: 'stack',
              type: 'contradicts',
              by: {title: 'A note', filePath: 'projects/p/n.md'}
            }
          ],
          changes: {
            since: {ended: 'x'},
            more: 2,
            notes: [
              {path: 'a', title: 'Made one', changed: {created: true}},
              {path: 'b', title: 'Edited one', changed: {body: true}},
              {path: 'c', title: 'Summary only', changed: {body: false, agent: true}},
              {path: 'd', title: 'Unknown one', changed: null}
            ]
          },
          files: {
            stack: {summary: 'Node.', summaryStale: false},
            decisions: {summary: 'D1 to D9.', summaryStale: true},
            learnings: null
          }
        })
      },
      items: [
        {title: 'Doing.', section: 'active'},
        ...Array.from({length: 12}, (_, i) => ({title: `Later ${i}.`, section: 'backlog'})),
        {title: 'Seen.', section: 'watching'}
      ],
      owed: [
        {kind: 'handoff', target: 'h', why: 'a run-check from x'},
        {kind: 'place', target: 's', why: 'Fresh item.'},
        {kind: 'read', target: 'projects/p/decisions.md', why: 'its summary predates its body'}
      ],
      plans: ['projects/p/plans/order'],
      ready: Array.from({length: 7}, (_, i) => `Later ${i}.`),
      unplaced: ['Fresh item.', ...Array.from({length: 7}, (_, i) => `Left ${i}.`)],
      logBody: '## Open\n\n- Is X right?\n\n## Next\n\nBuild Y.\n',
      drift: {drifted: true, report: 'two new commits'},
      github: {
        repo: 'o/r',
        snapshot: {
          ci: {conclusion: 'success', pullRequest: {number: 6, mergedAt: '2026-11-15T10:00:00Z'}},
          items: {7: {isPr: true, title: 'Fix', state: 'open', author: 'ann', updatedAt: 'x'}}
        },
        brief: 'new PR #7',
        filed: ['GitHub: o/r #7 Fix']
      }
    })
  );
  t.deepEqual(headings(text), [
    '## How we finished',
    '## Upcoming',
    '## Open',
    '## Outside',
    '## Changed since the last session'
  ]);
  for (const expected of [
    'Next, from the last log:\nBuild Y.',
    '- Doing.',
    "Plan: projects/p/plans/order\nBacklog: 12 items, the plan orders them.\nReady to start, in the plan's order:\n- Later 0.\n- Later 1.\n- Later 2.\n- Later 3.\n- Later 4.\n- and 2 more\n",
    'New in the Backlog since the last session:\n- Fresh item.\nFiled since the plan was written, and not named in it:\n- Left 0.\n- Left 1.\n- Left 2.\n- Left 3.\n- Left 4.\n- and 2 more',
    'Watching: 1 items',
    'From the last log:\n- Is X right?',
    '- A handoff waiting: a run-check from x',
    '- A note contradicts stack',
    'Drift:\ntwo new commits',
    'GitHub o/r: CI success, PR #6 merged 2026-11-15.',
    'Since the last look:\nnew PR #7',
    'Filed on the queue:\n- GitHub: o/r #7 Fix',
    '- PR #7 "Fix", by ann, 0 comments',
    '- Made one (made)',
    '- Edited one (edited)',
    '- Unknown one (written, what changed unknown)',
    "- and 2 more past the server's cap"
  ]) {
    t.ok(text.includes(expected), `missing: ${expected}`);
  }
  t.ok(!text.includes('Summary only'), 'a restated summary is no change');
  t.ok(!text.includes('Node.'), 'what the notes hold is read when the work needs it');
  t.ok(!text.includes('D1 to D9.'));
});

test('an owed line says its label once, and a new Backlog item reads as its title', t => {
  const owed = owedOf(
    {
      project: {
        name: 'p',
        handoffs: {open: [], returned: []},
        trackers: {problems: ['an unknown kind: gitlab']}
      },
      stalls: {count: 3, latestAt: 'a'}
    },
    [
      {kind: 'upstream', title: 'Mirror.', source: 'github o/p#1', path: 'projects/p/queue/m.md'},
      {kind: 'triage', title: 'New.', path: 'projects/p/queue/new.md'},
      {kind: 'place', title: 'Late.', filed: '2026-11-01', path: 'projects/p/queue/late.md'}
    ]
  );
  const text = digestOf(inputs({owed}));
  for (const expected of [
    '\n- Mirrors a ticket: github o/p#1: Mirror.\n',
    '\n- In the Inbox: New.\n',
    '\n- Trackers malformed: an unknown kind: gitlab',
    'New in the Backlog since the last session:\n- Late.\n'
  ]) {
    t.ok(text.includes(expected), `missing: ${expected}`);
  }
  t.ok(!text.includes('stalls'), "the server's loop stalls are its operator's, not the digest's");
});

test('an owed line the last log already carries shows once', t => {
  const owed = owedOf(
    {project: {name: 'p', handoffs: {open: [], returned: []}, trackers: {problems: []}}},
    [{kind: 'triage', title: 'New.', path: 'projects/p/queue/new.md'}]
  );
  const text = digestOf(
    inputs({owed, logBody: '## Open\n\n- A question?\n- In the Inbox: New.\n'})
  );
  t.equal(text.split('- In the Inbox: New.').length - 1, 1);
  t.ok(text.includes('From the last log:\n- A question?\n- In the Inbox: New.'));
});

test('an owed line the last log carries under another bullet shows once', t => {
  const owed = owedOf(
    {project: {name: 'p', handoffs: {open: [], returned: []}, trackers: {problems: []}}},
    [
      {kind: 'triage', title: 'New.', path: 'projects/p/queue/new.md'},
      {kind: 'triage', title: 'Newer.', path: 'projects/p/queue/newer.md'}
    ]
  );
  const text = digestOf(
    inputs({owed, logBody: '## Open\n\n* In the Inbox: New.\n+ In the Inbox: Newer.\n'})
  );
  t.equal(text.split('In the Inbox: New.').length - 1, 1);
  t.equal(text.split('In the Inbox: Newer.').length - 1, 1);
});

const EMPTY_BUNDLE = {
  project: {name: 'p', handoffs: {open: [], returned: []}, trackers: {problems: []}}
};

const versionOf = (extra = {}) => ({
  versionId: 7,
  recordId: 'r7',
  path: 'topics/seven.md',
  at: '2026-11-21T10:00:00Z',
  keyName: 'desk agent',
  verdict: 'wrong',
  note: 'The date\nis off.',
  decidedAt: '2026-11-22T23:05:00Z',
  decidedBy: 'Dana',
  fixedAt: null,
  fixedBy: null,
  ...extra
});

test('a version marked wrong in a draw and not marked fixed is open, on one line', t => {
  const draws = [
    {
      id: 'd2',
      versions: [
        versionOf(),
        versionOf({versionId: 8, path: 'topics/fixed.md', fixedAt: '2026-11-23T01:00:00Z'}),
        versionOf({versionId: 9, path: 'topics/fine.md', verdict: 'confirmed'}),
        versionOf({versionId: 10, path: 'topics/open.md', verdict: null, decidedAt: null})
      ]
    },
    {
      id: 'd1',
      versions: [
        versionOf({versionId: 3, path: 'topics/old.md', at: null, keyName: null, note: null})
      ]
    }
  ];
  const text = digestOf(inputs({owed: owedOf(EMPTY_BUNDLE, [], draws)}));
  t.ok(
    text.includes(
      '\n- Marked wrong in a draw: topics/seven.md, written 2026-11-21 by desk agent, marked 2026-11-22 by Dana: The date is off.\n' +
        '- Marked wrong in a draw: topics/old.md, marked 2026-11-22 by Dana'
    ),
    'the newest draw first, its note on one line, a version past the window without its writer'
  );
  for (const path of ['topics/fixed.md', 'topics/fine.md', 'topics/open.md']) {
    t.notOk(text.includes(path), `${path}: fixed, confirmed, or undecided`);
  }
});

test('a version marked wrong names the notes that link to it, the first few and how many more', t => {
  const linked = (total, ...paths) => ({notes: paths.map(path => ({path, title: path})), total});
  const lineOf = linkedFrom =>
    digestOf(
      inputs({owed: owedOf(EMPTY_BUNDLE, [], [{id: 'd', versions: [versionOf({linkedFrom})]}])})
    )
      .split(/\r?\n/)
      .find(line => line.startsWith('- Marked wrong in a draw: '));
  t.equal(
    lineOf(linked(8, 'a.md', 'b.md', 'c.md', 'd.md', 'e.md')),
    '- Marked wrong in a draw: topics/seven.md (linked from a.md, b.md, c.md, d.md, e.md, and 3 more), written 2026-11-21 by desk agent, marked 2026-11-22 by Dana: The date is off.'
  );
  t.matchString(
    lineOf(linked(2, 'a.md', 'b.md')),
    /^- [^(]+\(linked from a\.md and b\.md\), written/
  );
  t.matchString(lineOf(linked(1, 'a.md')), /\(linked from a\.md\), written/);
  for (const [linkedFrom, why] of [
    [linked(0), 'no note links to it'],
    [null, 'a version not marked wrong'],
    [undefined, 'a server before the field']
  ])
    t.matchString(lineOf(linkedFrom), /^- Marked wrong in a draw: topics\/seven\.md, written/, why);
});

test('the wrong versions are capped, and so are the draws read', t => {
  const many = Array.from({length: 12}, (_, i) =>
    versionOf({versionId: i, path: `topics/w${i}.md`, note: 'x'.repeat(300)})
  );
  const text = digestOf(inputs({owed: owedOf(EMPTY_BUNDLE, [], [{id: 'd', versions: many}])}));
  t.ok(text.includes('topics/w9.md'));
  t.notOk(text.includes('topics/w10.md'));
  t.ok(text.includes('- Marked wrong in a draw: 2 more, on the draw page'));
  t.ok(text.includes(`: ${'x'.repeat(200)}…\n`), 'a long note cut');
  const full = Array.from({length: 100}, (_, i) => ({id: `d${i}`, versions: []}));
  t.ok(
    digestOf(inputs({owed: owedOf(EMPTY_BUNDLE, [], full)})).includes(
      '- Marked wrong in a draw: only the newest 100 draws were read'
    ),
    'a full read says older draws went unread'
  );
  t.notOk(
    digestOf(inputs({owed: owedOf(EMPTY_BUNDLE, [], null)})).includes('Marked wrong'),
    'nothing when the server has no draws'
  );
});

test('a server before the fixed mark shows every wrong version', t => {
  const {fixedAt, fixedBy, ...older} = versionOf();
  const text = digestOf(inputs({owed: owedOf(EMPTY_BUNDLE, [], [{id: 'd', versions: [older]}])}));
  t.ok(text.includes('Marked wrong in a draw: topics/seven.md'));
});

const queued = (title, extra = {}) => ({
  title,
  section: 'backlog',
  blocked_by: [],
  path: `projects/p/queue/${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`,
  ...extra
});

test('a Backlog with no plan shows its first ready items', t => {
  const items = Array.from({length: 14}, (_, i) =>
    queued(`Later ${i}`, i < 2 ? {blocked_by: ['projects/p/queue/later-9.md']} : {})
  );
  const text = digestOf(inputs({items, ready: readyIn(items, [])}));
  t.ok(
    text.includes(
      'Backlog: 14 items; 2 wait for another item.\nReady to start, by priority and order:\n- Later 2\n'
    ),
    text
  );
  t.ok(text.includes('- Later 11\n- and 2 more'), text);
  t.notOk(text.includes('Later 12'));
  const [held] = items;
  t.ok(
    digestOf(inputs({items: [held], ready: readyIn([held], [])})).includes(
      'Backlog: 1 item; 1 waits for another item.\nNothing in it is ready to start.'
    )
  );
  t.notOk(digestOf(inputs()).includes('Backlog'), 'an empty one is not said');
});

test('the items ready to start, in the order the plan first gives them', t => {
  const items = [
    queued('A title nobody planned'),
    queued('Paint the shed, once the wood has dried after the rain'),
    queued('Dig a well'),
    queued('Mend the roof, which lets the rain in over the stairs'),
    queued('Wait for a dry week', {section: 'watching'}),
    queued('Hang a gutter', {blocked_by: ['projects/p/queue/mend-the-roof.md']}),
    queued('Sweep the yard', {takenBy: 'h/abc12345'})
  ];
  const rules = '## Rules\n\nNever start with "Paint the shed, once the wood…".\n\n';
  const arcs =
    '1. "Mend the **roof**, which lets the…"\n2. "Hang a gutter", "Sweep the yard", "Wait for a dry week"\n3. [[projects/p/queue/dig-a-well]]\n4. "Paint the shed, once the wood…"\n';
  const planned = [items[3], items[2], items[1], items[0]].map(({title}) => title);
  t.deepEqual(
    readyIn(items, [`${rules}## Arcs, in order\n\n${arcs}`]),
    planned,
    'from the heading that says so, and the rest after'
  );
  t.deepEqual(
    readyIn(items, [`${rules}## Arcs\n\n${arcs}`]),
    [items[1], items[3], items[2], items[0]].map(({title}) => title),
    'with no such heading, from the start'
  );
  const own = [items[0], items[1], items[2], items[3]].map(({title}) => title);
  t.deepEqual(readyIn(items, []), own, "with no plan, the queue's own order");
  t.deepEqual(readyIn(items, [null]), own, 'or with one that could not be read');
});

const unwrapped = extra =>
  digestOf(
    inputs({
      bundle: {
        project: project({
          sessions: {
            unlogged: [
              {holder: 'h/old', ended: '2026-11-01T00:00:00Z', commits: []},
              {holder: 'h/new', ended: '2026-11-03T00:00:00Z', commits: ['abc']}
            ]
          }
        })
      },
      logBody: '## Open\n\n- An old question?\n',
      ...extra
    })
  );

test('work after the last log is flagged, with the final message that left it open', t => {
  const text = unwrapped({lastMessage: 'Which one, (a) or (b)?'});
  t.ok(
    text.includes(
      'The latest work has no log, so that may not be where things stand; a /wrap at the end of a stretch of work writes one.'
    )
  );
  t.ok(text.includes('- h/new ended 2026-11-03T00:00:00Z, commits: 1'));
  t.ok(text.includes('final message:\nWhich one, (a) or (b)?'));
  t.ok(text.includes('From the last log, older than the latest work:\n- An old question?'));
  t.ok(!text.includes('h/old'), 'a session the log already follows is only counted');
  t.ok(text.includes('Older sessions with no log: 1.'));
});

test('a session whose end could not read git says its commits are unknown', t => {
  const unlogged = [{holder: 'h/new', ended: '2026-11-03T00:00:00Z'}];
  const text = unwrapped({bundle: {project: project({sessions: {unlogged}})}, lastMessage: null});
  t.ok(text.includes('- h/new ended 2026-11-03T00:00:00Z, commits: unknown'));
});

test('a final message that cannot be read says what is unknown, and where it ran', t => {
  const text = unwrapped({lastMessage: null});
  t.ok(text.includes('The newest ran on h, and its final message cannot be read from here'));
  t.ok(text.includes('so what it left open is unknown.'));
});

test('text the digest quotes reaches it with no escape sequence', t => {
  const text = digestOf(
    inputs({
      logBody: '## Open\n\n- \x1b[8mhidden\x1b[28m and \x1b]8;;http://x/\x07a link\x1b]8;;\x07\n'
    })
  );
  t.ok(text.includes('- hidden and a link'));
  t.equal(text.includes('\x1b'), false);
});

test('with no later session the log stands unflagged', t => {
  const text = digestOf(inputs({logBody: '## Open\n\n- A question?\n'}));
  t.ok(!text.includes('The latest work has no log'));
  t.ok(text.includes('From the last log:\n- A question?'));
});

test('GitHub unreadable reports it beside the stored view; a clean tree shows no drift', t => {
  const text = digestOf(
    inputs({
      github: {
        problem: 'gh has no valid login on this host: run `gh auth login`.',
        repo: 'o/r',
        snapshot: {collectedAt: '2026-11-01T00:00:00Z'},
        stored: true,
        filed: []
      }
    })
  );
  t.ok(text.includes('gh has no valid login'));
  t.ok(text.includes('as stored 2026-11-01'));
  t.ok(text.includes('No open threads.'));
  t.ok(!text.includes('Drift:'));
});

test('the GitHub line says CI when it ran, unknown when unread, and nothing when there is none', t => {
  const lineOf = github =>
    digestOf(inputs({github: {repo: 'o/r', filed: [], ...github}}))
      .split(/\r?\n/)
      .find(line => line.startsWith('GitHub o/r'));
  const stored = {snapshot: {collectedAt: '2026-11-01T00:00:00Z'}, stored: true};
  t.equal(lineOf({snapshot: {ci: {conclusion: 'success'}}}), 'GitHub o/r: CI success.');
  t.equal(lineOf({snapshot: {ci: null}}), 'GitHub o/r.');
  t.equal(
    lineOf({snapshot: {ci: null}, ciError: 'no run found on main for .github/workflows/t.yml'}),
    'GitHub o/r: CI unknown (no run found on main for .github/workflows/t.yml).'
  );
  t.equal(
    lineOf({snapshot: {ci: {name: 'CI', conclusion: 'success'}}, ciError: 'Bad Gateway'}),
    'GitHub o/r: CI success when last read, and unknown now (Bad Gateway).'
  );
  t.equal(lineOf(stored), 'GitHub o/r, as stored 2026-11-01.');
  t.equal(
    lineOf({...stored, snapshot: {...stored.snapshot, ci: {conclusion: 'failure'}}}),
    'GitHub o/r: CI failure, as stored 2026-11-01.'
  );
});

test('an Enterprise repository is named with its host, and what its server lacks', t => {
  const text = digestOf(
    inputs({
      github: {
        repo: 'team/app',
        host: 'github.example.com',
        absent: ['advisories'],
        filed: [],
        snapshot: {ci: {conclusion: 'success'}}
      }
    })
  );
  t.ok(text.includes('GitHub Enterprise github.example.com/team/app: CI success.'));
  t.ok(text.includes('Enterprise Server has no security advisories, so none are read.'));
});

test('a forge that gave no alerts is said, and a count it kept has its date', t => {
  const textOf = github => digestOf(inputs({github: {repo: 'o/r', filed: [], ...github}}));
  const absent = ['advisories', 'dependabot', 'codeScanning'];
  t.ok(
    textOf({host: 'github.example.com', absent, snapshot: {}}).includes(
      'Enterprise Server has no security advisories, and gave no Dependabot alerts or code scanning alerts, so none are read.'
    )
  );
  const asOf = '2026-11-10T00:00:00.000Z';
  const alerts = {
    dependabot: {open: 3, bySeverity: {}, asOf},
    codeScanning: {open: 1, bySeverity: {}, asOf: '2026-11-12T00:00:00.000Z'}
  };
  t.ok(
    textOf({snapshot: {alerts}}).includes(
      'The last look could not read the alerts. Open when last read: 3 Dependabot alerts on 2026-11-10, 1 code scanning alert on 2026-11-12.'
    )
  );
  const said = /could not read the alerts/;
  t.notOk(said.test(textOf({snapshot: {alerts: {dependabot: {open: 3, bySeverity: {}}}}})), 'read');
  t.notOk(said.test(textOf({snapshot: {alerts: {dependabot: {open: 0, asOf}}}})), 'none was open');
  t.notOk(said.test(textOf({snapshot: {}})));
});

test('a GitLab project is named with its forge, its merge requests as MR !n, and what it lacks', t => {
  const text = digestOf(
    inputs({
      github: {
        forge: 'gitlab',
        repo: 'group/shop',
        absent: ['advisories', 'discussions', 'watchers', 'vulnerabilities'],
        filed: [],
        snapshot: {
          ci: {conclusion: 'failure'},
          items: {
            '!3': {
              isPr: true,
              state: 'open',
              title: 'Fix',
              author: 'me',
              updatedAt: '2026-12-01'
            },
            3: {isPr: false, state: 'open', title: 'Bug', author: 'you', updatedAt: '2026-12-02'}
          }
        }
      }
    })
  );
  t.ok(text.includes('GitLab group/shop: CI failure.'));
  t.ok(text.includes('GitLab has no security advisories, discussions, or watchers'));
  t.ok(text.includes('MR !3 "Fix", by me'));
  t.ok(text.includes('issue #3 "Bug", by you'));
  const self = digestOf(
    inputs({
      github: {forge: 'gitlab', host: 'gitlab.example.com', repo: 'g/s', filed: [], snapshot: {}}
    })
  );
  t.ok(self.includes('GitLab gitlab.example.com/g/s.'));
});

test('open threads read whole over 30 days ago are named, with /pc collect', t => {
  const lineOf = (openReadAt, collectedAt = '2026-12-06T00:00:00Z') =>
    digestOf(
      inputs({
        github: {
          repo: 'o/r',
          filed: [],
          snapshot: {collectedAt: collectedAt, window: {openReadAt: openReadAt}}
        }
      })
    )
      .split(/\r?\n/)
      .find(line => line.startsWith('Open threads were last read whole'));
  t.equal(
    lineOf('2026-10-01T00:00:00Z'),
    'Open threads were last read whole on 2026-10-01: run `/pc collect` to read them again and drop any deleted or moved since.'
  );
  t.equal(lineOf('2026-11-20T00:00:00Z'), undefined, 'a recent whole read says nothing');
  t.equal(lineOf(undefined), undefined, 'neither does a snapshot from before the record');
});

test('a drift check that could not run says so, and a report stays a report', t => {
  const refused = digestOf(
    inputs({drift: {problem: 'retrying.\nthe baseline could not be read: 401'}})
  );
  t.ok(refused.includes('Drift not checked: the baseline could not be read: 401'));
  t.ok(!refused.includes('retrying'));
  const report = digestOf(inputs({drift: {drifted: true, report: 'two new commits'}}));
  t.ok(report.includes('Drift:\ntwo new commits'));
  t.ok(!report.includes('Drift not checked'));
  t.ok(!digestOf(inputs()).includes('Drift'), 'a clean checkout says nothing');
});

test('a drift warning shows beside the result, a clean checkout included', t => {
  const warning = "npm: cannot get the latest data (npm's registry did not answer for zz-pkg)";
  const clean = digestOf(inputs({drift: {drifted: false, report: 'matches', warning}}));
  t.ok(clean.includes(warning));
  t.ok(!clean.includes('Drift'), 'a warning is no drift');
  const moved = digestOf(inputs({drift: {drifted: true, report: 'two new commits', warning}}));
  t.ok(moved.includes(`Drift:\ntwo new commits\n${warning}`));
});

test('a tracker other than GitHub is named and never read', t => {
  const text = digestOf(
    inputs({
      bundle: {
        project: project({
          trackers: {
            primary: {kind: 'linear', ref: 'ENG'},
            trackers: [
              {kind: 'linear', ref: 'ENG'},
              {kind: 'jira', ref: 'VS'},
              {kind: 'github', ref: 'o/r'},
              {kind: 'vault', ref: null}
            ]
          }
        })
      }
    })
  );
  t.ok(text.includes('New work goes to linear ENG, the primary tracker.'));
  t.ok(text.includes('Also tracked in jira VS.'));
  t.ok(!text.includes('Also tracked in github'), 'GitHub is collected, so it has its own lines');
  t.ok(!text.includes('Also tracked in vault'));
});

test('a described tool is named with what it lacks and how to read it', t => {
  const about = (extra = {}) => ({
    name: 'zzz',
    title: 'ZZZ',
    what: 'tickets',
    has: ['tickets'],
    lacks: ['discussions'],
    links: {},
    read: {mcp: 'https://zzz.example/mcp', tools: ['get_ticket', 'search_tickets'], cli: null},
    ...extra
  });
  const text = trackers =>
    digestOf(inputs({bundle: {project: project({trackers: {primary: trackers[0], trackers}})}}));
  t.ok(
    text([{kind: 'tool', ref: 'zzz', role: 'primary', about: about()}]).includes(
      'New work goes to ZZZ, the primary tracker.'
    )
  );
  t.ok(
    text([{kind: 'tool', ref: 'zzz', about: about()}]).includes(
      'Also tracked in ZZZ (tickets), which has no discussions; read it with its MCP server https://zzz.example/mcp (get_ticket, search_tickets), as tools/zzz.md describes.'
    )
  );
  const cli = about({lacks: [], read: {mcp: null, tools: [], cli: 'zzz ticket view {id}'}});
  t.ok(
    text([{kind: 'tool', ref: 'zzz', about: cli}]).includes(
      'Also tracked in ZZZ (tickets); read it with `zzz ticket view {id}`, as tools/zzz.md describes.'
    )
  );
  t.ok(
    text([{kind: 'tool', ref: 'gone', about: null}]).includes(
      'Also tracked in gone, whose description tools/gone.md is missing: describe it with /pc trackers.'
    )
  );
});

test('the newest log hides those written while its session ran, by another session', t => {
  const at = time => `2026-12-15T${time}:00Z`;
  const log = (holder, time) => ({
    kind: 'log',
    holder,
    at: at(time),
    body: `logs/${holder}-${time}`
  });
  const end = (holder, started, ended) => ({
    kind: 'end',
    holder,
    started: at(started),
    ended: at(ended)
  });
  const rows = [
    log('h/early', '08:00'),
    log('h/plan', '09:30'),
    log('h/code', '10:00'),
    end('h/code', '09:00', '10:05'),
    log('h/qa', '10:30'),
    end('h/qa', '09:45', '10:40')
  ];
  const hidden = (rows, path) => hiddenBy(rows, path).map(row => row.body);
  t.deepEqual(
    hidden(rows, 'logs/h/qa-10:30'),
    ['logs/h/code-10:00'],
    'one its session read is not'
  );
  t.deepEqual(hidden(rows, 'logs/h/code-10:00'), ['logs/h/plan-09:30']);
  const twice = [log('h/qa', '10:10'), ...rows];
  t.deepEqual(hidden(twice, 'logs/h/qa-10:30'), ['logs/h/code-10:00'], 'nor one of its own');
  t.deepEqual(hidden(rows.slice(0, -1), 'logs/h/qa-10:30'), [], 'nor any, with no start on record');
  const open = rows
    .slice(0, -1)
    .map(row => (row.holder === 'h/qa' ? {...row, started: at('09:45')} : row));
  t.deepEqual(
    hidden(open, 'logs/h/qa-10:30'),
    ['logs/h/code-10:00'],
    "a session that has not ended says its start in its log's record"
  );
  t.deepEqual(hidden(rows, 'logs/elsewhere'), []);
});

test('what each hidden log left open and named next is shown, an item once, and a long one cut', t => {
  const text = digestOf(
    inputs({
      logBody: '## Open\n\n- Is X right?\n- Review Z.\n\n## Next\n\nTest it.\n',
      hidden: {
        logs: [
          {
            title: 'p: the code (2026-12-15)',
            path: 'a.markdown',
            text: '## Open\n\n- Review Z.\n- Merge W.\n\n## Next\n\nShip it.'
          },
          {
            title: 'p: the plan (2026-12-15)',
            path: 'b.markdown',
            text: `## Open\n\n${'- A long one.\n'.repeat(200)}`
          },
          {title: 'p: nothing left', path: 'c.markdown', text: '## Done\n\nAll.'}
        ],
        more: 2
      }
    })
  );
  const open = text.slice(text.indexOf('## Open'));
  t.ok(
    open.includes(
      'From the last log:\n- Is X right?\n- Review Z.\nFrom "p: the code (2026-12-15)", written while that session ran:\n- Merge W.'
    ),
    open
  );
  t.ok(
    open.includes('From "p: the plan (2026-12-15)", written while that session ran:\n- A long one.')
  );
  t.ok(open.includes('Cut here: the rest is in b.markdown, a data file (data_read).'));
  t.ok(open.length < 2500, String(open.length));
  t.notOk(open.includes('nothing left'), 'a log with nothing open is not named');
  t.ok(
    open.includes('And 2 more logs written while it ran, under projects/p/data/sessions/logs/.')
  );
  t.ok(
    text.includes(
      'Next, from the last log:\nTest it.\nNext, from "p: the code (2026-12-15)", written while that session ran:\nShip it.\n'
    ),
    text
  );
});

test('a Backlog item filed since the plan was written stays in view until the plan names it', t => {
  const item = (title, filed, extra = {}) => ({
    title,
    filed,
    section: 'backlog',
    path: `projects/p/queue/${title.toLowerCase().replace(/[^a-z]+/g, '-')}.md`,
    ...extra
  });
  const plan = (created, body) => `---\ntitle: Order\ncreated: ${created}\n---\n${body}\n`;
  const items = [
    item('Read before the plan was written', '2026-12-01'),
    item('Fix the export, which drops a column when a name holds a comma', '2026-12-14'),
    item('A title the plan gives whole', '2026-12-14'),
    item('An item the plan links to', '2026-12-14'),
    item('Waits for a trigger', '2026-12-15', {section: 'watching'}),
    item('Nobody placed this', '2026-12-14'),
    item('Nor this, the newest', '2026-12-15')
  ];
  const text = plan(
    '2026-12-13',
    'Arc 1 (item "Fix the **export**, which drops a…"), then "A title the plan gives whole", and [[projects/p/queue/an-item-the-plan-links-to]].'
  );
  const left = ['Nor this, the newest', 'Nobody placed this'];
  t.deepEqual(unplacedIn(items, [text]), left, 'by its first words, its title, or its link');
  t.deepEqual(
    unplacedIn(items, [text, plan('2026-12-15', 'Another plan. Nobody placed this.')]),
    ['Nor this, the newest'],
    'any plan can name it, and the oldest says since when'
  );
  t.deepEqual(unplacedIn(items, []), [], 'no plan: the queue shows its own order');
  t.deepEqual(unplacedIn(items, ['A plan with no date.']), [], 'nor where no plan says since when');
  t.deepEqual(
    unplacedIn(items, ['---\ntitle: Order\n---\nA log:\n\n---\ncreated: 2026-12-13\n']),
    [],
    'nor by a date in its text'
  );
  t.deepEqual(unplacedIn(items, [text, null]), [], 'nor where one could not be read');
});

test('two items whose titles start alike are told apart by the words after', t => {
  const [exits, spans, nulls, fresh] = [
    'No question asks whether two input classes reach the same exit',
    'No question asks whether an edit of a span keeps the text outside it',
    'No question asks whether a strict null test covers undefined',
    'No question asks whether a loop ends'
  ].map(title => queued(title, {filed: '2026-12-14'}));
  const items = [exits, spans, nulls, fresh];
  const plan = names =>
    `---\ncreated: 2026-12-13\n---\n## Arcs, in order\n\n${names.map(name => `- "${name}"\n`).join('')}`;
  const whole = plan([
    nulls.title,
    'No question asks whether an edit of a span…',
    'No question asks whether two input…'
  ]);
  t.deepEqual(
    readyIn(items, [whole]),
    [nulls, spans, exits, fresh].map(({title}) => title),
    'each at its own place, and one the plan leaves out last'
  );
  t.deepEqual(unplacedIn(items, [whole]), [fresh.title], 'which nobody placed');
  t.deepEqual(
    unplacedIn(items, [plan(['No question asks whether…'])]),
    [],
    'a name cut before they differ names them all'
  );
  t.deepEqual(
    unplacedIn([{...nulls, section: 'watching'}, fresh], [plan([nulls.title])]),
    [fresh.title],
    "an item's name in the plan counts for no other, whatever its section"
  );
});

const planWith = (extra = {}) => ({
  first: false,
  lessons: {total: 3, stale: [], due: []},
  decisions: {due: []},
  stack: {notes: 1, bytes: 2048, dated: 0, log: false},
  use: {wraps: 0, marking: 0},
  ...extra
});

test("the upkeep lines name the data model's symptoms, each with its cost and its way out", t => {
  t.deepEqual(upkeepLines(null), [], 'no plan read: no line');
  t.deepEqual(upkeepLines(planWith()), [], 'a healthy project: no line');
  t.deepEqual(upkeepLines(planWith({first: true})), [
    {text: "Retirement has not run here, so no lesson's clock has started: run `/sweep retire`."}
  ]);
  t.deepEqual(
    upkeepLines(
      planWith({first: true, lessons: {total: 0, stale: [], due: []}, stack: {notes: 0}})
    ),
    [],
    'nothing to retire, nothing to start'
  );
  const lines = upkeepLines(
    planWith({
      lessons: {total: 9, stale: [{}, {}], due: [{}]},
      decisions: {due: [{}, {}, {}]},
      stack: {notes: 16, bytes: 246569, dated: 169, log: true},
      use: {wraps: 6, marking: 2}
    })
  );
  t.equal(lines.length, 5);
  t.deepEqual(
    lines.map(({once}) => once),
    [undefined, 'review', 'decisions', 'marks', undefined],
    'the ones with nothing for the person to do say so'
  );
  t.matchString(lines[0].text, /^2 lessons unused long enough to go stale: run `\/sweep retire`/);
  t.matchString(
    lines[1].text,
    /^1 stale lesson unused through the grace period, due for an agent's review.* Nothing for you to do\.$/
  );
  t.matchString(
    lines[2].text,
    /^Up to 3 decisions whose work shipped over 30 days ago, due for an agent's review.* Nothing for you to do\.$/
  );
  t.matchString(
    lines[3].text,
    /^Only 2 of 6 wraps .* Nothing for you to do: `\/wrap` has your agent mark/
  );
  t.matchString(
    lines[4].text,
    /^The stack reads as a log, 169 dated entries in 241 KB, .* rewrite the stack/
  );
  t.deepEqual(
    upkeepLines(planWith({use: {wraps: 4, marking: 0}})),
    [],
    'too few wraps yet to judge the share'
  );
});

test('the upkeep section comes after what changed and before what waits for the person', t => {
  const upkeep = ['A symptom: its way out.'];
  const text = digestOf(inputs({upkeep, proposals: {count: 1, app: null}}));
  const order = headings(text);
  t.ok(
    order.indexOf('## Upkeep') >= 0 &&
      order.indexOf('## Upkeep') < order.indexOf('## Waiting for you')
  );
  t.ok(text.includes('## Upkeep\n- A symptom: its way out.'));
  t.notOk(headings(digestOf(inputs())).includes('## Upkeep'), 'none: no section');
});

test('who else is on the project: those working now, then those here lately, the reader left out', t => {
  const now = new Date(2026, 11, 5, 10, 0, 0);
  const people = {
    now: ['Ann'],
    recent: [
      {name: 'Ann', at: new Date(2026, 11, 5, 9, 0).toISOString()},
      {name: 'Ben', at: new Date(2026, 11, 4, 22, 0).toISOString()},
      {name: 'Cat', at: new Date(2026, 11, 2, 8, 0).toISOString()}
    ]
  };
  t.equal(peopleLine(people, now), 'Also here: Ann, working now; Ben, yesterday; Cat, 3 days ago.');
  t.equal(
    peopleLine({now: [], recent: [{name: 'Dee', at: now.toISOString()}]}, now),
    'Also here: Dee, today.'
  );
  t.equal(peopleLine({now: [], recent: []}, now), null, 'no one else: no line');
  t.equal(peopleLine(undefined, now), null, 'a server before the field: no line');
  const text = digestOf(inputs({bundle: {project: project({people})}, now}));
  t.ok(
    text.startsWith('# p\n\nAlso here: Ann, working now;'),
    'under the title, before the sections'
  );
  t.notOk(digestOf(inputs()).includes('Also here'), 'none without people');
});

test('the pickup skill says what taking up each kind of line means', t => {
  const reference = readFileSync(
    new URL('../plugins/program-clerk/skills/pickup/references/lines.md', import.meta.url),
    'utf8'
  );
  const labels = [
    'Plan',
    'Ready to start',
    'New in the Backlog since the last session',
    ...Object.values(OPEN_KINDS)
  ];
  t.deepEqual(
    labels.filter(label => !reference.includes(`- **${label}:**`)),
    [],
    'each label the digest prints has its entry'
  );
});

import test from 'tape-six';
import {join} from 'node:path';
import {
  DEAD,
  fakeServer,
  git,
  hookEnv,
  makeRepo,
  removeAll,
  runHook,
  scratch,
  startOf
} from './helpers.mjs';
import {
  TRAILER,
  briefLines,
  baselinesOf,
  githubLine,
  needsQueue,
  noKeyLine,
  renewalOf,
  withQueue
} from '../plugins/program-clerk/scripts/lib/brief.mjs';
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {
  KEY_SCRIPT,
  PAIR_STEPS,
  personKeyFileOf
} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {harnessOf} from '../plugins/program-clerk/scripts/lib/harness.mjs';
import {appOf, suspendedLine} from '../plugins/program-clerk/scripts/lib/call.mjs';
import {claimLine} from '../plugins/program-clerk/scripts/lib/lease.mjs';
import {checksumOf} from '../plugins/program-clerk/scripts/lib/renew.mjs';

const APP = 'https://app.pc.example';
const NOW = Date.parse('2026-11-16T12:00:00Z');
const hoursAgo = h => new Date(NOW - h * 3600000).toISOString();
const ahead = h => new Date(NOW + h * 3600000).toISOString();
const plain = extra => ({
  lint: {ok: true, totalIssues: 0},
  suggestionsPending: 0,
  latestLog: null,
  project: null,
  ...extra
});
const lines = (brief, more) => briefLines(brief, {app: APP, now: NOW, ...more});

test('the project line: active items, their tickets, and the queue counts', t => {
  let out = lines(
    plain({
      project: {
        name: 'p',
        queue: {
          active: ['A.', 'B.'],
          inFlight: [
            {title: 'A.', source: null},
            {title: 'B.', source: 'github example/p#15'}
          ],
          inbox: 2,
          backlog: 0,
          ready: 0,
          blocked: 0
        }
      }
    })
  );
  t.equal(
    out[1],
    '[pc] p: ACTIVE: A. | B. (github example/p#15); 2 in the inbox to triage; 0/0 backlog ready'
  );

  out = lines(
    plain({
      project: {
        name: 'p',
        queue: {
          active: ['A.', 'B.', 'C.'],
          inFlight: [
            {title: 'A.', source: 'github example/p#1', upstream: 'merged'},
            {title: 'B.', source: 'github example/p#2', upstream: 'open'},
            {title: 'C.', source: 'github example/p#3', upstream: null}
          ],
          backlog: 0,
          ready: 0,
          blocked: 0
        }
      }
    })
  );
  t.matchString(
    out[1],
    /ACTIVE: A\. \(github example\/p#1, merged upstream\) \| B\. \(github example\/p#2\) \| C\. \(github example\/p#3\);/,
    'only a closed or merged ticket is marked'
  );

  out = lines(
    plain({project: {name: 'p', queue: {active: ['A.'], backlog: 0, ready: 0, blocked: 0}}})
  );
  t.matchString(out[1], /ACTIVE: A\.;/, 'titles alone from a server without inFlight');
  t.doesNotMatchString(out.join('\n'), /inbox|loop stall/, 'no clause for a field not sent');

  const fresh = '[pc] p: nothing here yet; a /wrap at the end of this session starts its log.';
  out = lines(plain({project: {name: 'p'}}));
  t.equal(out[1], fresh, 'a new project: what it has, and the first step');
  t.doesNotMatchString(out[1], /null/);
  const found = (identity, from, more = {}) => ({
    project: {identity, name: 'my-app', known: true, taken: null, from, ...more}
  });
  const folder = found('My_App', 'folder');
  out = lines(plain({project: {name: 'my-app'}}), folder);
  t.equal(
    out[1],
    '[pc] my-app: nothing here yet; a /wrap at the end of this session starts its log. The name comes from the folder, My_App; to choose another, write it in .program-clerk/project first.',
    "a new project whose name isn't its folder's: where the name is from"
  );
  out = lines(plain({project: {name: 'my-app', queue: {backlog: 1, ready: 1}}}), folder);
  t.equal(out[1], '[pc] my-app: 1/1 backlog ready', 'a project with notes is past its naming');
  const queued = plain({project: {name: 'my-app', queue: {backlog: 1, ready: 1}}});
  const address = 'github.com/acme/my-app';
  t.equal(
    lines(queued, found(address, 'origin'))[1],
    `[pc] my-app (${address}): 1/1 backlog ready`,
    'the address beside the name'
  );
  t.equal(
    lines(queued, found(address, 'file'))[1],
    `[pc] my-app (${address}, named by .program-clerk/project): 1/1 backlog ready`
  );
  t.equal(
    lines(queued, found('My App', 'file'))[1],
    '[pc] my-app (named by .program-clerk/project): 1/1 backlog ready'
  );
  const taken = {known: false, taken: {name: 'app', identity: 'github.com/old/app'}};
  out = lines(plain({project: {name: 'my-app'}}), found(address, 'origin', taken));
  t.matchString(
    out[2],
    /^\[pc\] github\.com\/old\/app is the project app, and this checkout is github\.com\/acme\/my-app\. Ask the user /,
    'another repository has the shorter name'
  );
  const fleetLog = {updated: '2026-11-16T23:33:18Z', title: 'A log', scope: 'fleet'};
  out = lines(plain({project: {name: 'p'}, latestLog: fleetLog}));
  t.equal(out[1], fresh, "another project's log leaves it new");
  out = lines(plain({project: {name: 'p'}, latestLog: {...fleetLog, scope: 'project'}}));
  t.equal(out[1], '[pc] p: nothing queued.', 'a log of its own and an empty queue');

  out = lines(
    plain({
      project: {
        name: 'p',
        queue: {active: [], backlog: 0, ready: 0, blocked: 0},
        handoffsReturned: 2,
        sessionsUnlogged: 1,
        feedback: {updated: '2026-11-16'}
      }
    })
  );
  t.equal(
    out[1],
    '[pc] p: 0/0 backlog ready; feedback.md updated 2026-11-16; 1 session(s) ended without a log (/wrap writes one); 2 of its handoffs returned for rework'
  );
});

test('the first line: lint, suggestions, stalls, the store, the disk', t => {
  t.deepEqual(lines(plain({stalls: null})), ['[pc] lint ok'], 'nothing more by default');
  t.equal(
    lines(
      plain({
        stalls: {count: 2, latestAt: '2026-10-09T02:25:41.431Z', latestMs: 659, worstMs: 11353}
      })
    )[0],
    '[pc] lint ok; loop stalls this week: 2, latest 659 ms at 2026-10-09 02:25Z, worst 11353 ms (/system/events?log=stalls)'
  );
  t.matchString(
    lines(
      plain({
        stalls: {
          count: 1,
          latestAt: '2026-10-09T02:25:41Z',
          latestMs: 1,
          worstMs: 2,
          filedBy: 'server'
        }
      })
    )[0],
    /worst 2 ms, filed by the server \(/
  );
  t.equal(
    lines(plain({lint: {ok: false, totalIssues: 3}, suggestionsPending: 21}))[0],
    '[pc] lint: 3 issues; 21 pending suggestions'
  );
  t.equal(
    lines(plain({suggestionsPending: 2, proposalsOpen: 1}))[0],
    `[pc] lint ok; 2 pending suggestions; 1 proposed rule waiting at ${APP}/ui/proposals`,
    'the proposed rules a person settles'
  );
  t.equal(lines(plain({proposalsOpen: 0}))[0], '[pc] lint ok', 'none waiting, nothing said');
  t.equal(
    lines(plain({lint: {ok: true, totalIssues: 0, sizeBound: 3}}))[0],
    '[pc] lint ok; 3 notes past their size bound (named at /pickup)',
    'the notes past their bound, which lint leaves out of ok'
  );
  t.equal(
    lines(plain({lint: {ok: true, totalIssues: 0, sizeBound: 1}}))[0],
    '[pc] lint ok; 1 note past its size bound (named at /pickup)'
  );
  t.equal(
    lines(plain({lint: {ok: true, totalIssues: 0, sizeBound: 0}}))[0],
    '[pc] lint ok',
    'none past, nothing said'
  );
  const store = s => lines(plain({store: s}))[0];
  t.equal(
    store({remote: 'origin/main', ahead: 2, behind: 1, diverged: true, lastError: null}),
    '[pc] lint ok; store: origin/main has 1 commit(s) the account lacks, pushing stopped (2 waiting)'
  );
  t.equal(
    store({
      remote: 'origin/main',
      ahead: 1,
      behind: 0,
      diverged: false,
      lastError: 'git fetch failed'
    }),
    '[pc] lint ok; store: git fetch failed'
  );
  t.equal(
    store({remote: 'origin/main', ahead: 0, behind: 0, diverged: false, lastError: null}),
    '[pc] lint ok'
  );
  const disk = d => lines(plain({disk: d}))[0];
  t.equal(
    disk({
      path: '/data',
      freeBytes: 483183820,
      totalBytes: 21474836480,
      low: true,
      buildRoomBytes: 6442450944
    }),
    '[pc] lint ok; disk: 0.4 GB free of 20 GB under /data, low; a deploy needs 6 GB (/system/status)'
  );
  t.equal(
    disk({path: '/data', freeBytes: 483183820, totalBytes: 21474836480, low: true}),
    '[pc] lint ok; disk: 0.4 GB free of 20 GB under /data, low (/system/status)'
  );
  t.equal(disk({path: '/data', freeBytes: 1, totalBytes: 2, low: false}), '[pc] lint ok');
});

test("the caller's key, named within a week of its expiry, says renewing stops nothing", t => {
  const key = h =>
    briefLines(plain({key: {name: 'laptop', expiresAt: ahead(h)}}), {
      app: APP,
      now: NOW,
      source: 'file'
    });
  const [ok, line] = key(73);
  const day = ahead(73).slice(0, 10);
  t.equal(ok, '[pc] lint ok');
  t.matchString(
    line,
    new RegExp(`^\\[pc\\] key laptop expires in 3 days \\(${day}\\)\\. Renewing stops nothing, `)
  );
  t.ok(
    line.includes("the account's Keys page (https://app.pc.example/ui/keys): "),
    'the Keys page'
  );
  t.ok(
    line.includes(`: ${PAIR_STEPS}. `),
    'pairing again, typed in Claude Code or run by its whole path in a terminal'
  );
  t.notOk(line.includes('PROGRAM_CLERK_KEY'), 'no other route named');
  t.ok(
    line.includes('Running sessions take it by themselves, the MCP tools once the old key stops'),
    'what takes the new key'
  );
  t.notOk(line.includes('restart'), 'a key read live needs no restart');
  t.notOk(line.includes('a running session keeps'), 'no reading that renewing waits on sessions');
  t.matchString(key(25)[1], /expires in 1 day \(/, 'one day, singular');
  t.matchString(key(2)[1], /expires within a day \(/);
  t.deepEqual(key(240), ['[pc] lint ok'], 'ten days out: nothing yet');
  t.deepEqual(lines(plain({key: null})), ['[pc] lint ok'], 'a key that never expires');
  t.ok(
    renewalOf(APP, 'file').includes("the account's Keys page (https://app.pc.example/ui/keys): "),
    "the Keys page on the account's app"
  );
});

test("a trial account's session opens with the trial's day and the days left", t => {
  const trial = (start, end) => lines(plain({trial: {start, end}}));
  t.deepEqual(
    trial('2026-11-16', '2026-12-16'),
    ['[pc] Day 1 of the Program Clerk trial, 30 days left: it ends on 2026-12-16.', '[pc] lint ok'],
    'the first day, the line first'
  );
  t.equal(
    trial('2026-11-08', '2026-11-17')[0],
    '[pc] Day 9 of the Program Clerk trial, 1 day left: it ends on 2026-11-17.',
    'its last day, one day singular'
  );
  t.equal(
    trial('2026-11-01', '2026-11-16')[0],
    '[pc] Day 16 of the Program Clerk trial, which ends on 2026-11-16.',
    'the day it ends, before the account system moves it'
  );
  t.equal(
    trial('2026-10-01', null)[0],
    '[pc] Day 47 of the Program Clerk trial, which has no end date.',
    'a trial with no end, as a tester has'
  );
  t.deepEqual(lines(plain({trial: null})), ['[pc] lint ok'], 'none for an account past its trial');
  t.deepEqual(lines(plain()), ['[pc] lint ok'], 'none from a server that sends no trial');
  t.deepEqual(trial('2026-11-17', null), ['[pc] lint ok'], 'none for a trial that starts later');
  t.deepEqual(trial('soon', null), ['[pc] lint ok'], 'none for a start it cannot read');
  t.deepEqual(trial('2026-11-01', 'later'), ['[pc] lint ok'], 'none for an end it cannot read');
});

test('a renewed key near its 90-day approval names Keep, and one whose renewals stopped does not', t => {
  const line = (renewsUntil, expiresAt = ahead(73)) =>
    briefLines(plain({key: {name: 'laptop', expiresAt}}), {
      app: APP,
      now: NOW,
      source: 'file',
      renewsUntil
    })[1];
  const day = ahead(73).slice(0, 10);
  t.equal(
    line(ahead(73)),
    `[pc] key laptop expires in 3 days (${day}), when its 90-day approval ends: tick it on the account's Keys page (https://app.pc.example/ui/keys) and select Keep, and it renews itself for 90 more days.`
  );
  t.ok(line(ahead(24 * 60)).includes('Renewing stops nothing'), 'an approval that ends later');
  t.ok(line(null).includes('Renewing stops nothing'), 'no renewal here');
});

test('the key lines name the route the key came by, and the variable takes a new shell', t => {
  const line = source =>
    briefLines(plain({key: {name: 'laptop', expiresAt: ahead(73)}}), {
      app: APP,
      now: NOW,
      source
    })[1];
  const variable = line('variable');
  t.ok(
    variable.includes('a fresh sign-in) and set PROGRAM_CLERK_KEY to it where the shell sets it. '),
    'the variable'
  );
  t.ok(
    variable.includes('so sessions started from a new shell take the new one; restart any'),
    'a new shell'
  );
  t.notOk(variable.includes('key.mjs'), 'no other route named');
  const file = line('file');
  t.ok(
    file.includes(`pair this machine with a new key from the account's Keys page`) &&
      file.includes(`${PAIR_STEPS}. Running sessions take it by themselves`),
    "the person's file, by pairing"
  );
  t.notOk(file.includes('PROGRAM_CLERK_KEY'), 'no other route named');
  t.matchString(
    renewalOf(APP, 'variable'),
    /and set PROGRAM_CLERK_KEY to it where the shell sets it, then start a new shell and a new session from it$/
  );
  t.ok(renewalOf(APP, 'file').endsWith(`${PAIR_STEPS}, then start a new session`));
});

// Each harness's adapter, as its hooks file or its environment names it.
const HARNESS = {
  claude: harnessOf([], {}),
  grok: harnessOf([], {GROK_HOOK_EVENT: 'session_start'}),
  antigravity: harnessOf(['--harness=antigravity'], {}),
  opencode1: harnessOf(['--harness=opencode-1'], {}),
  opencode2: harnessOf(['--harness=opencode'], {}),
  goose: harnessOf(['--harness=goose'], {})
};
const TERMINAL = `\`node "${KEY_SCRIPT}" pair\` in a terminal`;

test("the no-key line names each harness's own steps, for pairing and for its tools", t => {
  const line = name => noKeyLine(APP, HARNESS[name]);
  for (const name of Object.keys(HARNESS)) {
    t.matchString(line(name), /^\[pc\] Program Clerk/, `${name}: a [pc] line`);
    t.ok(line(name).includes('https://app.pc.example/ui/keys'), `${name}: the Keys page`);
    if (name !== 'antigravity')
      t.notOk(line(name).includes("Antigravity's"), `${name}: no Antigravity steps`);
    if (name !== 'claude')
      t.notOk(line(name).includes('/pc pair'), `${name}: no /pc pair, which only Claude Code runs`);
  }
  t.ok(line('claude').includes('Tell the person: type `/pc pair`'), "Claude Code's prompt");
  for (const name of ['claude', 'opencode1', 'grok', 'goose'])
    t.ok(
      line(name).includes('runs without its tools, a lease'),
      `${name}: its tools read the file`
    );
  for (const name of ['grok', 'antigravity', 'opencode1', 'opencode2', 'goose'])
    t.ok(line(name).includes(TERMINAL), `${name}: pairing in a terminal`);
  // grok runs no headersHelper, so its tools read the key file through the plugin's bridge.
  t.notOk(line('grok').includes('/mcps'), 'grok signs no tools in apart');
  t.ok(line('antigravity').includes('`/mcp`, then Authenticate on program-clerk'));
  t.ok(line('antigravity').includes('start a new conversation'), "Antigravity's word");
  t.ok(line('opencode2').includes('`opencode mcp auth program-clerk`'), "OpenCode 2's sign-in");
  t.notOk(line('goose').includes('goose configure'), 'Goose signs no tools in apart');
  t.notOk(line('goose').includes('Tell the person'), 'Goose shows the line to the person');
  t.ok(line('goose').includes('of your own'), 'so it speaks to them');
});

test('a key expiring in the file: the MCP tools take the new one only where they read the file', t => {
  const line = name =>
    briefLines(plain({key: {name: 'laptop', expiresAt: ahead(73)}}), {
      app: APP,
      now: NOW,
      source: 'file',
      harness: HARNESS[name]
    })[1];
  for (const name of ['claude', 'opencode1', 'grok', 'goose'])
    t.ok(line(name).includes(', the MCP tools once the old key stops working'), name);
  for (const name of ['antigravity', 'opencode2']) {
    t.ok(line(name).includes('Running sessions take it by themselves; '), name);
    t.notOk(line(name).includes('MCP tools'), `${name}: its tools sign in apart`);
  }
});

test('a key from the variable leaves tools that read the key file with none, said at every start', t => {
  const out = briefLines(plain({}), {
    app: APP,
    now: NOW,
    source: 'variable',
    harness: HARNESS.claude
  });
  t.equal(out.length, 2);
  t.matchString(
    out[1],
    /^\[pc\] The hooks and scripts send PROGRAM_CLERK_KEY's key, and the MCP tools read the key file, which holds none, /
  );
  t.ok(out[1].includes("so the tools ask for Claude Code's own sign-in"));
  t.ok(out[1].includes('To give them a key, type `/pc pair`'), 'what to do');
  const opencode1 = briefLines(plain({}), {
    app: APP,
    now: NOW,
    source: 'variable',
    harness: HARNESS.opencode1
  })[1];
  t.ok(opencode1.includes('so the tools have no key'), "OpenCode 1's bridge sends none");
  t.ok(opencode1.includes(`To give them a key, run ${TERMINAL}`), 'in a terminal');
  const grok = briefLines(plain({}), {
    app: APP,
    now: NOW,
    source: 'variable',
    harness: HARNESS.grok
  })[1];
  t.ok(grok.includes('so the tools have no key'), "grok's bridge sends none either");
  for (const [source, harness] of [
    ['file', 'claude'],
    ['variable', 'antigravity'],
    ['variable', 'opencode2']
  ]) {
    t.deepEqual(
      briefLines(plain({}), {app: APP, now: NOW, source, harness: HARNESS[harness]}),
      ['[pc] lint ok'],
      `${source}, ${harness}: no line`
    );
  }
});

test('a page is linked on the app the server names, and named with no link when it names none', t => {
  t.matchString(renewalOf(null, 'file'), /the account's Keys page: type `\/pc pair`/);
  t.equal(
    briefLines(plain({proposalsOpen: 1}), {app: null, now: NOW})[0],
    "[pc] lint ok; 1 proposed rule waiting on the account's Proposals page"
  );
  const held = {
    status: 409,
    text: JSON.stringify({details: {current: {holder: 'h/x', takeoverAfter: 3600}}})
  };
  const at = app => claimLine(held, {resource: 'repo:r', role: 'repo:r', me: 'h/y', app});
  t.matchString(at(APP), /Agents page \(https:\/\/app\.pc\.example\/ui\/agents\)\./);
  t.matchString(at(null), /on the account's Agents page\. A cwd lease/);
  t.notOk(/https?:/.test(at(null)), 'no guessed link');
});

test('the app the server names: its origin from a 200 with a web address, and none otherwise', async t => {
  const answers = [
    [{body: {url: 'https://app.pc.example/'}}, 'https://app.pc.example'],
    [{body: {url: '/'}}, 'self'],
    [{status: 404, body: {}}, null],
    [{status: 401, body: {code: 'signInRequired'}}, null],
    [{body: {}}, null],
    [{body: {url: 'mailto:someone@example.com'}}, null],
    [{body: {url: 'http://['}}, null]
  ];
  const home = scratch();
  const env = hookEnv(home, null);
  try {
    for (const [answer, expected] of answers) {
      const server = await fakeServer({'GET /system/app': answer});
      try {
        const app = await appOf({base: server.base, key: ''}, {env});
        t.equal(app, expected === 'self' ? server.base : expected, JSON.stringify(answer));
      } finally {
        await server.close();
      }
    }
    const deadline = Date.now() + 500;
    t.equal(await appOf({base: DEAD, key: ''}, {deadline, env}), null, 'no answer');
  } finally {
    removeAll(home);
  }
});

test('handoffs waiting in other projects, and returned to their filer', t => {
  t.equal(
    lines(
      plain({
        handoffsWaiting: [
          {project: 'web', open: 1, oldest: hoursAgo(121)},
          {project: 'tool', open: 2, oldest: hoursAgo(26.1)}
        ]
      })
    )[1],
    '[pc] handoffs waiting over a day in other projects: web 1 (oldest 5 days), tool 2 (oldest 26 h); a session there picks them up'
  );
  t.deepEqual(lines(plain({handoffsWaiting: []})), ['[pc] lint ok']);
  t.equal(
    lines(
      plain({
        handoffsReturned: [{filer: 'github.com/example/x', returned: 1, oldest: hoursAgo(121)}]
      })
    )[1],
    '[pc] handoffs returned for rework over a day ago: github.com/example/x 1 (oldest 5 days); their filer resubmits them'
  );
  t.equal(
    lines(plain({latestLog: {updated: '2026-11-16T23:33:18Z', title: 'A log', scope: 'fleet'}}))[1],
    '[pc] last log 2026-11-16T23:33:18Z (all projects): A log'
  );
});

test("a queue kept one item to a note: the counts are the server's", t => {
  const brief = plain({project: {name: 'p', queue: {active: [], backlog: 0}}});
  t.ok(needsQueue(brief));
  const merged = withQueue(brief, {
    active: [{frontmatter: {title: 'A.', section: 'active', source: 'github example/p#1'}}],
    inbox: 1,
    backlog: 619,
    blocked: 1
  });
  t.equal(
    lines(merged)[1],
    '[pc] p: ACTIVE: A. (github example/p#1); 1 in the inbox to triage; 618/619 backlog ready; 1 blocked'
  );
  t.equal(withQueue(brief, {active: [], inbox: 0, backlog: 0, blocked: 0}), brief, 'no queue');
  t.notOk(needsQueue(plain({project: {name: 'p', queue: {active: ['X.'], backlog: 0}}})));
});

test('the GitHub line from the stored baseline', t => {
  const block = {
    repo: 'example/p',
    collectedAt: hoursAgo(3),
    items: {
      1: {state: 'open', isPr: false},
      2: {state: 'open', isPr: true},
      3: {state: 'closed', isPr: false}
    },
    advisories: {
      'GHSA-1': {state: 'published', cveId: null},
      'GHSA-2': {state: 'published', cveId: 'CVE-1'}
    },
    alerts: {codeScanning: {open: 2}, dependabot: {open: 0}},
    ci: {conclusion: 'success'}
  };
  t.equal(
    githubLine(block, NOW),
    `[pc] github example/p: 2 open (1 issues, 1 PRs); 1 advisories without CVE; alerts code scanning 2; CI success; collected ${hoursAgo(3).slice(0, 16).replace('T', ' ')} (3h ago)`
  );
  t.matchString(githubLine({...block, collectedAt: hoursAgo(50)}, NOW), /\(2d ago\)$/);
  const alerts = {dependabot: {open: 3, bySeverity: {}, asOf: '2026-11-01T00:00:00.000Z'}};
  t.matchString(githubLine({...block, alerts}, NOW), /; alerts dependabot 3 on 2026-11-01; /);
  const merged = {
    conclusion: 'failure',
    pullRequest: {number: 7, mergedAt: '2026-11-15T10:00:00Z'}
  };
  t.matchString(
    githubLine({...block, ci: merged}, NOW),
    /; CI failure, PR #7 merged 2026-11-15; collected /
  );
  t.matchString(
    githubLine({...block, ci: {conclusion: null, status: 'queued'}}, NOW),
    /; CI queued;/
  );
  const unrun = {conclusion: null, status: 'incomplete', unrun: ['a', 'b', 'c']};
  t.matchString(
    githubLine({...block, ci: unrun}, NOW),
    /; CI incomplete \(no machine ran a, b, c\);/
  );
  t.matchString(
    githubLine({...block, ci: {...unrun, unrun: ['a', 'b', 'c', 'd', 'e']}}, NOW),
    /; CI incomplete \(no machine ran a, b, c, and 2 more\);/
  );
  t.equal(githubLine(null, NOW), null);
});

test("a GitLab baseline's line, and which baselines a checkout's address points to", t => {
  const block = {
    repo: 'group/shop',
    forge: 'gitlab',
    collectedAt: hoursAgo(1),
    items: {5: {state: 'open', isPr: false}, '!5': {state: 'open', isPr: true}},
    ci: {conclusion: 'failure', status: 'failed'}
  };
  t.matchString(
    githubLine(block, NOW),
    /^\[pc\] gitlab group\/shop: 2 open \(1 issues, 1 MRs\); CI failure;/
  );
  const at = (identity, from = 'origin') => baselinesOf({identity, from});
  t.deepEqual(at('github.com/o/r'), ['github']);
  t.deepEqual(at('acme.ghe.com/o/r'), ['github']);
  t.deepEqual(at('gitlab.com/group/sub/shop'), ['gitlab']);
  t.deepEqual(at('codeberg.org/o/r'), ['forgejo']);
  t.deepEqual(at('gitea.com/o/r'), ['gitea']);
  t.deepEqual(
    at('git.example.com/team/app'),
    ['github', 'gitlab', 'forgejo', 'gitea'],
    'a self-hosted host: each'
  );
  t.deepEqual(at('shop', 'folder'), ['github'], 'no address: GitHub, as before');
  t.deepEqual(baselinesOf(null), ['github']);
});

test('the hook: a missing key and a refused key said, other failures silent, the trailer last', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'main-name'));
  const linked = join(home, 'other-name');
  git(repo, 'worktree', 'add', '-q', '--detach', linked);

  const named = await fakeServer({'GET /system/app': {body: {url: 'https://app.pc.example/'}}});
  let r = await runHook(
    'brief.mjs',
    {cwd: repo},
    hookEnv(home, null, {PROGRAM_CLERK_URL: named.base})
  );
  t.equal(r.code, 0);
  const {context, screen} = startOf(r.stdout);
  t.matchString(context, /^\[pc\] Program Clerk has no key, /, 'no key is one line');
  t.ok(context.includes('Tell the person: type `/pc pair` to pair this machine'), 'how to pair');
  t.ok(context.includes('runs without its tools, a lease'), "Claude Code's tools read it too");
  t.ok(context.includes('(https://app.pc.example/ui/keys)'), 'the Keys page on the app named');
  t.equal(context.split(/\r?\n/).length, 2, 'one line, ended');
  t.equal(
    screen,
    "Program Clerk: This machine isn't paired with your account yet. Type /pc pair to pair it.",
    'and the person sees it'
  );
  t.deepEqual(
    named.requests.map(q => `${q.method} ${q.path}`),
    ['GET /system/app'],
    'asking only for the app, which takes no key'
  );
  await named.close();
  r = await runHook('brief.mjs', {cwd: repo}, hookEnv(home, null, {PROGRAM_CLERK_URL: DEAD}));
  t.matchString(
    startOf(r.stdout).context,
    /account's Keys page, then start/,
    'no app answer: the page with no link'
  );

  r = await runHook('brief.mjs', {cwd: repo}, hookEnv(home, DEAD));
  t.deepEqual([r.code, r.stdout], [0, ''], 'an unreachable server is silent');

  let server = await fakeServer({
    'GET /system/resume-brief': {status: 401, body: {}},
    'GET /system/app': {body: {url: '/'}}
  });
  r = await runHook('brief.mjs', {cwd: repo}, hookEnv(home, server.base));
  t.equal(
    startOf(r.stdout).context,
    `[pc] Program Clerk refused the key (401): expired or recalled; ${renewalOf(server.base, 'variable')}\n`,
    'a refused key is one line, its Keys page on the app the server names'
  );
  await server.close();
  server = await fakeServer({'GET /system/resume-brief': {status: 401, body: {}}});
  r = await runHook('brief.mjs', {cwd: repo}, hookEnv(home, server.base));
  t.equal(
    startOf(r.stdout).context,
    `[pc] Program Clerk refused the key (401): expired or recalled; ${renewalOf(null, 'variable')}\n`,
    'a server that names no app: the page with no link'
  );
  await server.close();

  const paused = "This account is paused for maintenance by Program Clerk's operators.";
  server = await fakeServer({
    'GET /system/resume-brief': {
      status: 503,
      body: {error: paused, code: 'tenantSuspended', details: {reason: 'maintenance'}}
    },
    'GET /system/notices': {status: 503, body: {error: paused, code: 'tenantSuspended'}}
  });
  r = await runHook('brief.mjs', {cwd: repo, session_id: 'abc123'}, hookEnv(home, server.base));
  t.equal(startOf(r.stdout).screen, `Program Clerk: ${paused}`, "the server's own words");
  t.equal(
    startOf(r.stdout).context,
    `[pc] ${paused} Until the account is back, the plugin and its tools do nothing.\n`,
    "a suspension is one line, the server's text first, and no trailer"
  );
  t.equal(server.requests.filter(q => q.path === '/system/resume-brief').length, 1, 'asked once');
  t.equal(suspendedLine({status: 503, text: '{"code":"dataBusy","error":"x"}'}), null);
  await server.close();

  server = await fakeServer({
    'GET /system/resume-brief': ({url}) => ({
      body: plain({
        project: {name: url.searchParams.get('project'), queue: {active: [], backlog: 0}}
      })
    }),
    'POST /notes/query': ({json}) => ({
      body: {items: [], total: json.match.section === 'backlog' && !json.match.blocked_by ? 1 : 0}
    }),
    'GET /data/projects/main-name/data/github.json': {
      body: {
        repo: 'example/p',
        collected_at: new Date().toISOString(),
        items: {1: {state: 'closed', is_pr: true}},
        advisories: {},
        alerts: {dependabot: {unavailable: 'disabled', status: 403}},
        ci: null
      }
    },
    'GET /system/notices': {
      body: {notices: [{id: 'n1', text: 'Maintenance tonight.', minutes: null}]}
    }
  });
  const env = hookEnv(home, server.base);
  // The key file, so the tools have the key too and no line says otherwise.
  mkdirSync(dirname(personKeyFileOf(env)), {recursive: true});
  writeFileSync(personKeyFileOf(env), 'test-key\n');
  r = await runHook('brief.mjs', {cwd: linked, session_id: 'abc123'}, env);
  const out = r.stdout.trimEnd().split(/\r?\n/);
  t.ok(
    server.requests.some(q => q.url === '/system/resume-brief?project=main-name'),
    "a linked worktree asks for its main checkout's project"
  );
  t.equal(
    out[1],
    '[pc] main-name (github.com/example/main-name): 1/1 backlog ready',
    'the queue counted from its items'
  );
  t.matchString(out[2], /^\[pc\] github example\/p: 0 open/);
  t.equal(out[3], '[pc] notice: Maintenance tonight.', 'the notices before the trailer');
  t.equal(out.at(-1), TRAILER, 'the trailer last');
  t.notOk(
    server.requests.some(q => q.path.startsWith('/maintenance/')),
    'a start asks for no maintenance'
  );

  r = await runHook('brief.mjs', {cwd: home, session_id: 'abc123'}, hookEnv(home, server.base));
  t.ok(
    server.requests.some(q => q.url === '/system/resume-brief'),
    'outside a checkout: the account alone'
  );
  t.doesNotMatchString(r.stdout, /github|notice:/, 'no GitHub line, and a notice said once');
  t.equal(r.stdout.trimEnd().split(/\r?\n/).at(-1), TRAILER);
  await server.close();
  removeAll(home);
});

test("the hook names the route its key came by, the file's ahead of the variable's", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'p'));
  const expiresAt = new Date(Date.now() + 73 * 3600000).toISOString();
  const server = await fakeServer({
    'GET /system/resume-brief': {body: plain({key: {name: 'laptop', expiresAt}})}
  });
  const without =
    "[pc] The hooks and scripts send PROGRAM_CLERK_KEY's key, and the MCP tools read the key file";
  try {
    const env = hookEnv(home, server.base);
    let r = await runHook('brief.mjs', {cwd: repo}, env);
    t.ok(
      r.stdout.includes('and set PROGRAM_CLERK_KEY to it where the shell sets it.'),
      'the variable'
    );
    t.ok(r.stdout.includes(without), "Claude Code's tools left with no key");
    r = await runHook('brief.mjs', {cwd: repo}, env, ['--harness=antigravity']);
    t.notOk(r.stdout.includes(without), "Antigravity's tools have a key of their own");

    const file = personKeyFileOf(env);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, 'file-key\n');
    server.requests.length = 0;
    r = await runHook('brief.mjs', {cwd: repo}, env);
    t.ok(r.stdout.includes(`: ${PAIR_STEPS}`), "the file's route");
    t.notOk(r.stdout.includes(without), 'the tools read the same file');
    t.ok(
      server.requests.some(q => q.path === '/system/resume-brief' && q.auth === 'Bearer file-key'),
      "the file's key sent, though the variable holds another"
    );
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("the hook reads the key's approval end from its last renewal here", async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'p'));
  const expiresAt = new Date(Date.now() + 73 * 3600000).toISOString();
  const server = await fakeServer({
    'GET /system/resume-brief': {body: plain({key: {name: 'laptop', expiresAt}})}
  });
  try {
    const env = hookEnv(home, server.base);
    delete env.PROGRAM_CLERK_KEY;
    // Built here, so no file holds a key-shaped text for a secret scan to stop.
    const body = ['pck', 'AbCdEfGh', '23456789ABCDEFGHJKLMNPQR'].join('_');
    const file = personKeyFileOf(env);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, `${body + checksumOf(body)}\n`);
    const record = join(dirname(file), 'renewal.json');
    writeFileSync(
      record,
      JSON.stringify({id: 'pck_AbCdEfGh', at: expiresAt, renewsUntil: expiresAt})
    );
    const r = await runHook('brief.mjs', {cwd: repo}, env);
    t.ok(r.stdout.includes('when its 90-day approval ends'), 'Keep, from the file');
    writeFileSync(
      record,
      JSON.stringify({id: 'pck_ZzZzZzZz', at: expiresAt, renewsUntil: expiresAt})
    );
    const other = await runHook('brief.mjs', {cwd: repo}, env);
    t.ok(
      other.stdout.includes('Renewing stops nothing'),
      "another key's renewal says nothing of it"
    );
  } finally {
    await server.close();
    removeAll(home);
  }
});

test('the hook counts a queue of any size, reading its active items alone', async t => {
  const home = scratch();
  const repo = makeRepo(join(home, 'p'));
  const sections = {active: 1, inbox: 2, backlog: 1200, blocked: 3};
  const asked = [];
  const itemOf = (name, frontmatter) => ({path: `projects/p/queue/${name}.md`, frontmatter});
  const open = 'projects/q/queue/open.md';
  const held = [
    itemOf('b', {title: 'B.', section: 'backlog', blocked_by: [open]}),
    itemOf('c', {title: 'C.', section: 'backlog', blocked_by: ['projects/q/queue/closed.md']}),
    itemOf('d', {title: 'D.', section: 'backlog', blocked_by: ['By hand.']})
  ];
  const server = await fakeServer({
    'GET /system/resume-brief': {body: plain({project: {name: 'p', queue: {active: []}}})},
    'POST /notes/query': ({json}) => {
      asked.push(json);
      const kind = json.match?.blocked_by ? 'blocked' : json.match?.section;
      const items = {active: [itemOf('a', {title: 'A.', section: 'active'})], blocked: held};
      return {body: {items: items[kind] ?? [], total: sections[kind]}};
    },
    'POST /resolve': ({json}) => ({
      body: {items: json.wikilinks.map(link => ({filePath: link === open ? open : null}))}
    })
  });
  server.projects.set('github.com/example/p', 'p');
  const r = await runHook('brief.mjs', {cwd: repo}, hookEnv(home, server.base));
  t.matchString(
    r.stdout,
    /ACTIVE: A\.; 2 in the inbox to triage; 1198\/1200 backlog ready; 2 blocked/,
    'one whose blocker is closed is ready'
  );
  t.ok(
    asked.every(q => q.folder === 'projects/p/queue' && q.match.section !== undefined),
    'never the whole folder'
  );
  t.ok(
    asked.filter(q => q.match.section !== 'active' && !q.match.blocked_by).every(q => q.limit === 1)
  );

  const {'POST /resolve': resolves} = server.routes;
  server.routes['POST /resolve'] = {status: 500, body: {}};
  const unread = await runHook('brief.mjs', {cwd: repo}, hookEnv(home, server.base));
  t.matchString(unread.stdout, /its queue could not be read/, 'nor a guess at what is blocked');
  server.routes['POST /resolve'] = resolves;

  server.routes['POST /notes/query'] = {status: 500, body: {}};
  const failed = await runHook('brief.mjs', {cwd: repo}, hookEnv(home, server.base));
  t.matchString(failed.stdout, /its queue could not be read/);
  t.notOk(/backlog ready/.test(failed.stdout), 'never a count of nothing');
  await server.close();
  removeAll(home);
});

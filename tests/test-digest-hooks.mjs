import {execFile} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import test from 'tape-six';
import {withoutControls} from '../plugins/program-clerk/scripts/lib/style.mjs';
import {fakeServer, hookEnv, makeRepo, removeAll, runHook, scratch} from './helpers.mjs';

const STATE = {
  project: {
    found: true,
    name: 'p',
    logs: [{title: 'p: the last session', summary: 'Built a thing.', at: '2026-11-16T00:00:00Z'}],
    sessions: {unlogged: []},
    notices: [],
    changes: null,
    handoffs: {open: [], returned: []}
  },
  stalls: null
};

const withRepo = async (fn, routes = {}) => {
  const home = scratch();
  const server = await fakeServer({
    'POST /system/resume-project': {body: STATE},
    ...routes
  });
  try {
    await fn({home, server, repo: makeRepo(join(home, 'p'), null)});
  } finally {
    await server.close();
    removeAll(home);
  }
};

test('another prompt leaves the hook at its first test, with no call', async t => {
  await withRepo(async ({home, server, repo}) => {
    for (const prompt of ['hello', '/pickup me', 'run /pickup', '/pickuply']) {
      const r = await runHook(
        'digest.mjs',
        {prompt, session_id: 's1', cwd: repo},
        hookEnv(home, server.base)
      );
      t.equal(r.code, 0);
      t.equal(r.stdout, '', `${prompt}: no output`);
    }
    t.equal(server.requests.length, 0);
  });
});

test('/pickup names the notes past their size bound by that check alone, or by the report of a server without it', async t => {
  const sizeBound = {
    count: 1,
    advisory: true,
    samples: [
      {
        id: 'r1',
        filePath: 'projects/p/plans/big.md',
        role: 'record',
        bytes: 29990,
        bound: 20480,
        remedy: 'trim it by hand'
      }
    ]
  };
  const check = 'GET /system/lint/sizeBound';
  const report = {
    'GET /system/lint': {body: {ok: true, totalIssues: 0, checks: {sizeBound: sizeBound}}}
  };
  const contextOf = async (home, server, repo) => {
    const r = await runHook(
      'digest.mjs',
      {prompt: '/pickup', session_id: 's1', cwd: repo},
      hookEnv(home, server.base)
    );
    return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  };
  const asked = server => server.requests.map(r => r.path).filter(p => /^\/system\/lint/.test(p));
  const isNamed = context =>
    context.includes(
      '- Past its size bound: projects/p/plans/big.md, 29,990 of 20,480 bytes; trim it by hand'
    );
  await withRepo(
    async ({home, server, repo}) => {
      t.ok(isNamed(await contextOf(home, server, repo)));
      t.deepEqual(asked(server), ['/system/lint/sizeBound'], 'and the report is not read');
    },
    {...report, [check]: {body: sizeBound}}
  );
  for (const [status, code] of [
    [404, 'routeNotFound'],
    [501, 'notSupported']
  ])
    await withRepo(
      async ({home, server, repo}) => {
        t.ok(isNamed(await contextOf(home, server, repo)), `a ${status}: by the report`);
      },
      {...report, [check]: {status, body: {code}}}
    );
  await withRepo(
    async ({home, server, repo}) => {
      const context = await contextOf(home, server, repo);
      t.ok(context.includes('# p\n'));
      t.matchString(context, /The size bounds could not be read/);
      t.deepEqual(asked(server), ['/system/lint/sizeBound'], 'a failure asks for no more work');
    },
    {...report, [check]: {status: 500, body: {code: 'internal'}}}
  );
  await withRepo(async ({home, server, repo}) => {
    const context = await contextOf(home, server, repo);
    t.ok(context.includes('# p\n'), 'a server with no lint answer still gets its digest');
    t.notOk(context.includes('Past its size bound'));
    t.notOk(context.includes('The size bounds could not be read'), 'and no problem');
  });
});

test('/pickup shows the digest and puts it in the context behind a random tag', async t => {
  await withRepo(async ({home, server, repo}) => {
    const env = hookEnv(home, server.base, {CLAUDE_CODE_ENTRYPOINT: 'cli'});
    for (const prompt of ['/pickup', '  /program-clerk:pickup  ']) {
      const r = await runHook('digest.mjs', {prompt, session_id: 's1', cwd: repo}, env);
      t.equal(r.code, 0);
      const out = JSON.parse(r.stdout);
      t.ok(out.systemMessage.includes('\x1b['), 'styled for a terminal');
      const context = out.hookSpecificOutput.additionalContext;
      const tag = /^\[pc\] The \/pickup digest, between <(pc-digest-[0-9a-f]{12})> tags\./.exec(
        context
      )?.[1];
      t.ok(tag, `${prompt}: tagged`);
      t.ok(context.endsWith(`</${tag}>`));
      t.ok(context.includes('# p\n\n## How we finished\np: the last session\nBuilt a thing.'));
      t.ok(context.includes('Drift:\nDRIFT since last baseline:\n  (no baseline recorded yet)'));
      t.notOk(/could not be read/.test(context), 'an account that answers everything');
    }
  });
});

test("/pickup names the session after its project, and never over the person's own name", async t => {
  await withRepo(async ({home, server}) => {
    // With no origin, it reads no forge.
    const repo = makeRepo(join(home, 'checkout'), null);
    mkdirSync(join(repo, '.program-clerk'));
    writeFileSync(join(repo, '.program-clerk', 'project'), 'p\n');
    const env = hookEnv(home, server.base);
    const titleOf = async (payload, more = {}) => {
      const r = await runHook(
        'digest.mjs',
        {prompt: '/pickup', session_id: 's1', cwd: repo, ...payload},
        {...env, ...more}
      );
      return JSON.parse(r.stdout).hookSpecificOutput;
    };
    t.equal((await titleOf({})).sessionTitle, 'p', "the project's name, not the folder's");
    const named = await titleOf({session_title: 'mine'});
    t.notOk('sessionTitle' in named, 'a name the person gave stays');
    t.ok(named.additionalContext.includes('# p\n'));
    const grok = await titleOf({}, {GROK_HOOK_EVENT: 'UserPromptSubmit'});
    t.notOk('sessionTitle' in grok, 'a harness that documents no title gets none');
  });
});

test('/pickup with no key or no server says nothing, so the skill runs the script', async t => {
  await withRepo(async ({home, repo}) => {
    const payload = {prompt: '/pickup', session_id: 's1', cwd: repo};
    t.equal((await runHook('digest.mjs', payload, hookEnv(home, null))).stdout, '');
    const dead = hookEnv(home, 'http://127.0.0.1:9');
    t.equal((await runHook('digest.mjs', payload, dead)).stdout, '');
  });
});

test('/pickup lists a version marked wrong in a draw, and says nothing of a server without draws', async t => {
  const draws = {
    draws: [
      {
        id: 'd1',
        drawnAt: '2026-11-22T23:00:00Z',
        drawnBy: 'Dana',
        versions: [
          {
            versionId: 7,
            recordId: 'r7',
            path: 'topics/seven.md',
            at: '2026-11-21T10:00:00Z',
            keyName: 'desk agent',
            verdict: 'wrong',
            note: 'The date is off.',
            decidedAt: '2026-11-22T23:05:00Z',
            decidedBy: 'Dana',
            fixedAt: null,
            fixedBy: null
          }
        ]
      }
    ]
  };
  const payload = repo => ({prompt: '/pickup', session_id: 's1', cwd: repo});
  await withRepo(
    async ({home, server, repo}) => {
      const r = await runHook('digest.mjs', payload(repo), hookEnv(home, server.base));
      const context = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
      t.ok(
        context.includes(
          '- Marked wrong in a draw: topics/seven.md, written 2026-11-21 by desk agent, marked 2026-11-22 by Dana: The date is off.'
        )
      );
      t.ok(
        server.requests.some(req => req.url === '/draws?limit=100'),
        'the newest draws read'
      );
    },
    {'GET /draws': {body: draws}}
  );
  for (const [status, routes] of [
    [404, {}],
    [501, {'GET /draws': {status: 501, body: {code: 'notSupported'}}}]
  ]) {
    await withRepo(async ({home, server, repo}) => {
      const r = await runHook('digest.mjs', payload(repo), hookEnv(home, server.base));
      const context = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
      t.notOk(context.includes('Marked wrong'), `a ${status}: no line`);
      t.notOk(context.includes('The draws could not be read'), 'and no problem');
    }, routes);
  }
  await withRepo(
    async ({home, server, repo}) => {
      const r = await runHook('digest.mjs', payload(repo), hookEnv(home, server.base));
      const context = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
      t.ok(context.includes('The draws could not be read: the draws: 500'), 'a 500 is a problem');
    },
    {'GET /draws': {status: 500, body: {code: 'broken'}}}
  );
});

test('/pickup says how many proposed rules wait and where, and says nothing of a server without them', async t => {
  const payload = repo => ({prompt: '/pickup', session_id: 's1', cwd: repo});
  const digestWith = async routes => {
    let seen;
    await withRepo(async ({home, server, repo}) => {
      const r = await runHook('digest.mjs', payload(repo), hookEnv(home, server.base));
      const out = JSON.parse(r.stdout);
      seen = {
        context: out.hookSpecificOutput.additionalContext,
        screen: withoutControls(out.systemMessage),
        urls: server.requests.map(req => req.url)
      };
    }, routes);
    return seen;
  };
  const line = '1 proposed rule to accept or reject (https://app.pc.example/ui/proposals)';
  const app = {'GET /system/app': {body: {url: 'https://app.pc.example/'}}};
  const open = {'GET /proposals': {body: {count: 1, items: [{heading: '## A rule'}]}}};

  const waiting = await digestWith({...app, ...open});
  t.ok(waiting.context.includes(`## Waiting for you\n- ${line}`), 'in the context');
  t.ok(waiting.screen.includes(line), 'and on the screen');
  t.ok(waiting.urls.includes('/proposals?status=open'), 'the open ones alone are read');

  const none = await digestWith({...app, 'GET /proposals': {body: {count: 0, items: []}}});
  t.notOk(none.context.includes('proposed rule'), 'none waits: no line');
  t.notOk(none.urls.includes('/system/app'), 'and the app is not asked for');

  for (const [status, routes] of [
    [404, {}],
    [501, {'GET /proposals': {status: 501, body: {code: 'notSupported'}}}]
  ]) {
    const {context} = await digestWith(routes);
    t.notOk(context.includes('proposed rule'), `a ${status}: no line, and no problem`);
  }
  const broken = await digestWith({'GET /proposals': {status: 500, body: {code: 'broken'}}});
  t.ok(
    broken.context.includes('The proposed rules could not be read: the proposed rules: 500'),
    'a 500 is a problem'
  );
});

test("/pickup's waiting counts are the server's one computation, its own where the server has none", async t => {
  const payload = repo => ({prompt: '/pickup', session_id: 's1', cwd: repo});
  const digestWith = async routes => {
    let seen;
    await withRepo(async ({home, server, repo}) => {
      const r = await runHook('digest.mjs', payload(repo), hookEnv(home, server.base));
      seen = {
        context: JSON.parse(r.stdout).hookSpecificOutput.additionalContext,
        urls: server.requests.map(req => req.url)
      };
    }, routes);
    return seen;
  };
  // One Inbox item in the project's own queue notes.
  const queue = {
    'POST /notes/query': ({json}) => ({
      body: {
        items:
          json.folder === 'projects/p/queue'
            ? [
                {
                  path: 'projects/p/queue/new.md',
                  frontmatter: {title: 'A new thread', section: 'inbox', filed: '2026-12-08'}
                }
              ]
            : []
      }
    })
  };
  const app = {'GET /system/app': {body: {url: 'https://app.pc.example/'}}};
  const waiting = inboxItems => ({
    'GET /system/waiting': {body: {proposalsOpen: 2, inboxItems, drawsWrong: 0}}
  });
  const rules = '2 proposed rules to accept or reject (https://app.pc.example/ui/proposals)';

  const served = await digestWith({
    ...queue,
    ...app,
    ...waiting([
      {project: 'other', count: 5},
      {project: 'p', count: 3}
    ])
  });
  t.ok(
    served.context.includes(
      `## Waiting for you\n- ${rules}\n- 3 items in the Inbox to triage, listed under Open`
    ),
    "the server's counts, the project's own Inbox among them"
  );
  t.notOk(served.urls.includes('/proposals?status=open'), 'one read for both');

  const uncounted = await digestWith({...queue, ...app, ...waiting(null)});
  t.ok(
    uncounted.context.includes(`- ${rules}\n- 1 item in the Inbox to triage, listed under Open`),
    'a store that counts no Inbox: the queue notes counted'
  );

  const older = await digestWith({
    ...queue,
    ...app,
    'GET /proposals': {body: {count: 1, items: [{heading: '## A rule'}]}}
  });
  t.ok(
    older.context.includes('- 1 proposed rule to accept or reject') &&
      older.context.includes('- 1 item in the Inbox to triage, listed under Open'),
    'a server without the route: the proposals and the queue notes read as before'
  );
  t.ok(older.urls.includes('/proposals?status=open'));
});

test("/pickup ends with the account's deletion an admin asked for, and says nothing of it when none waits", async t => {
  const deletion =
    'An admin asked to delete this account: it is deleted at 2026-12-27 14:00 UTC and is read-only until then. An admin can stop the deletion at https://accounts.apodictum.com/';
  const terms =
    "You have not accepted Apodictum's current terms (2026-12-20). Accept them at https://accounts.apodictum.com/";
  const payload = repo => ({prompt: '/pickup', session_id: 's1', cwd: repo});
  await withRepo(
    async ({home, server, repo}) => {
      const r = await runHook('digest.mjs', payload(repo), hookEnv(home, server.base));
      const out = JSON.parse(r.stdout);
      t.matchString(
        withoutControls(out.systemMessage),
        new RegExp(
          `This account is to be deleted\\S*\\n${deletion.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`
        ),
        'the last section, on the screen'
      );
      const context = out.hookSpecificOutput.additionalContext;
      t.ok(
        context.includes(`## This account is to be deleted\n${deletion}\n</pc-digest-`),
        'and last in the context'
      );
      t.notOk(context.includes('An upgrade'), "the operator's notices stay the session hooks'");
      t.ok(
        context.includes(`## Terms to accept\n${terms}\n\n## This account`),
        'the terms above it'
      );
    },
    {
      'GET /system/notices': {
        body: {
          notices: [
            {id: 'deletion-2026-12-27T14:00:00.000Z', text: deletion, minutes: null},
            {id: 'terms-2026-12-20', text: terms, minutes: null},
            {id: 'op', text: 'An upgrade', startsAt: '2026-12-01T10:00:00Z', minutes: 30}
          ]
        }
      }
    }
  );
  for (const [label, routes] of [
    ['none waits', {'GET /system/notices': {body: {notices: []}}}],
    ['a server with no notices', {}]
  ]) {
    await withRepo(async ({home, server, repo}) => {
      const r = await runHook('digest.mjs', payload(repo), hookEnv(home, server.base));
      const context = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
      t.notOk(context.includes('to be deleted'), `${label}: no section`);
      t.notOk(context.includes('The notices could not be read'), `${label}: and no problem`);
    }, routes);
  }
});

const handoffsOf = length =>
  Array.from({length}, (_, i) => ({
    kind: 'run-check',
    from: `h/${i}`,
    created: '2026-11-16T00:00:00Z',
    bodyFirstLine: `Record the batch of \`module-${i}\` into its file, with **every** verdict.`
  }));
const waiting = open => ({...STATE, project: {...STATE.project, handoffs: {open, returned: []}}});

test("a digest over Claude Code's cap is cut in both copies, says so, and is kept whole in a file", async t => {
  const handoffs = handoffsOf(120);
  const state = waiting(handoffs);
  const payload = repo => ({prompt: '/pickup', session_id: 's1', cwd: repo});
  const routes = {'POST /system/resume-project': {body: state}};
  await withRepo(async ({home, server, repo}) => {
    const env = hookEnv(home, server.base, {CLAUDE_CODE_ENTRYPOINT: 'cli'});
    const out = JSON.parse((await runHook('digest.mjs', payload(repo), env)).stdout);
    const {additionalContext: context} = out.hookSpecificOutput;
    t.ok(context.length <= 10_000, `the context: ${context.length}`);
    t.ok(out.systemMessage.length <= 10_000, `the screen: ${out.systemMessage.length}`);
    t.matchString(context, /<\/pc-digest-[0-9a-f]{12}>$/, 'the tag is closed');
    const [, count, path] =
      /^Cut to fit: (\d+) lines\. The whole digest: (.+)$/m.exec(context) ?? [];
    t.ok(count > 0 && out.systemMessage.includes(path), 'the person is told where the rest is');
    const whole = readFileSync(path, 'utf8');
    t.ok(handoffs.every(({from}) => whole.includes(` from ${from}, `)));
    t.ok(context.includes('Drift:'), 'what follows the long list stays');
  }, routes);
  await withRepo(async ({home, server, repo}) => {
    const {stdout} = await runHook('digest.mjs', payload(repo), hookEnv(home, server.base));
    t.notOk(stdout.includes('Cut to fit'), 'a short one is whole');
  });
});

const SCRIPT = fileURLToPath(
  new URL('../plugins/program-clerk/scripts/digest.mjs', import.meta.url)
);

test('a digest longer than the agent is shown of an output is cut by the script, and kept whole', async t => {
  const handoffs = handoffsOf(500);
  const print = async ({home, server, repo}, session) => {
    const env = {...hookEnv(home, server.base), ...session};
    return (await promisify(execFile)(process.execPath, [SCRIPT], {cwd: repo, env})).stdout;
  };
  await withRepo(
    async place => {
      for (const [variable, shows] of [
        ['COPILOT_AGENT_SESSION_ID', 20_440],
        ['CODEX_SESSION_ID', 40_000],
        ['ANTIGRAVITY_ROOT_CONVERSATION_ID', 10_000],
        ['KIRO_SESSION_ID', 30_000],
        ['CLAUDE_CODE_SESSION_ID', 30_000]
      ]) {
        const out = await print(place, {[variable]: 'abc-123'});
        t.ok(Buffer.byteLength(out) <= shows, `${variable}: ${Buffer.byteLength(out)} bytes`);
        const [title, said] = out.split(/\r?\n/);
        t.equal(title, '# p');
        const [, path] = /^Cut to fit: \d+ lines\. The whole digest: (.+)$/.exec(said) ?? [];
        const whole = readFileSync(path, 'utf8');
        t.ok(
          handoffs.every(({from}) => whole.includes(` from ${from}, `)),
          'the file has it all'
        );
      }
    },
    {'POST /system/resume-project': {body: waiting(handoffs)}}
  );
  await withRepo(async place => {
    const out = await print(place, {CODEX_SESSION_ID: 'abc-123'});
    t.ok(out.startsWith('# p\n\n## How we finished') && !out.includes('Cut to fit'), out);
  });
});

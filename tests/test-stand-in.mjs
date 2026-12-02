// The containers' stand-in API against the plugin's own scripts: what `/wrap` writes there, the next
// `/pickup` reads back, so the wrap stage on the stand-in checks the marker it checks on the account.

import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'tape-six';
import {BRIEF, wrapStandIn} from './containers/stand-in.mjs';
import {
  contextOf,
  fakeServer,
  hookEnv,
  makeRepo,
  removeAll,
  runHook,
  runScript,
  scratch
} from './helpers.mjs';

const SESSION = '0123abcd-4567-89ef-0123-456789abcdef';

test("the stand-in's brief reads as an account with nothing to report", async t => {
  const home = scratch();
  const top = makeRepo(join(home, 'proj'), null);
  const server = await fakeServer({'GET /system/resume-brief': BRIEF});
  try {
    const r = await runHook('brief.mjs', {cwd: top}, hookEnv(home, server.base));
    t.matchString(r.stdout, /^\[pc\] lint ok$/m);
    t.notOk(r.stdout.includes('undefined'), r.stdout);
  } finally {
    await server.close();
    removeAll(home);
  }
});

test("a wrap's log on the stand-in is the next /pickup's last log", async t => {
  const home = scratch();
  const top = makeRepo(join(home, 'proj'), null);
  const {routes, store} = wrapStandIn('proj');
  const server = await fakeServer(routes);
  try {
    const env = hookEnv(home, server.base, {CLAUDE_CODE_SESSION_ID: SESSION});
    const log = join(home, 'log.txt');
    writeFileSync(log, 'title: Built marker-x1\nsummary: It is built.\n---\nDid it.\n');
    const r = await runScript('wrap.mjs', [log], {cwd: top, env});
    t.deepEqual([r.code, r.stderr], [0, ''], 'the wrap lands');
    t.equal(store.logs.size, 1, "the log's text is kept");
    t.ok(store.baseline, 'and the baseline');
    const payload = {prompt: '/pickup', session_id: SESSION, cwd: top};
    const context = contextOf((await runHook('digest.mjs', payload, env)).stdout);
    t.matchString(context, /^proj: Built marker-x1 \(\d{4}-\d{2}-\d{2}\)$/m, 'the last log');
    t.matchString(context, /^The log: projects\/proj\/data\/sessions\/logs\/\S+\.markdown, /m);
    t.notOk(/no baseline/i.test(context), 'the baseline is read back');
  } finally {
    await server.close();
    removeAll(home);
  }
});

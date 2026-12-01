// A suspended account, met by a script's call through `request`: the server's text as one plain line,
// and no call after it. `handoff.mjs who` reads only the mode, through the hooks' `call`, which falls
// back to the default as a hook does.

import {mkdirSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import {dirname, join} from 'node:path';
import test from 'tape-six';
import {personKeyFileOf} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {digestRun} from '../plugins/program-clerk/scripts/lib/digest-run.mjs';
import {hookEnv, makeRepo, removeAll, runScript, scratch} from './helpers.mjs';

const TEXT = 'This account is paused for maintenance. Write to support@example.com to resume it.';
const LINE = `[pc] ${TEXT} Until the account is back, the plugin and its tools do nothing.`;
const SESSION = '0123abcd-4567-89ef-0123-456789abcdef';

/** A server that answers every call as a suspended account's does, and counts them. */
const suspendedServer = async () => {
  let calls = 0;
  const body = JSON.stringify({error: TEXT, code: 'tenant_suspended', details: {reason: 'x'}});
  const server = http.createServer((req, res) => {
    ++calls;
    req.resume();
    req.on('end', () => {
      res.writeHead(503, {'content-type': 'application/json'});
      res.end(body);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    calls: () => calls,
    close: () =>
      new Promise(resolve => {
        server.closeAllConnections();
        server.close(resolve);
      })
  };
};

const setUp = async () => {
  const home = scratch();
  const top = makeRepo(join(home, 'proj'));
  const server = await suspendedServer();
  const env = hookEnv(home, server.base, {CLAUDE_CODE_SESSION_ID: SESSION});
  const done = async () => {
    await server.close();
    removeAll(home);
  };
  return {home, top, server, env, done};
};

test("every script that calls request says a suspended account's text as one line, and stops", async t => {
  const {home, top, server, env, done} = await setUp();
  const log = join(home, 'log.txt');
  writeFileSync(log, 'title: Built it\nsummary: It is built.\n---\nDid it.\n');
  const patch = join(home, 'change.patch');
  writeFileSync(patch, 'diff --git a/x b/x\n');
  // Each script, its exit status on a failed call, and the calls it makes before any answer.
  const runs = [
    ['queue.mjs', ['list', 'proj'], 1, 1],
    ['wrap.mjs', [log], 1, 1],
    ['wrap.mjs', ['baseline'], 1, 1],
    ['check.mjs', [], 1, 1],
    ['lint.mjs', [], 2, 1],
    ['handoff.mjs', ['fetch', 'h1'], 1, 1],
    ['handoff.mjs', ['attach', 'h1', '--file', patch], 1, 1],
    ['sweep/sweep.mjs', ['begin'], 1, 2],
    ['sweep/enrich.mjs', ['prepare', '--holder=h1'], 1, 1],
    ['sweep/compact.mjs', ['plan', 'projects/proj/logs/', '--holder=h1'], 1, 1],
    ['sweep/triage.mjs', ['prepare', 'new_tag'], 1, 1]
  ];
  try {
    for (const [name, args, code, calls] of runs) {
      const what = `${name} ${args[0] === log ? '<log>' : args.join(' ')}`;
      const before = server.calls();
      const r = await runScript(name, args, {cwd: top, env});
      t.deepEqual([r.code, r.stderr], [code, `${LINE}\n`], what);
      t.notOk(r.stdout.includes('tenant_suspended'), `${what}: no raw answer`);
      t.equal(server.calls() - before, calls, `${what}: no call after the answer`);
    }
  } finally {
    await done();
  }
});

test("a suspended account's key is said as the account's state, not as a key to replace", async t => {
  const {top, env, done} = await setUp();
  try {
    const file = personKeyFileOf(env);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, 'pck_ABCdef12_3456\n', {mode: 0o600});
    const r = await runScript('key.mjs', ['show'], {cwd: top, env});
    t.equal(r.code, 0);
    t.ok(r.stdout.endsWith(`\n${LINE}\n`), r.stdout);
    t.notOk(r.stdout.includes('make a new one'));
  } finally {
    await done();
  }
});

test("/pickup's digest on a suspended account is the line alone", async t => {
  const {top, env, done} = await setUp();
  try {
    const gh = () => Promise.reject(new Error('no GitHub in this test'));
    const error = await digestRun({cwd: top, env, gh}).then(
      () => null,
      e => e
    );
    t.equal(error?.message, LINE);
  } finally {
    await done();
  }
});

import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import {join} from 'node:path';
import test from 'tape-six';
import {outageMarker} from '../plugins/program-clerk/scripts/lib/call.mjs';
import {request} from '../plugins/program-clerk/scripts/lib/http.mjs';
import {removeAll, scratch} from './helpers.mjs';

/** A server answering each request with the next of `answers`, the last one repeated. */
const serve = async answers => {
  let count = 0;
  const server = http.createServer((_, res) => {
    const [status, body = {}, headers = {}] = answers[Math.min(count++, answers.length - 1)];
    res.writeHead(status, {'content-type': 'application/json', ...headers});
    res.end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    conn: {base: `http://127.0.0.1:${server.address().port}`, key: 'k'},
    count: () => count,
    close: () => new Promise(resolve => server.close(resolve))
  };
};

const clock = (start = Date.parse('2026-11-17T00:00:00Z')) => {
  const c = {
    at: start,
    waits: [],
    now: () => c.at,
    wait: async ms => {
      c.waits.push(ms);
      c.at += ms;
    }
  };
  return c;
};

const withHome = async fn => {
  const home = scratch();
  try {
    await fn({XDG_CACHE_HOME: home});
  } finally {
    removeAll(home);
  }
};

test('an answer that applied nothing is sent again, and the first answer clears the mark', async t => {
  const s = await serve([
    [503, {code: 'tenantUnavailable'}],
    [200, {ok: true}]
  ]);
  await withHome(async env => {
    const c = clock();
    const answer = await request(s.conn, '/x', {method: 'POST', body: {}, env, ...c});
    t.equal(answer.status, 200);
    t.deepEqual(c.waits, [250]);
    t.equal(existsSync(outageMarker(env)), false, 'no mark is left');
  });
  await s.close();
});

test("an outage's deadline is shared: a call meeting another's mark waits only what is left", async t => {
  const s = await serve([[502]]);
  await withHome(async env => {
    const c = clock();
    mkdirSync(join(env.XDG_CACHE_HOME, 'program-clerk'), {recursive: true});
    writeFileSync(outageMarker(env), `${new Date(c.at - 80_000).toISOString()}\n`);
    const answer = await request(s.conn, '/x', {env, ...c});
    t.equal(answer.status, 502, 'past the deadline, the last answer');
    t.equal(
      c.waits.reduce((a, b) => a + b, 0),
      10_000,
      'ninety seconds from the first failure, not from this call'
    );
    t.equal(existsSync(outageMarker(env)), true, 'the mark stands until an answer clears it');
  });
  await s.close();
});

test("a suspended account's 503 ends the call at once with its line, never waited out", async t => {
  const s = await serve([[503, {error: 'paused', code: 'tenantSuspended'}, {'retry-after': '5'}]]);
  await withHome(async env => {
    const c = clock();
    const error = await request(s.conn, '/x', {env, ...c}).then(
      () => null,
      e => e
    );
    t.equal(
      error?.message,
      '[pc] paused Until the account is back, the plugin and its tools do nothing.'
    );
    t.deepEqual([s.count(), c.waits], [1, []], 'sent once, with no wait');
    t.equal(existsSync(outageMarker(env)), false, 'no mark is left');
  });
  await s.close();
});

test('a write is not sent again after an answer that may have applied it', async t => {
  const s = await serve([[502]]);
  await withHome(async env => {
    const c = clock();
    mkdirSync(join(env.XDG_CACHE_HOME, 'program-clerk'), {recursive: true});
    writeFileSync(outageMarker(env), `${new Date(c.at - 30_000).toISOString()}\n`);
    const answer = await request(s.conn, '/x', {method: 'PUT', body: 'text', env, ...c});
    t.equal(answer.status, 502);
    t.equal(s.count(), 1);
    t.deepEqual(c.waits, []);
    t.ok(existsSync(outageMarker(env)), "a write's 502 doesn't end the outage");
  });
  await s.close();
});

test("an error's next step and what it applied decide whether a write goes again", async t => {
  const cases = [
    [[503, {code: 'verificationUnavailable', next: 'retry', applied: 'unknown'}], 503, []],
    [[503, {code: 'pullsBusy', next: 'retry', applied: 'none'}], 200, [250]],
    [[503, {code: 'tenantUnavailable', next: 'wait', applied: 'none'}], 503, []],
    [[503, {code: 'notAGitRepo', next: 'mend', applied: 'none'}], 503, []]
  ];
  for (const [first, status, waits] of cases) {
    const s = await serve([first, [200, {ok: true}]]);
    await withHome(async env => {
      const c = clock();
      const answer = await request(s.conn, '/x', {method: 'POST', body: {}, env, ...c});
      t.deepEqual(
        [answer.status, c.waits],
        [status, waits],
        `${first[1].next}, ${first[1].applied}`
      );
      t.equal(existsSync(outageMarker(env)), false, 'no mark is left');
    });
    await s.close();
  }
});

test("a 500 is final, even a read's that says to retry: the route failed, and no outage is marked", async t => {
  const s = await serve([
    [500, {code: 'renderFailed', next: 'retry', applied: 'unknown'}],
    [200, {ok: true}]
  ]);
  await withHome(async env => {
    const c = clock();
    t.equal((await request(s.conn, '/x', {env, ...c})).status, 500);
    t.deepEqual([s.count(), c.waits], [1, []], 'sent once, with no wait');
    t.equal(existsSync(outageMarker(env)), false, 'no mark is left');
  });
  await s.close();
});

test('a 429 with no Retry-After is answered at once, whatever its fields say', async t => {
  const s = await serve([[429, {code: 'rateLimited', next: 'retry', applied: 'none'}], [200]]);
  await withHome(async env => {
    const c = clock();
    t.equal((await request(s.conn, '/x', {method: 'POST', body: {}, env, ...c})).status, 429);
    t.deepEqual([s.count(), c.waits], [1, []]);
  });
  await s.close();
});

test('a 429 waits for its Retry-After', async t => {
  const s = await serve([[429, {}, {'retry-after': '2'}], [200]]);
  await withHome(async env => {
    const c = clock();
    t.equal((await request(s.conn, '/x', {env, ...c})).status, 200);
    t.deepEqual(c.waits, [2000]);
  });
  await s.close();
});

test('no server: a read waits out its window, then answers null', async t => {
  const s = await serve([[200]]);
  await s.close();
  await withHome(async env => {
    const c = clock();
    t.equal(await request(s.conn, '/x', {env, outageMs: 3_000, ...c}), null);
    t.equal(
      c.waits.reduce((a, b) => a + b, 0),
      3_000
    );
  });
});

test("a request's own headers go out beside the key, and the answer carries the response's", async t => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers);
    res.writeHead(200, {'content-type': 'application/json', etag: '"abc"'});
    res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await withHome(async env => {
    const conn = {base: `http://127.0.0.1:${server.address().port}`, key: 'k'};
    const answer = await request(conn, '/x', {
      method: 'PUT',
      body: {},
      headers: {'if-match': '"abc"', authorization: 'Bearer other'},
      env
    });
    t.equal(answer.headers.get('etag'), '"abc"');
    t.equal(seen[0]['if-match'], '"abc"');
    t.equal(seen[0].authorization, 'Bearer k', "a header of the caller's never replaces the key");
  });
  await new Promise(resolve => server.close(resolve));
});

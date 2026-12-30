import test from 'tape-six';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import {dirname, join} from 'node:path';
import {DEAD, fakeServer, hookEnv, removeAll, scratch} from './helpers.mjs';
import {call, outageMarker, suspensionOf} from '../plugins/program-clerk/scripts/lib/call.mjs';
import {request} from '../plugins/program-clerk/scripts/lib/http.mjs';

// Each path answers its script in turn, the last answer repeated: '503:tenantUnavailable' is a 503
// whose body names that code, '503:dataBusy:retry:none' also its next step and what it applied,
// '503' one with no code, as a balancer's.
const scripted = scripts => {
  const seen = {};
  const routes = {};
  for (const [key, script] of Object.entries(scripts)) {
    routes[key] = () => {
      const n = (seen[key] = (seen[key] ?? 0) + 1);
      const [status, code, next, applied] = script[Math.min(n, script.length) - 1].split(':');
      return {
        status: Number(status),
        body: code
          ? {code, ...(next && {next}), ...(applied && {applied})}
          : status === '200'
            ? {ok: true}
            : 'Service Unavailable'
      };
    };
  }
  return routes;
};

test('which answers a call sends again, how often, and the remembered outage', async t => {
  const home = scratch();
  const env = {XDG_CACHE_HOME: join(home, 'cache'), PROGRAM_CLERK_RETRY_DELAYS: '50 50'};
  const marker = outageMarker(env);
  const server = await fakeServer(
    scripted({
      'POST /w-unreached': ['503:tenantUnavailable', '200'],
      'POST /w-unverified': ['503:verificationUnavailable', '200'],
      'POST /w-paused': ['503:writesPaused', '200'],
      'POST /w-busy': ['503:dataBusy', '200'],
      'POST /w-maybe': ['503:databaseUnavailable', '200'],
      'POST /w-gateway': ['502', '200'],
      'GET /r-maybe': ['503:databaseUnavailable', '200'],
      'GET /r-gateway': ['502'],
      'GET /r-again': ['502', '200'],
      'POST /w-between': ['502'],
      'POST /r-query': ['503', '200']
    })
  );
  const conn = {base: server.base, key: 'k'};
  const sent = path => server.requests.filter(q => q.path === path).length;
  const deadline = () => Date.now() + 4000;

  let answer = await call(conn, '/w-unreached', {
    method: 'POST',
    body: {},
    deadline: deadline(),
    env
  });
  t.deepEqual(
    [answer?.status, sent('/w-unreached')],
    [200, 2],
    'a write refused with a code that applied nothing goes again'
  );
  for (const path of ['/w-unverified', '/w-paused', '/w-busy']) {
    answer = await call(conn, path, {method: 'POST', body: {}, deadline: deadline(), env});
    t.deepEqual([answer?.status, sent(path)], [200, 2], `${path}: it applied nothing, so again`);
  }
  answer = await call(conn, '/w-maybe', {method: 'POST', body: {}, deadline: deadline(), env});
  t.deepEqual(
    [answer?.status, sent('/w-maybe')],
    [503, 1],
    'a write that may have applied is answered at once'
  );
  answer = await call(conn, '/w-gateway', {method: 'POST', body: {}, deadline: deadline(), env});
  t.deepEqual([answer?.status, sent('/w-gateway')], [502, 1], "a write's 502 is answered at once");
  answer = await call(conn, '/r-query', {
    method: 'POST',
    read: true,
    body: {},
    deadline: deadline(),
    env
  });
  t.deepEqual([answer?.status, sent('/r-query')], [200, 2], 'a query sent as a POST is a read');

  answer = await call(conn, '/r-maybe', {deadline: deadline(), env});
  t.deepEqual([answer?.status, sent('/r-maybe')], [200, 2], 'a read goes again after any 503');
  t.notOk(existsSync(marker), 'no outage remembered after an answer');
  answer = await call(conn, '/r-gateway', {deadline: deadline(), env});
  t.deepEqual(
    [answer?.status, sent('/r-gateway')],
    [502, 3],
    'a read is tried three times in all, then the caller gets the last answer'
  );
  t.ok(existsSync(marker), 'the outage is remembered once waited out');

  await call(conn, '/r-gateway', {deadline: deadline(), env});
  t.equal(sent('/r-gateway'), 4, 'while remembered, a call tries once');
  answer = await call(conn, '/r-again', {deadline: deadline(), env});
  t.deepEqual([answer?.status, sent('/r-again')], [502, 1], 'still once on the next path');
  await call(conn, '/w-between', {method: 'POST', body: {}, deadline: deadline(), env});
  t.ok(existsSync(marker), "a write's 502 is the outage's own answer, and doesn't end it");
  answer = await call(conn, '/r-again', {deadline: deadline(), env});
  t.equal(answer?.status, 200);
  t.notOk(existsSync(marker), 'an answer ends the outage');
  await server.close();

  // Windows takes about 2 s to refuse a connection to a closed local port.
  const began = Date.now();
  answer = await call({base: DEAD, key: 'k'}, '/x', {
    method: 'POST',
    body: {},
    deadline: Date.now() + 30000,
    timeout: 10000,
    env
  });
  t.equal(answer, null, 'a refused connection has no answer');
  t.ok(Date.now() - began >= 100, 'a refused write waits both delays');
  t.ok(existsSync(marker), 'and is remembered');
  removeAll(home);
});

test("an error's next step and what it applied decide over the codes' lists", async t => {
  const home = scratch();
  const env = {XDG_CACHE_HOME: join(home, 'cache'), PROGRAM_CLERK_RETRY_DELAYS: '50 50'};
  const server = await fakeServer(
    scripted({
      'POST /w-relayed': ['503:verificationUnavailable:retry:unknown', '200'],
      'POST /w-refused': ['503:pullsBusy:retry:none', '200'],
      'POST /w-unsaid': ['503:dataBusy:retry', '200'],
      'POST /w-waited': ['503:dataBusy:wait:none', '200'],
      'POST /w-failed': ['500:internal:retry:none', '200'],
      'GET /r-incident': ['500:renderFailed:retry:unknown', '200'],
      'GET /r-mend': ['503:notAGitRepo:mend:none', '200'],
      'GET /r-waited': ['503:databaseUnavailable:wait:unknown', '200'],
      'GET /r-limited': ['429:rateLimited:retry:none', '200']
    })
  );
  const conn = {base: server.base, key: 'k'};
  const sent = path => server.requests.filter(q => q.path === path).length;
  const once = async (path, method, expected, what) => {
    const options = {method, deadline: Date.now() + 4000, env};
    if (method === 'POST') options.body = {};
    const answer = await call(conn, path, options);
    t.deepEqual([answer?.status, sent(path)], expected, what);
  };

  await once('/w-relayed', 'POST', [503, 1], 'a write that may have landed is not sent again');
  await once('/w-refused', 'POST', [200, 2], 'a refused write that applied nothing goes again');
  await once('/w-unsaid', 'POST', [503, 1], 'a write whose answer does not say it applied nothing');
  await once('/w-waited', 'POST', [503, 1], 'a write the service tries again itself');
  await once('/w-failed', 'POST', [500, 1], 'a 500 is final, whatever it names: the route failed');
  await once('/r-incident', 'GET', [500, 1], 'a 500 is final for a read too');
  await once('/r-mend', 'GET', [503, 1], 'a mend is final, even for a read');
  await once('/r-waited', 'GET', [503, 1], 'a wait is final: nothing is needed from the caller');
  await once('/r-limited', 'GET', [429, 1], 'a 429 is answered at once, whatever it names');
  await server.close();
  removeAll(home);
});

test("a suspended account's 503 is final: answered at once, and it ends a remembered outage", async t => {
  const home = scratch();
  const env = {XDG_CACHE_HOME: join(home, 'cache'), PROGRAM_CLERK_RETRY_DELAYS: '50 50'};
  const marker = outageMarker(env);
  const text = "This account is paused for maintenance by Program Clerk's operators.";
  const suspended = {
    status: 503,
    body: {error: text, code: 'tenantSuspended', details: {reason: 'maintenance'}},
    headers: {'retry-after': '5'}
  };
  const server = await fakeServer({'GET /r': suspended, 'POST /w': suspended});
  const conn = {base: server.base, key: 'k'};
  const sent = path => server.requests.filter(q => q.path === path).length;
  const deadline = Date.now() + 4000;

  let answer = await call(conn, '/r', {deadline, env});
  t.deepEqual([answer?.status, sent('/r')], [503, 1], 'a read is sent once');
  t.equal(suspensionOf(answer), text, 'and its text read as it stands');
  t.notOk(existsSync(marker), 'no outage remembered');
  answer = await call(conn, '/w', {method: 'POST', body: {}, deadline, env});
  t.deepEqual([answer?.status, sent('/w')], [503, 1], 'a write is sent once');

  mkdirSync(dirname(marker), {recursive: true});
  writeFileSync(marker, `${new Date().toISOString()}\n`);
  await call(conn, '/r', {deadline, env});
  t.notOk(existsSync(marker), 'an outage another call remembered ends with it');

  t.equal(suspensionOf({status: 503, text: '{"code":"tenantUnavailable","error":"x"}'}), null);
  t.equal(suspensionOf({status: 503, text: 'Service Unavailable'}), null, "a balancer's page");
  t.equal(suspensionOf(null), null, 'no answer');
  await server.close();
  removeAll(home);
});

test('a call stops at its deadline', async t => {
  const home = scratch();
  const env = {XDG_CACHE_HOME: join(home, 'cache'), PROGRAM_CLERK_RETRY_DELAYS: '5000'};
  const server = await fakeServer({'GET /slow': {status: 502, body: {}}});
  const began = Date.now();
  const answer = await call({base: server.base, key: 'k'}, '/slow', {
    deadline: Date.now() + 300,
    env
  });
  t.equal(answer?.status, 502, 'the answer it had');
  t.ok(Date.now() - began < 1000, 'without a wait past the deadline');
  t.ok(existsSync(outageMarker(env)), 'and the outage is remembered');
  await server.close();
  removeAll(home);
});

test('a server that takes the connection and never answers is remembered as out', async t => {
  const {conn, asked, close} = await slowServer({});
  const ask = async (home, more) => {
    const env = {XDG_CACHE_HOME: join(home, 'cache'), PROGRAM_CLERK_RETRY_DELAYS: '20 5000'};
    const before = asked.length;
    const answer = await call(conn, '/silent', {env, ...more});
    return [answer, asked.length - before, existsSync(outageMarker(env))];
  };
  const home = scratch();
  const other = scratch();
  try {
    const budget = () => ({timeout: 100, deadline: Date.now() + 1000});
    t.deepEqual(await ask(home, budget()), [null, 2, true], 'once its budget has no more tries');
    t.deepEqual(await ask(home, budget()), [null, 1, true], 'and the next call tries once');
    t.deepEqual(
      await ask(other, {timeout: 2000, deadline: Date.now() + 100}),
      [null, 1, false],
      'a try that its budget cut short says nothing of the server'
    );
  } finally {
    await close();
    removeAll(home);
    removeAll(other);
  }
});

test("a hook's call and a script's request send the same things again", async t => {
  const own = globalThis.fetch;
  const failed = code => () => {
    throw Object.assign(new TypeError('fetch failed'), {cause: {code}});
  };
  const answers = (status, body) => () => new Response(body, {status});
  const cases = [
    ['no connection', failed('ECONNREFUSED'), [true, true]],
    ['a connection that timed out', failed('UND_ERR_CONNECT_TIMEOUT'), [true, true]],
    ['no route', failed('ENETUNREACH'), [true, true]],
    ['a resolver that is out', failed('EAI_AGAIN'), [true, true]],
    ['a connection dropped', failed('ECONNRESET'), [true, false]],
    ['an unknown host', failed('ENOTFOUND'), [false, false]],
    ["a balancer's 503", answers(503, 'Service Unavailable'), [true, true]],
    ['a 503 that may have applied', answers(503, '{"code":"databaseUnavailable"}'), [true, false]],
    ['a 502', answers(502, ''), [true, false]],
    ['a 500', answers(500, ''), [false, false]]
  ];
  const conn = {base: 'http://127.0.0.1', key: 'k'};
  try {
    for (const [what, first, expected] of cases) {
      const goesAgain = async (send, method) => {
        const home = scratch();
        let sent = 0;
        globalThis.fetch = async () => (++sent === 1 ? first() : new Response('{}', {status: 200}));
        const env = {XDG_CACHE_HOME: join(home, 'cache'), PROGRAM_CLERK_RETRY_DELAYS: '1 1'};
        await send(conn, '/x', {method, env, wait: async () => {}});
        removeAll(home);
        return sent === 2;
      };
      for (const send of [call, request])
        t.deepEqual(
          [await goesAgain(send, 'GET'), await goesAgain(send, 'POST')],
          expected,
          `${what}, a read and a write by ${send.name}`
        );
    }
  } finally {
    globalThis.fetch = own;
  }
});

// Answers as the server does a call that runs for minutes: a space every `SPACE_MS` while it works.
const SPACE_MS = 50;
const slowServer = async endings => {
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    if (req.url === '/silent') return;
    res.writeHead(200, {'content-type': 'application/json; charset=utf-8'});
    res.flushHeaders();
    const [spaces, end] = endings[req.url];
    let sent = 0;
    const timer = setInterval(() => {
      if (++sent <= spaces) {
        res.write(' ');
        return;
      }
      clearInterval(timer);
      res.end(end);
    }, SPACE_MS);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  return {
    conn: {base: `http://127.0.0.1:${server.address().port}`, key: 'k'},
    asked,
    close: () => {
      server.closeAllConnections();
      return new Promise(resolve => server.close(resolve));
    }
  };
};

test("a script's request waits while the server sends, and gives up on its silence", async t => {
  const home = scratch();
  const env = {XDG_CACHE_HOME: join(home, 'cache')};
  const {conn, asked, close} = await slowServer({'/long': [30, '{"filed": 1}']});
  const ask = path => request(conn, path, {method: 'POST', silenceMs: 600, env});
  try {
    const answer = await ask('/long');
    t.deepEqual(
      JSON.parse(answer?.text ?? 'null'),
      {filed: 1},
      'an answer that takes more than twice the limit'
    );
    t.equal(await ask('/silent'), null, 'no answer after a silence of the limit');
    t.deepEqual(asked, ['POST /long', 'POST /silent'], 'and a write is not sent again');
  } finally {
    await close();
    removeAll(home);
  }
});

test("a write's answer that ends with no JSON is none, since its work failed partway", async t => {
  const home = scratch();
  const env = {XDG_CACHE_HOME: join(home, 'cache')};
  const {conn, asked, close} = await slowServer({'/cut': [2, ''], '/cut-early': [0, '']});
  try {
    for (const path of ['/cut', '/cut-early'])
      t.equal(await request(conn, path, {method: 'POST', env}), null, path);
    t.equal(asked.length, 2, 'sent once each');
    t.equal((await request(conn, '/cut', {env}))?.text, '  ', "a read's blank file is its answer");
  } finally {
    await close();
    removeAll(home);
  }
});

test("the dead address is below each system's range for listen(0), so no test server answers there", async t => {
  t.ok(Number(new URL(DEAD).port) < 32768, 'below Linux 32768, and macOS and Windows 49152');
  const home = scratch();
  const env = hookEnv(home, null);
  try {
    t.equal(
      await call({base: DEAD, key: 'k'}, '/x', {deadline: Date.now() + 2000, env}),
      null,
      'and answers nothing'
    );
  } finally {
    removeAll(home);
  }
});

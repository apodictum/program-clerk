import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import http from 'node:http';
import {PassThrough} from 'node:stream';
import {fileURLToPath} from 'node:url';
import test from 'tape-six';
import {saveKey} from '../plugins/program-clerk/scripts/lib/common.mjs';
import {bridge} from '../plugins/program-clerk/scripts/lib/mcp-bridge.mjs';
import {
  toolsetAddress,
  wholeListAddress
} from '../plugins/program-clerk/scripts/lib/skill-tools.mjs';
import {VERSION_KEY, answerAsMcp} from './containers/stand-in.mjs';
import {DEAD, hookEnv, removeAll, scratch} from './helpers.mjs';

const SCRIPT = fileURLToPath(
  new URL('../plugins/program-clerk/scripts/mcp-bridge.mjs', import.meta.url)
);
const INIT = {
  jsonrpc: '2.0',
  id: 0,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: {name: 'opencode', version: '1'}
  }
};
const INITIALIZED = {jsonrpc: '2.0', method: 'notifications/initialized'};
const LIST = {jsonrpc: '2.0', id: 1, method: 'tools/list'};
const CALL = {jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'status', arguments: {}}};

const event = message => `event: message\ndata: ${JSON.stringify(message)}\n\n`;

const streamed = res =>
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform'
  });

// A call that stays open, as a long one does between its keepalives.
const held = res => {
  streamed(res);
  res.write(': keepalive\n\n');
};

const asServer = (message, res) =>
  answerAsMcp(res, message, m =>
    m.method === 'initialize'
      ? {protocolVersion: m.params.protocolVersion, serverInfo: {name: 'program-clerk'}}
      : {method: m.method}
  );

/** Promises of `list` holding n items, checked each time `changed` runs. */
const watched = list => {
  let waiting = [];
  return {
    until: n =>
      new Promise(resolve => {
        const check = () => list.length >= n && (resolve(), true);
        if (!check()) waiting.push(check);
      }),
    changed: () => {
      waiting = waiting.filter(check => !check());
    }
  };
};

/** An endpoint that records each request and answers by `handler`, the server's way by default. */
const endpoint = async (handler = asServer) => {
  const seen = [];
  const arrivals = watched(seen);
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const entry = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      message: JSON.parse(body || 'null')
    };
    entry.closed = new Promise(resolve => res.on('close', () => resolve(!res.writableFinished)));
    seen.push(entry);
    arrivals.changed();
    handler(entry.message, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    seen,
    arrived: arrivals.until,
    sent: id => seen.find(entry => entry.message?.id === id),
    close: () =>
      new Promise(resolve => {
        server.closeAllConnections();
        server.close(resolve);
      })
  };
};

/** A bridge on streams: send a message, wait for the nth line back, end it. */
const open = (url, env, opts = {}) => {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = [];
  const back = watched(lines);
  let rest = '';
  output.setEncoding('utf8');
  output.on('data', chunk => {
    const parts = (rest + chunk).split(/\r?\n/);
    rest = parts.pop();
    for (const part of parts) lines.push(JSON.parse(part));
    back.changed();
  });
  const done = bridge({input, output, url, env, ...opts});
  done.catch(() => {});
  return {
    lines,
    send: message =>
      input.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`),
    raw: text => input.write(text),
    until: back.until,
    close: async () => {
      input.end();
      await done;
      return lines;
    }
  };
};

const withHome = async fn => {
  const home = scratch();
  try {
    await fn(hookEnv(home, null));
  } finally {
    removeAll(home);
  }
};

test('a message goes to the endpoint with the key file, and a streamed answer comes back as a line', async t => {
  await withHome(async env => {
    saveKey('key-one', env);
    const api = await endpoint(async (message, res) => {
      if (message.method === 'tools/list') {
        // A keepalive, then the event cut across chunks, as a slow network delivers it.
        held(res);
        const text = event({result: {tools: [{name: 'a\nb'}]}, jsonrpc: '2.0', id: message.id});
        res.write(text.slice(0, 20));
        await new Promise(resolve => setTimeout(resolve, 20));
        res.end(text.slice(20).replace(/\n\n$/, '\r\n\r\n'));
      } else asServer(message, res);
    });
    try {
      const b = open(api.url, env);
      b.send(INIT);
      await b.until(1);
      saveKey('key-two', env);
      b.send(INITIALIZED);
      b.send(LIST);
      const lines = await b.close();
      t.deepEqual(
        lines,
        [
          {
            result: {protocolVersion: '2025-06-18', serverInfo: {name: 'program-clerk'}},
            jsonrpc: '2.0',
            id: 0
          },
          {result: {tools: [{name: 'a\nb'}]}, jsonrpc: '2.0', id: 1}
        ],
        "the answers alone, none for the notification's 202"
      );
      const sent = Object.fromEntries(
        api.seen.map(s => [
          s.message.method,
          [s.headers.authorization, s.headers['mcp-protocol-version']]
        ])
      );
      t.deepEqual(
        sent,
        {
          initialize: ['Bearer key-one', undefined],
          'notifications/initialized': ['Bearer key-two', '2025-06-18'],
          'tools/list': ['Bearer key-two', '2025-06-18']
        },
        'the key read at each message, and the protocol version initialize named'
      );
      const headers = api.seen[0].headers;
      t.equal(headers.accept, 'application/json, text/event-stream');
      t.equal(headers['content-type'], 'application/json');
      t.matchString(headers['user-agent'], /^program-clerk-plugin\/\d+\.\d+\.\d+/);
      t.equal(headers.origin, undefined, 'no Origin, which the endpoint refuses');
    } finally {
      await api.close();
    }
  });
});

// Each answer's status and body, by the request's id; any other id is a refused key.
const ANSWERS = {
  1: [200, {jsonrpc: '2.0', id: 1, result: {plain: true}}],
  2: [
    400,
    {
      jsonrpc: '2.0',
      error: {code: -32000, message: 'Bad Request: Unsupported protocol version'},
      id: null
    }
  ],
  3: [503, {error: 'the account is busy', code: 'dataBusy', applied: 'none'}]
};
const REFUSED = [401, {error: 'missing or invalid bearer token', code: 'unauthorized'}];

test('a request that names its version in its body goes with the headers that repeat the body', async t => {
  const home = scratch();
  const api = await endpoint();
  const pipe = open(api.url, hookEnv(home, DEAD));
  const asked = (id, method, params = {}) => ({
    jsonrpc: '2.0',
    id,
    method,
    params: {...params, _meta: {[VERSION_KEY]: '2026-07-28'}}
  });
  const headersFor = id => {
    const {headers} = api.sent(id);
    return ['mcp-protocol-version', 'mcp-method', 'mcp-name'].map(name => headers[name]);
  };
  try {
    pipe.send(asked(1, 'server/discover'));
    pipe.send(asked(2, 'tools/call', {name: 'status', arguments: {}}));
    pipe.send(asked(3, 'resources/read', {uri: 'note://é'}));
    pipe.send(asked(4, 'prompts/get', {name: '=?base64?plain?='}));
    pipe.send(asked(5, 'tools/call', {name: ' padded', arguments: {}}));
    await pipe.until(5);
    t.deepEqual(
      pipe.lines.filter(line => line.error),
      [],
      'the endpoint refuses none'
    );
    t.deepEqual(headersFor(1), ['2026-07-28', 'server/discover', undefined], 'with no handshake');
    t.deepEqual(headersFor(2), ['2026-07-28', 'tools/call', 'status']);
    t.equal(headersFor(3)[2], '=?base64?bm90ZTovL8Op?=', 'coded');
    t.equal(
      headersFor(4)[2],
      '=?base64?PT9iYXNlNjQ/cGxhaW4/PQ==?=',
      'what reads as coded is coded'
    );
    t.equal(headersFor(5)[2], '=?base64?IHBhZGRlZA==?=', 'and what a header would trim');

    pipe.send(INIT);
    await pipe.until(6);
    pipe.send({...LIST, id: 6});
    await pipe.until(7);
    t.deepEqual(headersFor(6), ['2025-06-18', undefined, undefined], 'by the handshake, as before');
  } finally {
    await pipe.close();
    await api.close();
    removeAll(home);
  }
});

test("a JSON answer, the endpoint's own error, its envelope, a refused key, and none", async t => {
  await withHome(async env => {
    const api = await endpoint((message, res) => {
      const [status, body] = ANSWERS[message.id] ?? REFUSED;
      res.writeHead(status, {'content-type': 'application/json'}).end(JSON.stringify(body));
    });
    try {
      saveKey('old-key', env);
      const b = open(api.url, env);
      b.send(LIST);
      b.send(CALL);
      b.send({jsonrpc: '2.0', id: 3, method: 'ping'});
      b.send({jsonrpc: '2.0', id: 4, method: 'ping'});
      await b.until(4);
      saveKey('', env);
      b.send({jsonrpc: '2.0', id: 5, method: 'ping'});
      const byId = Object.fromEntries((await b.close()).map(line => [line.id, line]));
      t.deepEqual(byId[1].result, {plain: true});
      t.deepEqual(
        byId[2].error,
        {code: -32000, message: 'Bad Request: Unsupported protocol version'},
        "the endpoint's own error, with the request's id"
      );
      t.deepEqual(
        byId[3].error,
        {
          code: -32000,
          message: "[pc] Program Clerk's server answered 503: the account is busy",
          data: {error: 'the account is busy', code: 'dataBusy', applied: 'none'}
        },
        'the envelope kept, which says whether the call applied'
      );
      t.matchString(
        byId[4].error.message,
        /^\[pc\] Program Clerk refused the key \(401\): expired or recalled\. Tell the person: run `node ".*key\.mjs" pair` in a terminal of their own/
      );
      t.matchString(byId[5].error.message, /^\[pc\] Program Clerk has no key on this machine\./);
      t.equal(api.sent(5).headers.authorization, undefined, 'no key, no header');
    } finally {
      await api.close();
    }
  });
});

test('a key file that holds more than a key is read as none, and never shown', async t => {
  await withHome(async env => {
    const api = await endpoint();
    try {
      saveKey('key-one\nthe laptop key', env);
      const b = open(api.url, env);
      b.send(LIST);
      const [line] = await b.close();
      t.notOk(JSON.stringify(line).includes('key-one'));
      t.equal(api.seen.length, 1);
      t.equal(api.seen[0].headers.authorization, undefined, 'sent as with no key');
    } finally {
      await api.close();
    }
  });
});

test('an endpoint out of reach, a redirect, and a silent one each answer the request', async t => {
  await withHome(async env => {
    saveKey('the-key', env);
    const elsewhere = await endpoint();
    const api = await endpoint((message, res) => {
      if (message.id === 1) res.writeHead(307, {location: elsewhere.url}).end();
      else held(res);
    });
    try {
      const moved = open(api.url, env);
      moved.send(LIST);
      const [redirected] = await moved.close();
      t.matchString(
        redirected.error.message,
        /^\[pc\] Program Clerk's server could not be reached \(/
      );
      t.equal(
        elsewhere.seen.length,
        0,
        'the redirect is not followed, so the key goes nowhere else'
      );
      // A bridge of its own, since a busy machine can hold up the redirect's answer this long too.
      const b = open(api.url, env, {silenceMs: 150});
      b.send(CALL);
      const [silent] = await b.close();
      t.equal(
        silent.error.message,
        "[pc] Program Clerk's server sent nothing for 0.15 s, so the bridge stopped waiting"
      );
      t.ok(await api.sent(2).closed, 'and its request is closed');
      const off = open(`${DEAD}/mcp`, env);
      off.send(LIST);
      const [line] = await off.close();
      t.matchString(line.error.message, /could not be reached \(ECONNREFUSED\)/);
    } finally {
      await api.close();
      await elsewhere.close();
    }
  });
});

test('a cancelled request is closed and answered by nothing; a message past the in-flight cap is refused', async t => {
  await withHome(async env => {
    saveKey('the-key', env);
    const api = await endpoint((message, res) => {
      if (message.method === 'tools/call') held(res);
      else asServer(message, res);
    });
    try {
      const b = open(api.url, env, {maxInFlight: 2});
      b.send(CALL);
      b.send({...CALL, id: 3});
      await api.arrived(2);
      b.send({...CALL, id: 4});
      await b.until(1);
      t.deepEqual(
        b.lines[0],
        {
          jsonrpc: '2.0',
          id: 4,
          error: {code: -32000, message: '[pc] the bridge has 2 messages in flight already'}
        },
        'a third message is refused at once'
      );
      b.send({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 2}});
      t.ok(await api.sent(2).closed, "the cancelled call's request is closed");
      b.send({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 3}});
      b.send({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 99}});
      const lines = await b.close();
      t.deepEqual(
        lines.map(line => line.id),
        [4],
        'nothing for the cancelled calls'
      );
      t.equal(api.seen.length, 2, 'a cancellation goes nowhere: the endpoint keeps no session');
    } finally {
      await api.close();
    }
  });
});

test('a line that is not JSON, and messages past the size cap', async t => {
  await withHome(async env => {
    saveKey('the-key', env);
    const api = await endpoint((message, res) =>
      answerAsMcp(res, message, () => ({text: 'x'.repeat(500)}))
    );
    try {
      const b = open(api.url, env, {cap: 300});
      b.send('not json');
      b.send({jsonrpc: '2.0', id: 7, method: 'ping'});
      const lines = await b.close();
      t.deepEqual(
        lines.map(line => [line.id, line.error.code, line.error.message]),
        [
          [null, -32700, '[pc] the bridge got a line that is not JSON'],
          [7, -32000, '[pc] the bridge stopped at a message past 300 bytes']
        ]
      );

      const long = open(api.url, env, {cap: 300});
      for (let i = 0; i < 4; ++i) long.raw('y'.repeat(100));
      let error = null;
      try {
        await long.close();
      } catch (e) {
        error = e;
      }
      t.ok(error instanceof RangeError, 'a line still open past the cap stops the bridge');
    } finally {
      await api.close();
    }
  });
});

test('the script on stdio: the address from its argument, and the harness in its User-Agent', async t => {
  await withHome(async env => {
    saveKey('the-key', env);
    const api = await endpoint();
    try {
      const child = spawn(process.execPath, [SCRIPT, '--harness=opencode', api.url], {
        env,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      let out = '';
      let err = '';
      child.stdout.on('data', chunk => (out += chunk));
      child.stderr.on('data', chunk => (err += chunk));
      const ended = new Promise(resolve => child.on('close', resolve));
      child.stdin.end(`${[INIT, INITIALIZED, LIST].map(m => JSON.stringify(m)).join('\n')}\n`);
      t.equal(await ended, 0);
      t.equal(err, '');
      t.deepEqual(
        out
          .split(/\r?\n/)
          .filter(Boolean)
          .map(line => JSON.parse(line).id)
          .sort(),
        [0, 1]
      );
      t.matchString(api.seen[0].headers['user-agent'], /^program-clerk-plugin\/\S+ \(opencode\)$/);
      t.equal(api.seen[0].headers.authorization, 'Bearer the-key');

      t.equal(api.seen[0].url, '/mcp', 'the address as given');

      const toolset = spawn(process.execPath, [SCRIPT, '--harness=codex', '--toolset', api.url], {
        env,
        stdio: ['pipe', 'ignore', 'ignore']
      });
      const closed = new Promise(resolve => toolset.on('close', resolve));
      toolset.stdin.end(`${JSON.stringify(INIT)}\n`);
      t.equal(await closed, 0);
      const asked = api.seen.at(-1);
      t.equal(
        new URL(asked.url, api.url).href,
        toolsetAddress(api.url),
        "--toolset asks for core and the skills' tools"
      );
      t.matchString(asked.headers['user-agent'], /^program-clerk-plugin\/\S+ \(codex\)$/);

      // /sweep's agents take their tools from the bridge in these.
      for (const [harness, addressOf] of [
        ['copilot', toolsetAddress],
        ['agent-plugins', toolsetAddress],
        ['devin', toolsetAddress],
        ['grok', toolsetAddress],
        ['goose', wholeListAddress]
      ]) {
        const shared = spawn(
          process.execPath,
          [SCRIPT, `--harness=${harness}`, '--toolset', api.url],
          {env, stdio: ['pipe', 'ignore', 'ignore']}
        );
        const over = new Promise(resolve => shared.on('close', resolve));
        shared.stdin.end(`${JSON.stringify(INIT)}\n`);
        t.equal(await over, 0);
        const {url} = api.seen.at(-1);
        t.equal(new URL(url, api.url).href, addressOf(api.url, {sweeps: true}), harness);
        t.ok(/[,=]split(?:,|$)/.test(url), `${harness}: the sweep's tools`);
      }

      const bare = spawn(process.execPath, [SCRIPT], {env, stdio: ['ignore', 'pipe', 'pipe']});
      let said = '';
      bare.stderr.on('data', chunk => (said += chunk));
      t.equal(await new Promise(resolve => bare.on('close', resolve)), 1);
      t.equal(said, '[pc] mcp-bridge.mjs takes the MCP address as its argument\n');
    } finally {
      await api.close();
    }
  });
});

test("the README's grok command names grok to the bridge, for the server's count of harnesses", t => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const command = readme.split(/\r?\n/).find(line => line.includes('grok mcp add'));
  const {url} = JSON.parse(
    readFileSync(new URL('../plugins/program-clerk/.mcp.json', import.meta.url), 'utf8')
  ).mcpServers['program-clerk'];
  t.equal(
    command?.trim(),
    `grok mcp add -s user program-clerk-bridge node -- ~/.local/state/program-clerk/mcp-bridge.mjs --harness=grok --toolset ${url}`
  );
});

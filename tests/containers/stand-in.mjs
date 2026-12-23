import http from 'node:http';

/** The brief of an account with nothing to report: the server always sends its lint. */
export const BRIEF = {body: {lint: {ok: true}}};

// Where a request names its protocol version, from 2026-07-28 on, and what `Mcp-Name` repeats.
export const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';
const NAMED_BY = {'tools/call': 'name', 'prompts/get': 'name', 'resources/read': 'uri'};

const COMPLETE = {resultType: 'complete', ttlMs: 0, cacheScope: 'private'};
const versionOf = message => message?.params?._meta?.[VERSION_KEY];

const headerText = value => {
  const coded = /^=\?base64\?(.*)\?=$/.exec(value ?? '')?.[1];
  return coded === undefined ? value : Buffer.from(coded, 'base64').toString();
};

/** The header that doesn't say what the request's body says, or undefined. */
const mismatchOf = (message, headers) => {
  const {method, params} = message;
  const version = versionOf(message);
  if (version === undefined) return undefined;
  const field = NAMED_BY[method];
  const said = {
    'mcp-protocol-version': version,
    'mcp-method': method,
    ...(field ? {'mcp-name': params[field]} : {})
  };
  return Object.keys(said).find(name => headerText(headers[name]) !== said[name]);
};

// As the account's endpoint answers, which keeps no session: a 202 for a notification or a
// response, a refusal of headers that don't repeat the body, and a request's result as an event stream
// after a keepalive comment, or an error for a method that it doesn't have.
export const answerAsMcp = (res, message, resultOf) => {
  if (typeof message?.method !== 'string' || message.id == null) {
    res.writeHead(202, {'cache-control': 'no-store'}).end();
    return;
  }
  const header = mismatchOf(message, res.req.headers);
  if (header !== undefined) {
    const error = {code: -32020, message: `Bad Request: the headers and body disagree: ${header}`};
    res
      .writeHead(400, {'content-type': 'application/json'})
      .end(JSON.stringify({jsonrpc: '2.0', id: message.id, error}));
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform'
  });
  res.write(': keepalive\n\n');
  const found = resultOf(message);
  const result = versionOf(message) === undefined ? found : found && {...found, ...COMPLETE};
  const answer = {
    ...(result === undefined ? {error: {code: -32601, message: 'Method not found'}} : {result}),
    jsonrpc: '2.0',
    id: message.id
  };
  res.end(`event: message\ndata: ${JSON.stringify(answer)}\n\n`);
};

const toolOf = name => ({
  name,
  description: 'Says which key the call came with.',
  inputSchema: {type: 'object', properties: {}}
});

const MCP_RESULTS = {
  'server/discover': () => ({
    supportedVersions: ['2026-07-28'],
    capabilities: {tools: {listChanged: false}},
    _meta: {'io.modelcontextprotocol/serverInfo': {name: 'program-clerk', version: '0'}}
  }),
  initialize: message => ({
    protocolVersion: message.params?.protocolVersion,
    capabilities: {tools: {listChanged: false}},
    serverInfo: {name: 'program-clerk', version: '0'}
  }),
  'tools/list': (_, tools) => ({tools: tools.map(toolOf)}),
  'tools/call': () => ({content: [{type: 'text', text: 'the call came with the key'}]})
};
const mcpResultOf = (message, tools) => MCP_RESULTS[message.method]?.(message, tools);

const askedIn = url =>
  (new URL(url, 'http://127.0.0.1').searchParams.get('tools') ?? '').split(',').filter(Boolean);

// One tool and `tools`, and with `served`, each one the address asks for. `seen` keeps each request's
// verb, path, MCP method or body, whether it carried `key`, and its User-Agent, and `calls` each tool
// called; a request without the key is refused, unless `key` is null.
export const mcpStandIn = async (key, {served = false, tools = []} = {}) => {
  const seen = [];
  const calls = [];
  const versions = new Set();
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const isKnown = key === null || req.headers.authorization === `Bearer ${key}`;
    const has = isKnown ? 'the key' : 'no key';
    let message = null;
    try {
      message = JSON.parse(text || 'null');
    } catch {
      // an OAuth form, say: kept as text
    }
    const what =
      message?.method ?? (text ? `a body of no method: ${text.slice(0, 120)}` : 'no body');
    seen.push(`${req.method} ${req.url} ${what} with ${has}, ${req.headers['user-agent']}`);
    if (isKnown && message?.method === 'tools/call') calls.push(message.params.name);
    if (message?.method === 'initialize') versions.add(message.params?.protocolVersion);
    if (versionOf(message) !== undefined) versions.add(versionOf(message));
    if (req.method === 'POST' && isKnown)
      answerAsMcp(res, message, m =>
        mcpResultOf(m, ['whoami', ...tools, ...(served ? askedIn(req.url) : [])])
      );
    else
      res
        .writeHead(401, {'content-type': 'application/json'})
        .end(JSON.stringify({error: 'missing or invalid bearer token', code: 'unauthorized'}));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    seen,
    calls,
    report: () =>
      `\n== the stand-in MCP endpoint saw\n${seen.map(line => `  ${line}`).join('\n') || '  nothing'}`,
    close: () => {
      console.log(`\n== the MCP client spoke ${[...versions].join(', ') || 'nothing'}`);
      server.closeAllConnections();
      server.close();
    }
  };
};

/** A project's resume state as the server shapes it, `logs` its newest first. */
export const projectState = (name, logs = []) => ({
  project: {
    found: true,
    name,
    logs,
    sessions: {unlogged: []},
    notices: [],
    changes: null,
    handoffs: {open: [], returned: []}
  },
  stalls: null
});

// A month file's log line as the server lists it.
const logEntry = line => ({
  filePath: null,
  dataPath: line.body,
  holder: line.holder,
  at: line.at,
  title: line.title,
  updated: line.at,
  summary: line.summary,
  summaryStale: false
});

// The store keeps what `/wrap` writes: each log's text by its path, the month files' lines, and the
// baseline note.
export const wrapStandIn = project => {
  const store = {logs: new Map(), lines: [], baseline: null};
  const sessions = `/data/projects/${project}/data/sessions/`;
  const routes = {
    'GET /system/resume-brief': BRIEF,
    'POST /system/resume-project': () => {
      const logs = store.lines.filter(line => line.kind === 'log').map(logEntry);
      return {body: projectState(project, logs.toReversed())};
    },
    'POST /notes/query': {body: {items: [], total: 0}},
    [`PUT ${sessions}logs/*`]: ({url, body}) => {
      store.logs.set(url.pathname, body);
      return {body: {}};
    },
    [`GET ${sessions}logs/*`]: ({url}) =>
      store.logs.has(url.pathname) ? {body: store.logs.get(url.pathname)} : null,
    [`POST ${sessions}*`]: ({body}) => {
      for (const line of body.split(/\r?\n/)) if (line) store.lines.push(JSON.parse(line));
      return {body: {}};
    },
    [`PUT /notes/projects/${project}/state.md`]: ({json}) => {
      store.baseline = json;
      return {body: {}};
    },
    // The server answers the note's Markdown, of which the drift reads only the JSON block.
    [`GET /notes/projects/${project}/state.md`]: () =>
      store.baseline ? {body: store.baseline.body} : null
  };
  return {routes, store};
};

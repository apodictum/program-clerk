// The stand-in API's answers for one project, kept in memory: the resume state as the server shapes
// it, and what `/wrap` writes, read back by the next `/pickup` as the server would answer; and a
// stand-in for the account's MCP endpoint.

import http from 'node:http';

/** The brief of an account with nothing to report: the server always sends its lint. */
export const BRIEF = {body: {lint: {ok: true}}};

/**
 * Answers an MCP message as the account's endpoint does, which keeps no session: a 202 for a
 * notification or a response, and a request's result, `resultOf(message)`, as an event stream after
 * a keepalive comment.
 */
export const answerAsMcp = (res, message, resultOf) => {
  if (typeof message?.method !== 'string' || message.id == null) {
    res.writeHead(202, {'cache-control': 'no-store'}).end();
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform'
  });
  res.write(': keepalive\n\n');
  const answer = {result: resultOf(message), jsonrpc: '2.0', id: message.id};
  res.end(`event: message\ndata: ${JSON.stringify(answer)}\n\n`);
};

const MCP_RESULTS = {
  initialize: message => ({
    protocolVersion: message.params?.protocolVersion,
    capabilities: {tools: {listChanged: false}},
    serverInfo: {name: 'program-clerk', version: '0'}
  }),
  'tools/list': () => ({
    tools: [
      {
        name: 'whoami',
        description: 'Says which key the call came with.',
        inputSchema: {type: 'object', properties: {}}
      }
    ]
  })
};
const mcpResultOf = message =>
  MCP_RESULTS[message.method]?.(message) ?? {
    content: [{type: 'text', text: 'the call came with the key'}]
  };

/**
 * The account's MCP endpoint with one tool, on a port of its own: `seen` keeps each request's verb,
 * path, MCP method or body, whether it carried `key`, and its User-Agent, and a request without the
 * key is refused, as the endpoint refuses it.
 */
export const mcpStandIn = async key => {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const has = req.headers.authorization === `Bearer ${key}` ? 'the key' : 'no key';
    let message = null;
    try {
      message = JSON.parse(text || 'null');
    } catch {
      // an OAuth form, say: kept as text
    }
    const what =
      message?.method ?? (text ? `a body of no method: ${text.slice(0, 120)}` : 'no body');
    seen.push(`${req.method} ${req.url} ${what} with ${has}, ${req.headers['user-agent']}`);
    if (req.method === 'POST' && has === 'the key') answerAsMcp(res, message, mcpResultOf);
    else
      res
        .writeHead(401, {'content-type': 'application/json'})
        .end(JSON.stringify({error: 'missing or invalid bearer token', code: 'unauthorized'}));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    seen,
    report: () =>
      `\n== the stand-in MCP endpoint saw\n${seen.map(line => `  ${line}`).join('\n') || '  nothing'}`,
    close: () => {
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

/**
 * Routes for `fakeServer` that keep what `/wrap` writes for `project` and answer `/pickup`'s reads
 * from it, and the store they keep it in: each log's text by its path, the month files' lines, and
 * the baseline note as written.
 */
export const wrapStandIn = project => {
  const store = {logs: new Map(), lines: [], baseline: null};
  const sessions = `/data/projects/${project}/data/sessions/`;
  const routes = {
    'GET /system/resume-brief': BRIEF,
    'POST /system/resume-project': () => {
      const logs = store.lines.filter(line => line.kind === 'log').map(logEntry);
      return {body: projectState(project, logs.toReversed())};
    },
    'POST /notes/query': {body: {items: []}},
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

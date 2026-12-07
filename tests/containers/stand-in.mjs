// The stand-in API's answers for one project, kept in memory: the resume state as the server shapes
// it, and what `/wrap` writes, read back by the next `/pickup` as the server would answer.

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

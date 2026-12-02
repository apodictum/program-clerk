// The stand-in API's answers for one project, kept in memory: the resume state as the server shapes
// it, and what `/wrap` writes, read back by the next `/pickup` as the server would answer.

/** The brief of an account with nothing to report: the server always sends its lint. */
export const BRIEF = {body: {lint: {ok: true}}};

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
  file_path: null,
  data_path: line.body,
  holder: line.holder,
  at: line.at,
  title: line.title,
  updated: line.at,
  summary: line.summary,
  summary_stale: false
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
    [`PUT /vault/projects/${project}/state.md`]: ({json}) => {
      store.baseline = json;
      return {body: {}};
    },
    // The server answers the note's Markdown, of which the drift reads only the JSON block.
    [`GET /vault/projects/${project}/state.md`]: () =>
      store.baseline ? {body: store.baseline.body} : null
  };
  return {routes, store};
};

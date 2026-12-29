import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {sayAtWork} from './at-work.mjs';
import {callerOf} from './harness.mjs';
import {NO_KEY, cacheDir, connectionOf} from './common.mjs';
import {stopInReflect} from './reflect-hold.mjs';
import {stopInSandbox} from './sandbox.mjs';

// For a server that names no next step: codes of a 503 that applied nothing, so even a write is
// safe to send again.
const APPLIED_NOTHING = new Set([
  'tenantUnavailable',
  'verificationUnavailable',
  'writesPaused',
  'dataBusy'
]);

// A suspended account's 503: final, since nothing is served until an operator resumes the account.
const SUSPENDED = 'tenantSuspended';

const delaysOf = (env = process.env) => {
  const text = env.PROGRAM_CLERK_RETRY_DELAYS;
  if (!text) return [1000, 2000];
  return text
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
};

// The Agent Plugins package and Devin's keep the version in a manifest of their own, and have no
// `.claude-plugin/`.
const MANIFESTS = [
  '../../.claude-plugin/plugin.json',
  '../../.devin-plugin/plugin.json',
  '../../plugin.json'
];

const versionOf = () => {
  for (const path of MANIFESTS) {
    try {
      return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')).version || 'unknown';
    } catch {
      // the next manifest
    }
  }
  return 'unknown';
};

// The server's usage record counts calls by the version, so a retired form waits for old plugins to
// stop; the server words its update notice for the harness named after it, Claude Code's by none.
const harness = callerOf().name;
export const USER_AGENT = `program-clerk-plugin/${versionOf()}${harness === 'claude-code' ? '' : ` (${harness})`}`;

export const outageMarker = (env = process.env) => join(cacheDir(env), 'outage');

export const jsonOf = text => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const codeOf = text => {
  const body = jsonOf(text);
  return body && typeof body === 'object' ? body.code : undefined;
};

export const isSuspended = answer => answer?.status === 503 && codeOf(answer.text) === SUSPENDED;

const STEPS = new Set(['retry', 'wait', 'mend']);

// The server between answers. A 500 is a route that failed, final even where it says to retry: one
// that fails every time would hold a script for the outage's whole window.
const BETWEEN = new Set([502, 503, 504]);

// By the `next` and `applied` the server's error names; undefined where it names no step, so the
// code lists decide.
const saidOf = (answer, isRead) => {
  if (answer === null || !BETWEEN.has(answer.status)) return undefined;
  const body = jsonOf(answer.text);
  if (!STEPS.has(body?.next)) return undefined;
  return body.next === 'retry' && (isRead || body.applied === 'none');
};

/** The text a suspended account's 503 carries, which says why and whom to write to; or null. */
export const suspensionOf = answer => {
  if (answer?.status !== 503) return null;
  const body = jsonOf(answer.text);
  return body?.code === SUSPENDED && typeof body.error === 'string' ? body.error : null;
};

/** A suspended account's line, the server's text and what it stops; or null for any other answer. */
export const suspendedLine = answer => {
  const text = suspensionOf(answer);
  return text === null
    ? null
    : `[pc] ${text} Until the account is back, the plugin and its tools do nothing.`;
};

const failureOf = error => {
  const code = error?.cause?.code;
  if (code === 'ECONNREFUSED') return 'refused';
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  return 'dropped';
};

// Sent again: a connection never made, a 502, 503, or 504 whose error says to retry, and, with no
// step named, a 503 whose code applied nothing, or any read. A suspended account's 503 never. After
// the last delay the outage is remembered, and while it is, a call tries once, until any answer
// ends it. `{status, text}`, or null with no answer.
export const call = async (
  conn,
  path,
  {method = 'GET', body, read, deadline, timeout = 2000, env = process.env} = {}
) => {
  const isRead = read ?? (method === 'GET' || method === 'HEAD');
  // A route that takes no key gets none, a key's renewal among them.
  const headers = {
    'user-agent': USER_AGENT,
    ...(conn.key && {authorization: `Bearer ${conn.key}`})
  };
  let payload;
  if (body !== undefined) {
    payload = typeof body === 'string' ? body : JSON.stringify(body);
    headers['content-type'] =
      typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json';
  }
  const marker = outageMarker(env);
  const delays = delaysOf(env);
  const end = deadline ?? Date.now() + timeout * 3;
  for (let i = 0; ; ++i) {
    const left = end - Date.now();
    if (left <= 0) return null;
    let answer = null;
    let failure = '';
    try {
      const response = await fetch(conn.base + path, {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(Math.min(timeout, left))
      });
      answer = {status: response.status, text: await response.text()};
    } catch (error) {
      failure = failureOf(error);
    }
    const status = answer?.status ?? 0;
    const code = status === 503 ? codeOf(answer.text) : undefined;
    const repeat =
      saidOf(answer, isRead) ??
      (code !== SUSPENDED &&
        (failure === 'refused' ||
          APPLIED_NOTHING.has(code) ||
          (isRead && (failure !== '' || status === 502 || status === 503 || status === 504))));
    if (!repeat) {
      if (answer) rmSync(marker, {force: true});
      return answer;
    }
    const delay = delays[i];
    if (delay === undefined) {
      outageStart(marker, Date.now());
      return answer;
    }
    if (existsSync(marker) || Date.now() + delay >= end) return answer;
    await sleep(delay);
  }
};

// Null for any answer but a named app, so no line links a page it guessed. The route takes no key,
// so a refused key's line can still link its Keys page.
export const appOf = async (conn, {deadline, env = process.env} = {}) => {
  const answer = await call(conn, '/system/app', {deadline, env});
  if (answer?.status !== 200) return null;
  const url = jsonOf(answer.text)?.url;
  if (typeof url !== 'string' || !url) return null;
  try {
    const app = new URL(url, conn.base);
    return app.protocol === 'https:' || app.protocol === 'http:' ? app.origin : null;
  } catch {
    return null;
  }
};

export const refusalOf = (answer, what) => {
  const body = jsonOf(answer.text) ?? {};
  const found = body.details?.found;
  const detail = Array.isArray(found) && found.length ? `; found: ${JSON.stringify(found)}` : '';
  return new Error(
    `${what}: HTTP ${answer.status}${body.code ? ` ${body.code}` : ''}: ${body.error ?? body.detail ?? answer.text.slice(0, 200)}${detail}`
  );
};

const RATE_WAIT_MS = 5 * 60_000;
export const OUTAGE_WAIT_MS = 90_000;
const STEPS_MS = [250, 500, 1_000, 2_000, 4_000, 8_000, 16_000];
// No connection was made, so the request was never sent.
const NOT_SENT = new Set([
  'ECONNREFUSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EHOSTDOWN',
  'ENETDOWN',
  'EAI_AGAIN'
]);

/** The outage's first failure: the time the mark holds, or `at`, marked now when none stands. */
const outageStart = (marker, at) => {
  try {
    mkdirSync(dirname(marker), {recursive: true});
    writeFileSync(marker, `${new Date(at).toISOString()}\n`, {flag: 'wx'});
    return at;
  } catch {
    // one stands already, or none can be written
  }
  try {
    const since = Date.parse(readFileSync(marker, 'utf8').trim());
    return Number.isNaN(since) ? at : since;
  } catch {
    return at;
  }
};

const repeatable = (answer, failure, isRead) => {
  if (failure !== null) {
    const code = failure?.cause?.code ?? failure?.code;
    if (code === 'ENOTFOUND') return false;
    return NOT_SENT.has(code) || isRead;
  }
  const said = saidOf(answer, isRead);
  if (said !== undefined) return said;
  if (answer.status === 502 || answer.status === 504) return isRead;
  if (answer.status !== 503) return false;
  const code = codeOf(answer.text);
  return code !== SUSPENDED && (code === undefined || APPLIED_NOTHING.has(code) || isRead);
};

// Under a balancer's usual 60 s, and past two of the spaces the server sends, one every 15 s, while
// a call runs for minutes.
const SILENCE_MS = 45_000;

/** The answer to a request, given up once nothing has come for `silenceMs`. */
const answerOf = async (url, init, silenceMs) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), silenceMs);
  try {
    const response = await fetch(url, {...init, signal: controller.signal});
    timer.refresh();
    const chunks = [];
    for await (const chunk of response.body ?? []) {
      timer.refresh();
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    return {
      ...{status: response.status, headers: response.headers},
      ...{bytes, text: new TextDecoder().decode(bytes)}
    };
  } finally {
    clearTimeout(timer);
  }
};

// The server's 200 was on its way when the work failed, so the answer ends with no JSON.
const cutShort = ({status, text, headers}) =>
  status === 200 &&
  text.trim() === '' &&
  (headers.get('content-type') ?? '').startsWith('application/json');

/** The connection a script works on; throws how to get a key when there is none, or what hides it. */
export const keyedConnection = (env = process.env) => {
  const conn = connectionOf(env);
  if (conn !== null) return conn;
  stopInSandbox(env);
  throw new Error(NO_KEY);
};

// For a script a person waits on, not a hook. A 429 is sent again after its Retry-After, for
// `RATE_WAIT_MS` in all; an outage is waited out until its first failure, which the mark holds for
// every process, plus `outageMs`. `{status, text, bytes, headers}`, or null with no answer; rejects with
// the account's line when it is suspended, where a sandbox holds the agent's commands, with how to run
// this one outside it, and for a write while a `/pc reflect` is open, with how to go on.
export const request = async (
  conn,
  path,
  {
    method = 'GET',
    body,
    contentType,
    headers: extra = {},
    outageMs = OUTAGE_WAIT_MS,
    silenceMs = SILENCE_MS,
    env = process.env,
    wait = sleep,
    now = Date.now
  } = {}
) => {
  stopInSandbox(env);
  const isRead = method === 'GET' || method === 'HEAD';
  if (!isRead) stopInReflect(path, env);
  sayAtWork(env);
  const headers = {...extra, authorization: `Bearer ${conn.key}`, 'user-agent': USER_AGENT};
  let payload;
  if (body !== undefined) {
    payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    headers['content-type'] =
      contentType ?? (typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json');
  }
  const marker = outageMarker(env);
  let rateWaited = 0;
  let deadline = null;
  for (let step = 0; ;) {
    let answer = null;
    let failure = null;
    let after = 0;
    try {
      answer = await answerOf(conn.base + path, {method, headers, body: payload}, silenceMs);
      after = Number(answer.headers.get('retry-after')) * 1000 || 0;
    } catch (error) {
      failure = error;
    }
    if (answer?.status === 429 && after > 0 && rateWaited < RATE_WAIT_MS) {
      const ms = Math.min(after, RATE_WAIT_MS - rateWaited);
      await wait(ms);
      rateWaited += ms;
      continue;
    }
    if (!repeatable(answer, failure, isRead)) {
      if (answer) rmSync(marker, {force: true});
      const suspended = suspendedLine(answer);
      if (suspended !== null) throw new Error(suspended);
      return !isRead && answer !== null && cutShort(answer) ? null : answer;
    }
    deadline ??= outageStart(marker, now()) + outageMs;
    const left = deadline - now();
    if (left <= 0) return answer;
    await wait(Math.min(Math.max(STEPS_MS[Math.min(step, STEPS_MS.length - 1)], after), left));
    ++step;
  }
};

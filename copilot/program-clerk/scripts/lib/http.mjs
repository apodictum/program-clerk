import {rmSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {sayAtWork} from './at-work.mjs';
import {
  USER_AGENT,
  endsOutage,
  jsonOf,
  outageMarker,
  outageStart,
  repeatable,
  suspendedLine
} from './call.mjs';
import {NO_KEY, connectionOf} from './common.mjs';
import {stopInReflect} from './reflect-hold.mjs';
import {stopInSandbox} from './sandbox.mjs';

export {appOf, call, jsonOf} from './call.mjs';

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

/**
 * `ask`, for reads: rejects what is neither a success nor a 404, so that no failure reads as "none". The error
 * opens with `what` when it is given.
 */
export const strictly = (ask, what) => async (path, options) => {
  const answer = await ask(path, options);
  if (answer === null || (answer.status >= 300 && answer.status !== 404)) {
    const failure = `${answer?.status ?? 'no answer'} on ${options?.method ?? 'GET'} ${path}`;
    throw new Error(what ? `${what} could not be read: ${failure}` : failure);
  }
  return answer;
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
      if (endsOutage(answer)) rmSync(marker, {force: true});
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

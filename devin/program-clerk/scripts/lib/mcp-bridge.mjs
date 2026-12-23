// Each message goes with the key the key file holds at that moment, so a renewal never leaves it
// stale. The endpoint keeps no session, so each POST stands alone: a 202 for a notification or a
// response, and for a request one JSON body or an event stream, which carries a keepalive comment
// every 15 s. No message is sent twice, since the bridge cannot tell a read from a write.

import {KEY_SCRIPT, personKeyFileOf, readText} from './common.mjs';
import {USER_AGENT} from './http.mjs';

// Past the endpoint's caps: 20 MiB a request, and a 10 MiB artifact sent back as base64.
export const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
// Far more than a session runs at once.
export const MAX_IN_FLIGHT = 64;
// Four of the endpoint's keepalives.
export const SILENCE_MS = 60_000;

const SERVER_ERROR = -32000;
const PARSE_ERROR = -32700;
const CANCELLED = Symbol.for('program-clerk.bridge.cancelled');
const SILENT = Symbol.for('program-clerk.bridge.silent');

// From the protocol's 2026-07-28 on, a request names its version in its body, and headers repeat it
// with the method and what the method is called on.
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';
const NAMED_BY = {'tools/call': 'name', 'prompts/get': 'name', 'resources/read': 'uri'};

// The protocol's Base64 form, for a text that a header would refuse, trim, or read as that form.
const headerOf = text =>
  /^[\t\x20-\x7e]+$/.test(text) && text.trim() === text && !/^=\?base64\?.*\?=$/.test(text)
    ? text
    : `=?base64?${Buffer.from(text).toString('base64')}?=`;

// `agreed` is the version an `initialize` settled, '' for none.
const metadataOf = (message, agreed) => {
  const version = message?.params?._meta?.[VERSION_KEY];
  if (typeof version !== 'string') return agreed ? {'mcp-protocol-version': agreed} : {};
  const name = message.params[NAMED_BY[message.method]];
  return {
    'mcp-protocol-version': version,
    'mcp-method': message.method,
    ...(typeof name === 'string' ? {'mcp-name': headerOf(name)} : {})
  };
};

const PAIR = `Tell the person: run \`node "${KEY_SCRIPT}" pair\` in a terminal of their own, which pairs this machine with a key from the account's Keys page; the tools take it at their next call.`;

const requestsIn = message =>
  (Array.isArray(message) ? message : [message]).filter(
    m => m && typeof m === 'object' && typeof m.method === 'string' && m.id != null
  );

// Text from a stream of bytes, `onChunk` called as each arrives.
async function* decoded(stream, onChunk = () => {}) {
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    onChunk();
    yield decoder.decode(chunk, {stream: true});
  }
  const tail = decoder.decode();
  if (tail) yield tail;
}

// Whole lines from a stream of text; a line still open past `cap` characters is a RangeError. Text
// with no line break waits in parts, so a long line is joined once.
async function* linesOf(texts, cap) {
  let parts = [];
  let size = 0;
  for await (const text of texts) {
    if (!text.includes('\n')) {
      parts.push(text);
      size += text.length;
      if (size > cap) throw new RangeError(`a message past ${cap} bytes`);
      continue;
    }
    const lines = (parts.join('') + text).split(/\r?\n/);
    const open = lines.pop();
    parts = [open];
    size = open.length;
    if (size > cap) throw new RangeError(`a message past ${cap} bytes`);
    yield* lines;
  }
  const last = parts.join('');
  if (last) yield last;
}

// Each event's data from an event stream's lines; an event the stream leaves unfinished is dropped.
async function* eventsOf(lines, cap) {
  let data = null;
  for await (const line of lines) {
    if (line === '') {
      if (data !== null) yield data;
      data = null;
      continue;
    }
    if (!/^data(?::|$)/.test(line)) continue;
    const value = line.slice(5).replace(/^ /, '');
    data = data === null ? value : `${data}\n${value}`;
    if (data.length > cap) throw new RangeError(`a message past ${cap} bytes`);
  }
}

const textOf = async (body, onChunk, cap) => {
  let text = '';
  for await (const part of decoded(body, onChunk)) {
    text += part;
    if (text.length > cap) throw new RangeError(`an answer past ${cap} bytes`);
  }
  return text;
};

const parsed = text => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const causeOf = error =>
  error?.cause?.code ?? error?.cause?.message ?? error?.message ?? String(error);

// The error a request gets for an answer that is not a 2xx: the endpoint's own JSON-RPC error, or a
// line from its error envelope, which keeps whether the call applied and what to do next.
const refusalOf = (status, text, hadKey) => {
  const body = parsed(text);
  if (body?.error && typeof body.error === 'object') return body.error;
  if (status === 401)
    return {
      code: SERVER_ERROR,
      message: hadKey
        ? `[pc] Program Clerk refused the key (401): expired or recalled. ${PAIR}`
        : `[pc] Program Clerk has no key on this machine. ${PAIR}`
    };
  const said = typeof body?.error === 'string' ? `: ${body.error}` : '';
  return {
    code: SERVER_ERROR,
    message: `[pc] Program Clerk's server answered ${status}${said}`,
    ...(body && typeof body === 'object' ? {data: body} : {})
  };
};

// Settles once `input` ends and every request it sent is answered; rejects with a RangeError for a
// line past `MAX_MESSAGE_BYTES`.
export const bridge = async ({
  input,
  output,
  url,
  env = process.env,
  silenceMs = SILENCE_MS,
  maxInFlight = MAX_IN_FLIGHT,
  cap = MAX_MESSAGE_BYTES
}) => {
  const send = message => output.write(`${JSON.stringify(message)}\n`);
  // A request's id → the controller of the POST that carries it.
  const inFlight = new Map();
  const running = new Set();
  // The protocol version the endpoint's answer to `initialize` named, sent with each later request that
  // names none itself.
  let version = '';

  const post = async (message, text) => {
    const requests = requestsIn(message);
    const fail = (pending, error) => {
      for (const request of pending) send({jsonrpc: '2.0', id: request.id, error});
    };
    if (running.size >= maxInFlight) {
      fail(requests, {
        code: SERVER_ERROR,
        message: `[pc] the bridge has ${maxInFlight} messages in flight already`
      });
      return;
    }
    const controller = new AbortController();
    for (const request of requests) inFlight.set(request.id, controller);
    const init = requests.find(request => request.method === 'initialize');
    const answered = new Set();
    let timer;
    const quiet = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(SILENT), silenceMs);
    };
    const deliver = item => {
      if (item && typeof item === 'object' && item.id != null && !('method' in item)) {
        answered.add(item.id);
        const named = item.result?.protocolVersion;
        if (init && item.id === init.id && typeof named === 'string') version = named;
      }
      send(item);
    };
    const key = readText(personKeyFileOf(env)).trim();
    try {
      quiet();
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'user-agent': USER_AGENT,
          ...(key ? {authorization: `Bearer ${key}`} : {}),
          ...metadataOf(message, version)
        },
        body: text
      });
      if (!res.ok) {
        fail(requests, refusalOf(res.status, await textOf(res.body ?? [], quiet, cap), !!key));
        return;
      }
      if (res.status === 202 || !res.body) {
        await res.body?.cancel();
      } else if ((res.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
        for await (const data of eventsOf(linesOf(decoded(res.body, quiet), cap), cap)) {
          const item = parsed(data);
          if (item !== undefined) deliver(item);
        }
      } else {
        const body = parsed(await textOf(res.body, quiet, cap));
        for (const item of Array.isArray(body) ? body : [body]) if (item != null) deliver(item);
      }
      fail(
        requests.filter(request => !answered.has(request.id)),
        {code: SERVER_ERROR, message: "[pc] Program Clerk's answer ended without a reply"}
      );
    } catch (error) {
      const reason = controller.signal.reason;
      controller.abort();
      if (reason === CANCELLED) return;
      let message = `[pc] Program Clerk's server could not be reached (${causeOf(error)})`;
      if (reason === SILENT)
        message = `[pc] Program Clerk's server sent nothing for ${silenceMs / 1000} s, so the bridge stopped waiting`;
      else if (error instanceof RangeError) message = `[pc] the bridge stopped at ${error.message}`;
      fail(
        requests.filter(request => !answered.has(request.id)),
        {code: SERVER_ERROR, message}
      );
    } finally {
      clearTimeout(timer);
      for (const request of requests)
        if (inFlight.get(request.id) === controller) inFlight.delete(request.id);
    }
  };

  for await (const line of linesOf(decoded(input), cap)) {
    if (!line.trim()) continue;
    const message = parsed(line);
    if (message === undefined) {
      send({
        jsonrpc: '2.0',
        id: null,
        error: {code: PARSE_ERROR, message: '[pc] the bridge got a line that is not JSON'}
      });
      continue;
    }
    // The endpoint keeps no session to cancel in: closing the request's POST stops its call there.
    if (message?.method === 'notifications/cancelled') {
      inFlight.get(message.params?.requestId)?.abort(CANCELLED);
      continue;
    }
    const sent = post(message, line).finally(() => running.delete(sent));
    running.add(sent);
  }
  await Promise.all(running);
};

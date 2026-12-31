// What the passes of a sweep share: how each calls the account, gives a lease back, and writes a file.

import {STATUS_CODES} from 'node:http';
import {allowanceOf, lowLine} from './allowance.mjs';
import {writePrivate} from './common.mjs';
import {jsonOf, request} from './http.mjs';

export const EDGE_TYPES = [
  'cites',
  'supersedes',
  'revises',
  'derived-from',
  // an alias the server stores as derived-from with the edge flipped
  'basis-for',
  'applies-to',
  'contradicts',
  'related-to'
];

/** What a note's lease is named by, before its path. */
export const NOTE = 'note:';

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** Exit 3: refused before the first write, so everything is as it was. */
export const refused = message => Object.assign(new Error(message), {exitCode: 3});

/** What a report keeps of a refused call. */
export const failureOf = ({status, code, message}) => ({status, code, message});

/** What a pass throws for `error`: for a refused call, one line with its status and code. */
export const thrownFor = error =>
  error instanceof ApiError
    ? new Error(`${error.status} ${error.code} — ${error.message}`, {cause: error})
    : error;

/** The call of a pass: answers `{data, etag, composed}`, and throws an ApiError when refused. */
export const apiOf = (conn, env) => async (method, path, body, headers) => {
  const answer = await request(conn, path, {method, body, headers, env});
  if (answer === null) throw new Error(`no answer on ${method} ${path}`);
  const json = jsonOf(answer.text);
  if (answer.status < 200 || answer.status > 299) {
    throw new ApiError(
      answer.status,
      json?.code ?? 'httpError',
      json?.error ?? `${answer.status} ${STATUS_CODES[answer.status] ?? ''} on ${method} ${path}`
    );
  }
  return {
    data: json ?? answer.text,
    etag: answer.headers.get('etag'),
    composed: answer.headers.get('x-program-clerk-composed') === 'true'
  };
};

/** Refuses a pass that starts at or under the account's live reserve. */
export const stopWhenLow = async api => {
  const allowance = allowanceOf((await api('GET', '/system/status')).data);
  if (allowance === null || allowance.low.length === 0) return;
  throw refused(
    `${lowLine(allowance)}. Nothing was claimed: end this pass, say so in your report, and run it again once the allowance refills`
  );
};

/** Gives a batch back. A lapsed one (404) is free already; any other refusal is answered, never thrown. */
export const releaseWork = async (api, {holder, claimToken}) => {
  try {
    await api('POST', '/leases/release', {holder, claimToken});
    return 'released';
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return error.status === 404 ? 'lapsed' : failureOf(error);
  }
};

/** A note's text without its frontmatter; all of it when nothing closes that. */
export const bodyOf = doc => {
  const text = String(doc);
  const end = text.startsWith('---\n') ? text.indexOf('\n---\n', 4) : -1;
  return end < 0 ? text : text.slice(end + 5);
};

/** Written whole or not at all: a worksheet has the one copy of its claim's token, and a report ends its pass. */
export const writeJson = (path, value) => writePrivate(path, JSON.stringify(value, null, 2) + '\n');

export const today = () => new Date().toISOString().slice(0, 10);

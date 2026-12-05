// The `handoff` skill's commands, which `scripts/handoff.mjs` runs: who a session is to a checkout,
// and a handoff's patch moved to and from the server without passing through the agent's context.

import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {
  NO_KEY,
  SESSION_ID,
  argsOf,
  cacheDir,
  connectionOf,
  holderOf,
  pruneOlder,
  sessionOf
} from './common.mjs';
import {jsonOf, request} from './http.mjs';
import {keysOf, remoteOf, topOf} from './checkout.mjs';
import {readMode} from './lease.mjs';
import {projectAt} from './project.mjs';

// The server's cap on an artifact (413 artifact_too_large past it).
const MAX_BYTES = 10 * 1024 * 1024;
const MODE_WAIT_MS = 10_000;
const PATCHES_KEPT_MS = 7 * 864e5;

const sha256Of = bytes => createHash('sha256').update(bytes).digest('hex');

const holderFrom = env => {
  const id = sessionOf(env);
  return SESSION_ID.test(id) ? holderOf(id) : null;
};

const refusalOf = (answer, what) => {
  const body = jsonOf(answer.text) ?? {};
  const found = body.details?.found;
  const detail = Array.isArray(found) && found.length ? `; found: ${JSON.stringify(found)}` : '';
  return new Error(
    `${what}: HTTP ${answer.status}${body.code ? ` ${body.code}` : ''}: ${body.error ?? body.detail ?? answer.text.slice(0, 200)}${detail}`
  );
};

/** Who this session is to the checkout at `path`, as both sides of a lease and a handoff compute it. */
const who = async ({conn, path, env}) => {
  const top = topOf(resolve(path));
  if (!top) throw new Error(`not inside a git checkout: ${path}`);
  const {mode} = await readMode(conn, Date.now() + MODE_WAIT_MS, env);
  const repo = remoteOf(top);
  const {resource, role} = keysOf(top, mode, repo);
  const api = (path, o = {}) => request(conn, path, {...o, env});
  return {
    holder: holderFrom(env),
    project: (await projectAt(conn, top, api, env)).name,
    repo: repo || null,
    to: role,
    lease: resource,
    mode,
    top
  };
};

/** The commits on `from`'s branch past `base`, as one patch that records its base. */
const patchOf = (from, base) => {
  const git = args =>
    execFileSync('git', ['-C', from, ...args], {encoding: 'utf8', maxBuffer: 1 << 26});
  const mergeBase = git(['merge-base', base, 'HEAD']).trim();
  return Buffer.from(git(['format-patch', `--base=${mergeBase}`, `${base}..HEAD`, '--stdout']));
};

const attach = async ({conn, id, opts, env}) => {
  const bytes = opts.file
    ? readFileSync(opts.file)
    : patchOf(resolve(opts.from ?? '.'), opts.base ?? 'main');
  if (bytes.length === 0) throw new Error('the patch is empty: no commits past the base');
  if (bytes.length > MAX_BYTES) {
    throw new RangeError(
      `the patch is ${bytes.length} bytes, past the server's ${MAX_BYTES}: name a branch in the handoff's ref instead`
    );
  }
  const actor = holderFrom(env);
  const query = `ext=patch${actor ? `&actor=${encodeURIComponent(actor)}` : ''}`;
  const answer = await request(conn, `/handoffs/${encodeURIComponent(id)}/artifact?${query}`, {
    method: 'PUT',
    body: bytes.toString('utf8'),
    contentType: 'text/x-patch; charset=utf-8',
    env
  });
  if (answer === null) throw new Error('no answer from Program Clerk');
  // A secret refusal names what it found; only the person may send the override, through the tool.
  if (answer.status !== 200) throw refusalOf(answer, 'the upload was refused');
  const artifact = jsonOf(answer.text)?.artifact ?? {};
  const sent = sha256Of(bytes);
  if (artifact.sha256 !== sent) {
    throw new Error(`the server holds sha256 ${artifact.sha256}, the patch sent was ${sent}`);
  }
  return {id, bytes: bytes.length, sha256: sent};
};

const fetchArtifact = async ({conn, id, file, env}) => {
  const answer = await request(conn, `/handoffs/${encodeURIComponent(id)}/artifact`, {env});
  if (answer === null) throw new Error('no answer from Program Clerk');
  if (answer.status !== 200) throw refusalOf(answer, 'the artifact could not be read');
  const bytes = Buffer.from(answer.text, 'utf8');
  const expected = (answer.headers?.get('etag') ?? '').replace(/^W\//, '').replace(/"/g, '');
  const got = sha256Of(bytes);
  if (expected && !expected.startsWith(got)) {
    throw new Error(`the artifact read has sha256 ${got}, the server names ${expected}`);
  }
  const patches = join(cacheDir(env), 'handoffs');
  // A patch fetched is applied at once, and fetched again when needed.
  pruneOlder(patches, PATCHES_KEPT_MS);
  const path = file ?? join(patches, `${id}.patch`);
  mkdirSync(resolve(path, '..'), {recursive: true});
  writeFileSync(path, bytes);
  return {id, path, bytes: bytes.length, sha256: got};
};

export const run = async (argv, {env = process.env, out = line => console.log(line)} = {}) => {
  const opts = argsOf(argv, ['json']);
  const [command, arg, file] = opts._;
  if (!['who', 'attach', 'fetch'].includes(command) || (command !== 'who' && !arg)) {
    throw new TypeError(
      'usage: handoff.mjs who [<path>] | attach <id> [--from <worktree>] [--base <branch>] [--file <patch>] | fetch <id> [<file>]'
    );
  }
  const conn = connectionOf(env);
  if (!conn) throw new Error(NO_KEY);
  const result =
    command === 'who'
      ? await who({conn, path: arg ?? '.', env})
      : command === 'attach'
        ? await attach({conn, id: arg, opts, env})
        : await fetchArtifact({conn, id: arg, file, env});
  if (opts.json) {
    out(JSON.stringify(result));
    return;
  }
  for (const [name, value] of Object.entries(result)) out(`${name}: ${value ?? '(none)'}`);
};

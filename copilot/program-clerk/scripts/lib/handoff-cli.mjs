// A handoff's patch moves to and from the server without passing through the agent's context.

import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {asksHelp, commandOf} from './args.mjs';
import {SESSION_ID, cacheDir, holderOf, pruneOlder, removeSpent, sessionOf} from './common.mjs';
import {jsonOf, refusalOf, keyedConnection, request} from './http.mjs';
import {STATUS, gitDirOf, keysOf, remoteOf, topOf} from './checkout.mjs';
import {readMode} from './lease.mjs';
import {projectAt} from './project.mjs';
import {stopInSandbox} from './sandbox.mjs';

// The server's cap on an artifact (413 artifactTooLarge past it).
const MAX_BYTES = 10 * 1024 * 1024;
// The server's cap on a handoff's list of what it touches.
const MAX_TOUCHES = 200;
const MODE_WAIT_MS = 10_000;
const PATCHES_KEPT_MS = 7 * 864e5;

const sha256Of = bytes => createHash('sha256').update(bytes).digest('hex');

const holderFrom = env => {
  const id = sessionOf(env);
  return SESSION_ID.test(id) ? holderOf(id) : null;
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

const git = (...args) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'pipe']
  }).trimEnd();

// The repositories in a `modules` folder: a submodule's name can hold slashes.
const modulesIn = folder =>
  existsSync(folder)
    ? readdirSync(folder, {withFileTypes: true})
        .filter(entry => entry.isDirectory())
        .map(({name}) => join(folder, name))
        .flatMap(dir => (existsSync(join(dir, 'HEAD')) ? [dir] : modulesIn(dir)))
    : [];

const withNested = dir => [dir, ...modulesIn(join(dir, 'modules')).flatMap(withNested)];

// The folders of the submodules a checkout has now, by the mode of their entries in its index, whether
// `.gitmodules` lists them or not. `as`: the options for a git run there.
const submoduleFolders = (top, as = []) =>
  git('-C', top, ...as, 'ls-files', '--stage', '-z')
    .split('\0')
    .filter(entry => entry.startsWith('160000 '))
    .map(entry => join(top, entry.slice(entry.indexOf('\t') + 1)));

// Those that hold anything, at any depth: each one's `folder`, and the `as` for it, null when its
// repository is none of those that the worktree keeps under `own`.
const heldSubmodules = (top, own, as = []) =>
  submoduleFolders(top, as)
    .filter(folder => existsSync(folder) && readdirSync(folder).length > 0)
    .flatMap(folder => {
      const gitDir = gitDirOf(folder);
      if (!gitDir.startsWith(`${own}/`)) return [{folder, as: null}];
      const inside = [`--git-dir=${gitDir}`, '--work-tree=.'];
      return [{folder, as: inside}, ...heldSubmodules(folder, own, inside)];
    });

const linkedWorktree = path => {
  const top = resolve(path);
  try {
    const gitDir = git('-C', top, 'rev-parse', '--absolute-git-dir');
    const common = resolve(top, git('-C', top, 'rev-parse', '--git-common-dir'));
    const root = git('-C', top, 'rev-parse', '--show-toplevel');
    const real = realpathSync.native;
    if (real(gitDir) !== real(common) && real(root) === real(top)) return {top, gitDir, common};
  } catch {
    // not in a checkout
  }
  throw new Error(`no linked worktree is at ${path}`);
};

/**
 * Removes a linked worktree and its branch, once nothing in it is kept nowhere else. Git refuses one
 * with a submodule; `submodule deinit` would unregister it in the owner's checkout too, whose
 * settings a worktree shares, so its folder is emptied here.
 */
const removeWorktree = path => {
  const {top, gitDir, common} = linkedWorktree(path);
  if (existsSync(join(gitDir, 'locked'))) throw new Error(`${path} is locked: leave it`);
  const nameOf = folder => relative(top, folder).replace(/\\/g, '/');
  const submodules = heldSubmodules(top, gitDirOf(top));
  const stray = submodules.find(({as}) => as === null);
  if (stray) {
    throw new Error(
      `${nameOf(stray.folder)} in ${path} has files or a repository that is not the worktree's own: leave it`
    );
  }
  const changes = [
    git('-C', top, ...STATUS),
    ...submodules
      .map(({folder, as}) => [nameOf(folder), git('-C', folder, ...as, ...STATUS)])
      .filter(([, inside]) => inside)
      .map(([name, inside]) => `${name}:\n${inside}`)
  ]
    .filter(Boolean)
    .join('\n');
  if (changes) {
    throw new Error(
      `${path} has changes, so its submitter may still be working there: leave it\n${changes}`
    );
  }
  const kept = join(gitDir, 'modules');
  for (const module of modulesIn(kept).flatMap(withNested)) {
    // The work tree named is the module's own folder, since a branch can have dropped the real one.
    const at = ['--git-dir', module, '--work-tree', module];
    const only = git(...at, 'log', '--oneline', '--all', 'HEAD', '--not', '--remotes');
    if (only) {
      const name = relative(kept, module).replace(/\\/g, '/').replaceAll('/modules/', '/');
      throw new Error(
        `the submodule ${name} in ${path} holds commits that no remote it knows has: leave it, or push them, or fetch there when they are pushed\n${only}`
      );
    }
  }
  let branch = '';
  try {
    branch = git('-C', top, 'symbolic-ref', '--short', '--quiet', 'HEAD');
  } catch {
    // a detached HEAD has none
  }
  const commit = git('-C', top, 'rev-parse', '--short', 'HEAD');
  for (const folder of submoduleFolders(top)) {
    for (const name of readdirSync(folder))
      rmSync(join(folder, name), {recursive: true, force: true});
  }
  rmSync(kept, {recursive: true, force: true});
  git('-C', common, 'worktree', 'remove', top);
  if (branch) git('-C', common, 'branch', '--quiet', '-D', branch);
  return {removed: top, branch: branch || null, commit};
};

/**
 * The commits on `from`'s branch past `base`, as one patch that records its base. In bytes, as it goes to
 * the server and back: a file's text can be in any encoding.
 */
const patchOf = (from, base) => {
  const git = args => execFileSync('git', ['-C', from, ...args], {maxBuffer: 1 << 26});
  const mergeBase = git(['merge-base', base, 'HEAD']).toString().trim();
  return git(['format-patch', `--base=${mergeBase}`, `${base}..HEAD`, '--stdout']);
};

const patchToSend = opts => {
  const bytes = bytesOf(opts);
  if (bytes.length > MAX_BYTES) {
    throw new RangeError(
      `the patch is ${bytes.length} bytes, past the server's ${MAX_BYTES}: name a branch in the handoff's ref instead`
    );
  }
  return bytes;
};

const bytesOf = ({file, from = '.', base = 'main'}) => {
  const bytes = file ? readFileSync(file) : patchOf(resolve(from), base);
  if (bytes.length === 0) throw new Error('the patch is empty: no commits past the base');
  return bytes;
};

const upload = async ({conn, id, bytes, env}) => {
  const actor = holderFrom(env);
  const query = `ext=patch${actor ? `&actor=${encodeURIComponent(actor)}` : ''}`;
  const answer = await request(conn, `/handoffs/${encodeURIComponent(id)}/artifact?${query}`, {
    method: 'PUT',
    body: bytes,
    contentType: 'text/x-patch',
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

const attach = ({conn, id, opts, env}) => upload({conn, id, bytes: patchToSend(opts), env});

const OPERATIONS = {A: 'add', C: 'add', D: 'remove', R: 'rename'};

/** What the commits past `base` change, a file each, by which the owner sees two handoffs meet. */
const touchesOf = ({file, from = '.', base = 'main'}) => {
  if (file) return [];
  const words = git('-C', resolve(from), 'diff', '--name-status', '-M', '-z', `${base}...HEAD`)
    .split('\0')
    .filter(Boolean);
  const touches = [];
  for (let i = 0, n = words.length; i < n; i += 2) {
    const [letter] = words[i];
    // A rename and a copy name the old path first.
    if (letter === 'R' || letter === 'C') ++i;
    touches.push({kind: 'file', key: words[i + 1], operation: OPERATIONS[letter] ?? 'modify'});
  }
  return touches.slice(0, MAX_TOUCHES);
};

// What is left to do about a handoff that its owner has answered.
const NEXT = {
  done: 'its owner took this work: there is nothing left to send',
  rejected: "its owner refused this work, as `result` says: don't send it again unchanged",
  returned:
    'its owner sent it back: read why in its notes with handoff_get, and rework it under this id, as the handoff skill says'
};

/**
 * Files a handoff to the checkout at `path` and attaches its patch. The key is made of what is sent, so the
 * same command again finds the handoff it filed, and mends one whose upload failed.
 */
const send = async ({conn, path, opts, env, cwd}) => {
  const holder = holderFrom(env);
  if (holder === null) throw new Error('this session has no id to sign the handoff with');
  const bytes = patchToSend(opts);
  const body = readFileSync(opts.bodyFile, 'utf8');
  const target = await who({conn, path, env});
  const {kind = 'apply-patch', to = target.to} = opts;
  const here = topOf(cwd);
  const repo = here && remoteOf(here);
  const cut = holder.lastIndexOf('/');
  const answer = await request(conn, '/handoffs', {
    method: 'POST',
    body: {
      idempotencyKey: `${target.project}-${sha256Of([to, kind, body, sha256Of(bytes)].join('\t'))}`,
      ...{project: target.project, to, kind, body},
      from: {
        ...{host: holder.slice(0, cut), session: holder.slice(cut + 1)},
        ...(repo ? {repo} : {})
      },
      touches: touchesOf(opts)
    },
    env
  });
  if (answer === null) throw new Error('no answer from Program Clerk: run the same command again');
  if (answer.status !== 200) throw refusalOf(answer, 'the handoff was not filed');
  const {status: outcome, handoff} = jsonOf(answer.text) ?? {};
  const status = outcome === 'created' ? outcome : handoff.status;
  const filed = {status, project: target.project, to};
  const next = NEXT[status];
  if (status === 'done' || status === 'rejected') {
    removeSpent(opts.bodyFile);
    return {...filed, id: handoff.id, result: handoff.result, next};
  }
  const attached = await upload({conn, id: handoff.id, bytes, env}).catch(cause => {
    const given = ['from', 'base', 'file'].filter(name => opts[name]).map(name => `--${name}`);
    throw new Error(
      `${handoff.id} is filed without its patch: ${cause.message}\nTo send a changed patch, run \`handoff.mjs attach ${handoff.id}\`${given.length ? ` with the same ${given.join(' and ')}` : ''}, since \`send\` files another handoff for it. To send the same patch, run the same command again.`,
      {cause}
    );
  });
  removeSpent(opts.bodyFile);
  return {...filed, ...attached, ...(next ? {next} : {})};
};

const fetchArtifact = async ({conn, id, file, env}) => {
  const answer = await request(conn, `/handoffs/${encodeURIComponent(id)}/artifact`, {env});
  if (answer === null) throw new Error('no answer from Program Clerk');
  if (answer.status !== 200) throw refusalOf(answer, 'the artifact could not be read');
  const {bytes} = answer;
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

/** The check is recorded with the sha256 of the patch it ran on, so one of a copy shows. */
const verify = async ({conn, id, opts, env}) => {
  const by = holderFrom(env);
  if (by === null) throw new Error('this session has no id to sign the check with');
  const tested = sha256Of(bytesOf(opts));
  const sha = git('-C', resolve(opts.from ?? '.'), 'rev-parse', 'HEAD');
  const exit = Number(opts.exit);
  const answer = await request(conn, '/handoffs/verify', {
    method: 'POST',
    body: {id, check: opts.check, sha, exit, by, testedSha256: tested},
    env
  });
  if (answer === null) throw new Error('no answer from Program Clerk');
  if (answer.status !== 200) throw refusalOf(answer, 'the check was not recorded');
  const all = jsonOf(answer.text)?.handoff?.verifications ?? [];
  const mismatch = all.findLast(v => v.by === by && v.testedSha256 === tested)?.mismatch ?? null;
  const recorded = {id, check: opts.check, exit, sha, sha256: tested, mismatch};
  return mismatch
    ? {...recorded, next: 'this is not the patch that the handoff carries: check that one instead'}
    : recorded;
};

const USAGE = `usage:
  handoff.mjs who [<path>]
  handoff.mjs send <the target's checkout> --body-file FILE [--to ROLE] [--kind KIND] [--from WORKTREE] [--base BRANCH] [--file PATCH]
  handoff.mjs attach <id> [--from WORKTREE] [--base BRANCH] [--file PATCH]
  handoff.mjs fetch <id> [<file>]
  handoff.mjs verify <id> --check COMMAND --exit STATUS [--from WORKTREE] [--base BRANCH] [--file PATCH]
  handoff.mjs remove <worktree>
each prints JSON with --json`;

const COMMANDS = {
  who: {words: 1, flags: ['json']},
  send: {
    words: 1,
    values: ['body-file', 'to', 'kind', 'from', 'base', 'file'],
    flags: ['json']
  },
  attach: {words: 1, values: ['from', 'base', 'file'], flags: ['json']},
  fetch: {words: 2, flags: ['json']},
  verify: {words: 1, values: ['check', 'exit', 'from', 'base', 'file'], flags: ['json']},
  remove: {words: 1, flags: ['json']}
};

export const run = async (
  argv,
  {env = process.env, cwd = process.cwd(), out = line => console.log(line)} = {}
) => {
  if (asksHelp(argv)) {
    out(USAGE);
    return;
  }
  const {command, opts} = commandOf(argv, COMMANDS, USAGE);
  const [arg, file] = opts._;
  if (command !== 'who' && !arg) throw new TypeError(USAGE);
  if (command === 'verify' && !(opts.check && /^\d+$/.test(opts.exit))) throw new TypeError(USAGE);
  if (command === 'send' && !opts.bodyFile) throw new TypeError(USAGE);
  // Each command writes a file, or reads the server, before anything else could say so.
  stopInSandbox(env);
  const resultOf = async () => {
    if (command === 'remove') return removeWorktree(arg);
    const conn = keyedConnection(env);
    if (command === 'who') return who({conn, path: arg ?? '.', env});
    if (command === 'send') return send({conn, path: arg, opts, env, cwd});
    if (command === 'attach') return attach({conn, id: arg, opts, env});
    if (command === 'verify') return verify({conn, id: arg, opts, env});
    return fetchArtifact({conn, id: arg, file, env});
  };
  const result = await resultOf();
  if (opts.json) {
    out(JSON.stringify(result));
    return;
  }
  const shown = value => (value instanceof Object ? JSON.stringify(value) : (value ?? '(none)'));
  for (const [name, value] of Object.entries(result)) out(`${name}: ${shown(value)}`);
};

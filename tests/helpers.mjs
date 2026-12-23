import {spawn, execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, realpathSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import {hostname, tmpdir} from 'node:os';
import {basename, delimiter, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

export const HOOKS = new URL('../plugins/program-clerk/scripts/hooks/', import.meta.url);

export const host = hostname().split('.')[0];

// Windows' temporary folder can be an 8.3 short name (RUNNER~1); the native call gives the long one.
export const scratch = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'pc-test-')));

export const removeAll = dir => rmSync(dir, {recursive: true, force: true});

export const slashed = path => path.replace(/\\/g, '/');

export const git = (dir, ...args) =>
  execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid'
    }
  }).trim();

/** A repository at `dir` with one commit and, unless null, an origin of its name; its top as git reports it. */
export const makeRepo = (dir, remote = `git@github.com:example/${basename(dir)}.git`) => {
  git(tmpdir(), 'init', '-q', dir);
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'first');
  if (remote) git(dir, 'remote', 'add', 'origin', remote);
  return slashed(realpathSync(git(dir, 'rev-parse', '--show-toplevel')));
};

/** Environment for a hook: its own state folders, the server, and the key; nothing inherited. */
export const hookEnv = (home, base, extra = {}) => {
  const env = {...process.env};
  for (const name of Object.keys(env))
    if (/^(PROGRAM_CLERK_|XDG_|DEVIN_)|_(SESSION|CONVERSATION)_ID$/.test(name)) delete env[name];
  return {
    ...env,
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_STATE_HOME: join(home, 'state'),
    // A hook writes the rules above the project there, never in the tester's own folder.
    CLAUDE_CONFIG_DIR: join(home, 'claude'),
    PROGRAM_CLERK_RETRY_DELAYS: '20 20',
    // A slow runner's git takes a hook's whole budget; the tests of an end hook's set it back.
    PROGRAM_CLERK_HOOK_BUDGET_MS: '30000',
    PROGRAM_CLERK_END_BUDGET_MS: '10000',
    ...(base === null ? {} : {PROGRAM_CLERK_URL: base, PROGRAM_CLERK_KEY: 'test-key'}),
    ...extra
  };
};

/**
 * A `PATH` whose `ps` says what stands right above the hook: `above` gives its command line, and, in a
 * terminal's foreground unless told otherwise, its state.
 */
export const standInPs = home => {
  const bin = join(home, 'bin');
  mkdirSync(bin, {recursive: true});
  return {
    PATH: bin + delimiter + process.env.PATH,
    above: (args, stat = 'Ssl+') =>
      writeFileSync(join(bin, 'ps'), `#!/bin/sh\necho "    1 ${stat} ${args}"\n`, {mode: 0o755})
  };
};

// A closed pipe's write error: EPIPE, or EOF on Windows.
const CLOSED_INPUT = new Set(['EPIPE', 'EOF']);

/** Starts a hook as Claude Code does, the payload on stdin. */
export const runHook = (name, payload, env, args = []) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(name, HOOKS)), ...args], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));
    child.on('error', reject);
    child.on('close', code => resolve({code, stdout, stderr}));
    // A hook may exit before it reads its payload, as one told a harness no adapter has does.
    child.stdin.on('error', error => CLOSED_INPUT.has(error.code) || reject(error));
    child.stdin.end(JSON.stringify(payload));
  });

export const SCRIPTS = new URL('../plugins/program-clerk/scripts/', import.meta.url);

/** Starts a script as the agent's shell does, in `cwd` with `env`. */
export const runScript = (name, args, {cwd, env}) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(name, SCRIPTS)), ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));
    child.on('error', reject);
    child.on('close', code => resolve({code, stdout, stderr}));
  });

export const contextOf = stdout => {
  try {
    return JSON.parse(stdout).hookSpecificOutput.additionalContext;
  } catch {
    return '';
  }
};

/** A start hook's answer in Claude Code: the model's lines, and what the person's screen shows. */
export const startOf = stdout => {
  try {
    const {systemMessage: screen = '', hookSpecificOutput} = JSON.parse(stdout);
    return {context: hookSpecificOutput.additionalContext, screen};
  } catch {
    return {context: stdout, screen: ''};
  }
};

// The server's rules: a claim by the holder with its token renews, a takeoverAfter lease yields
// only after that long unrenewed, a side lease yields to rank, and no ttlSeconds takes the default.
const expiryOf = (at, ttl) => new Date(at + (ttl ?? 3 * 3600 + 60) * 1000).toISOString();

const leaseRoutes = (leases, now) => ({
  'GET /leases': ({url}) => {
    const resource = url.searchParams.get('resource');
    const prefix = url.searchParams.get('prefix');
    const items = [...leases.values()]
      .filter(l => (resource ? l.resource === resource : l.resource.startsWith(prefix ?? '')))
      .map(({token, ...lease}) => lease);
    return {body: {count: items.length, items}};
  },
  'POST /leases/claim': ({json}) => {
    const current = leases.get(json.resource);
    const fresh = () => {
      const lease = {
        resource: json.resource,
        holder: json.holder,
        holderKind: json.kind ?? 'agent',
        rank: json.rank ?? null,
        takeoverAfter: json.takeoverAfter ?? null,
        priority: null,
        claimedAt: new Date(now()).toISOString(),
        renewedAt: new Date(now()).toISOString(),
        expiresAt: expiryOf(now(), json.ttlSeconds),
        token: randomUUID()
      };
      leases.set(json.resource, lease);
      const {token, ...shown} = lease;
      return {lease: shown, token};
    };
    if (!current) {
      const {lease, token} = fresh();
      return {body: {status: 'claimed', lease, claimToken: token}};
    }
    const {token, ...shown} = current;
    if (current.holder === json.holder) {
      if (json.claimToken !== token)
        return {status: 409, body: {code: 'claimTokenMismatch', details: {current: shown}}};
      current.renewedAt = new Date(now()).toISOString();
      current.expiresAt = expiryOf(now(), json.ttlSeconds);
      const {renewedAt, expiresAt} = current;
      return {
        body: {status: 'renewed', lease: {...shown, renewedAt, expiresAt}, claimToken: token}
      };
    }
    const idle = now() - Date.parse(current.renewedAt);
    const yields =
      current.holderKind !== 'human' &&
      (current.takeoverAfter != null
        ? idle > current.takeoverAfter * 1000 && (json.rank ?? 0) >= (current.rank ?? 0)
        : (json.rank ?? 0) > (current.rank ?? 0));
    if (!yields) return {status: 409, body: {code: 'claimedByOther', details: {current: shown}}};
    const {lease, token: next} = fresh();
    return {body: {status: 'preempted', lease, claimToken: next, prior: shown}};
  },
  'POST /leases/renew': ({json}) => {
    const current = leases.get(json.resource);
    if (!current) return {status: 404, body: {code: 'leaseNotFound'}};
    if (current.holder !== json.holder || current.token !== json.claimToken)
      return {status: 409, body: {code: 'claimTokenMismatch'}};
    current.renewedAt = new Date(now()).toISOString();
    current.expiresAt = expiryOf(now(), json.ttlSeconds);
    return {body: {status: 'ok'}};
  },
  'POST /leases/transfer': ({json}) => {
    const current = leases.get(json.resource);
    if (!current) return {status: 404, body: {code: 'leaseNotFound'}};
    if (current.holder !== json.holder) return {status: 409, body: {code: 'claimedByOther'}};
    if (current.token !== json.claimToken) return {status: 409, body: {code: 'claimTokenMismatch'}};
    const at = new Date(now()).toISOString();
    const lease = {
      ...current,
      holder: json.toHolder,
      holderKind: json.toKind ?? 'agent',
      rank: json.toRank ?? null,
      takeoverAfter: json.toTakeoverAfter ?? null,
      claimedAt: at,
      renewedAt: at,
      expiresAt: expiryOf(now(), json.ttlSeconds),
      token: randomUUID()
    };
    leases.set(json.resource, lease);
    const {token, ...shown} = lease;
    return {body: {status: 'ok', lease: shown, claimToken: token}};
  },
  'POST /leases/release': ({json}) => {
    const current = leases.get(json.resource);
    if (!current) return {status: 404, body: {code: 'leaseNotFound'}};
    if (current.holder !== json.holder || current.token !== json.claimToken)
      return {status: 409, body: {code: 'notHolder'}};
    leases.delete(json.resource);
    return {body: {status: 'released'}};
  }
});

// The server's find and record, for the addresses the plugin sends: an address it recorded, else the
// repository's name, or its owner's and its own when another repository holds that.
const projectRoutes = projects => {
  const find = identity => {
    // A checkout with no remote is found by its folder's name alone.
    const [repo, owner = 'local'] = identity.split('/').reverse();
    const name = repo.replace(/[^a-z0-9.-]/g, '-');
    const own = projects.get(identity);
    const holder = [...projects].find(([, held]) => held === name)?.[0];
    return {
      identity,
      name: own ?? (holder ? `${owner}-${name}` : name),
      known: own !== undefined,
      taken: own === undefined && holder ? {name, identity: holder} : null
    };
  };
  return {
    'GET /projects/find': ({url}) => ({body: find(url.searchParams.get('identity'))}),
    'POST /projects/record': ({json}) => {
      const {name, known, taken} = find(json.identity);
      projects.set(json.identity, json.name ?? name);
      return {
        status: known ? 200 : 201,
        body: {identity: json.identity, name: json.name ?? name, known: true, taken}
      };
    }
  };
};

/**
 * Files a run of `/pc reflect` where the agent marks no paste: the list, what the person says that picks
 * nothing, and then their pick. `file` runs the command, and `answer` records their next message. Returns
 * the list.
 */
export const fileAfterAnswer = async (t, {file, answer, sent, lines, pick = 'all'}) => {
  lines.length = 0;
  await file();
  const list = lines.join('\n');
  t.equal(sent.length, 0, 'nothing goes out before the person answers');
  t.matchString(list, /Which do you keep\? Answer all, none, or the numbers, such as 1, 3\.$/);
  lines.length = 0;
  await file();
  t.equal(sent.length, 0, 'nor when the agent asks again with no word of theirs');
  t.matchString(lines.at(-1), /has no message of theirs since the list/);
  answer('wait, what is this?');
  lines.length = 0;
  await file();
  t.equal(sent.length, 0, 'nor on a message that picks nothing');
  t.ok(lines.join('\n').startsWith(list), 'the list shows again');
  t.matchString(lines.at(-1), /"wait, what is this\?", is not all, none, or numbers/);
  answer(pick);
  lines.length = 0;
  await file();
  return list;
};

// A key that ends in `*` answers every path under it: the exact key wins, then the longest.
const routeOf = (routes, key) => {
  if (Object.hasOwn(routes, key)) return routes[key];
  let best = '';
  for (const k of Object.keys(routes))
    if (k.endsWith('*') && key.startsWith(k.slice(0, -1)) && k.length > best.length) best = k;
  return best ? routes[best] : undefined;
};

// `routes` ('METHOD /path' or 'METHOD /path/*' → handler or answer) go over the lease and project
// routes, 404 elsewhere. Records every request.
export const fakeServer = async (routes = {}) => {
  const leases = new Map();
  const projects = new Map();
  const state = {now: () => Date.now()};
  const requests = [];
  const all = {
    ...leaseRoutes(leases, () => state.now()),
    ...projectRoutes(projects),
    'POST /search/simple': {body: []},
    ...routes
  };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://localhost');
    let json = null;
    try {
      json = JSON.parse(body);
    } catch {
      // a text body
    }
    requests.push({
      method: req.method,
      path: url.pathname,
      url: req.url,
      auth: req.headers.authorization,
      agent: req.headers['user-agent'],
      body,
      json
    });
    const route = routeOf(all, `${req.method} ${url.pathname}`);
    const answer =
      typeof route === 'function' ? await route({req, url, body, json}) : (route ?? null);
    const status = answer ? (answer.status ?? 200) : 404;
    const out = answer ? (answer.body ?? {}) : {code: 'routeNotFound'};
    res.writeHead(status, {'content-type': 'application/json', ...(answer?.headers ?? {})});
    res.end(typeof out === 'string' ? out : JSON.stringify(out));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  // A test that fails before its close() still ends.
  server.unref();
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    requests,
    leases,
    projects,
    state,
    routes: all,
    holderOf: resource => leases.get(resource)?.holder ?? '',
    close: () =>
      new Promise(resolve => {
        server.closeAllConnections();
        server.close(resolve);
      })
  };
};

// No `listen(0)` hands this port out (Linux takes 32768 to 60999, macOS and Windows 49152 up), so
// no server another test starts can answer there. fetch will not dial port 9.
export const DEAD = await (async () => {
  const first = 20000 + Math.floor(Math.random() * 9900);
  for (let port = first; port < first + 100; ++port) {
    const free = await new Promise(resolve => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    if (free) return `http://127.0.0.1:${port}`;
  }
  throw new RangeError(`no free port from ${first} for the dead address`);
})();

const STEP_MS = 50;

/** Retries `read` until it answers, or gives up after about `ms`: null. */
export const waitFor = async (read, ms = 3000) => {
  for (let tries = Math.ceil(ms / STEP_MS); tries > 0; --tries) {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, STEP_MS));
  }
  return null;
};

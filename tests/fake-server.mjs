import {randomUUID} from 'node:crypto';
import http from 'node:http';
import net from 'node:net';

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

/**
 * The page of `items` that a list answers for `asked`, an offset and a limit: at most `pageMax`, which can
 * be fewer than asked for, with more after it.
 */
export const pageOf = (items, {offset = 0, limit = 20}, pageMax = 100) => ({
  items: items.slice(Number(offset), Number(offset) + Math.min(Number(limit), pageMax)),
  total: items.length
});

/** What a `GET` list was asked for. */
export const askedOf = url => Object.fromEntries(url.searchParams);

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

// A key that ends in `*` answers every path under it: the exact key wins, then the longest.
const routeOf = (routes, key) => {
  if (Object.hasOwn(routes, key)) return routes[key];
  let best = '';
  for (const k of Object.keys(routes))
    if (k.endsWith('*') && key.startsWith(k.slice(0, -1)) && k.length > best.length) best = k;
  return best ? routes[best] : undefined;
};

// The system can hand a closed server's port out again. The new server would meet what a test kept by the
// old one's address, and `fetch` the connections it still holds to it.
const usedPorts = new Set();

/** Has `server` listen on a port that no server of this process had, and gives its address. */
export const listen = async server => {
  for (;;) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const {port} = server.address();
    if (!usedPorts.has(port)) {
      usedPorts.add(port);
      return `http://127.0.0.1:${port}`;
    }
    await new Promise(resolve => server.close(resolve));
  }
};

// `routes` ('METHOD /path' or 'METHOD /path/*' → handler or answer) go over the lease and project
// routes and an account with no notes, 404 elsewhere. Records every request.
export const fakeServer = async (routes = {}) => {
  const leases = new Map();
  const projects = new Map();
  const state = {now: () => Date.now()};
  const requests = [];
  const all = {
    ...leaseRoutes(leases, () => state.now()),
    ...projectRoutes(projects),
    'POST /notes/query': {body: {items: [], total: 0}},
    'POST /search/simple': {body: []},
    ...routes
  };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const body = bytes.toString('utf8');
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
      typeof route === 'function' ? await route({req, url, body, bytes, json}) : (route ?? null);
    const status = answer ? (answer.status ?? 200) : 404;
    const out = answer ? (answer.body ?? {}) : {code: 'routeNotFound'};
    res.writeHead(status, {'content-type': 'application/json', ...(answer?.headers ?? {})});
    res.end(typeof out === 'string' || Buffer.isBuffer(out) ? out : JSON.stringify(out));
  });
  const base = await listen(server);
  // A test that fails before its close() still ends.
  server.unref();
  return {
    base,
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

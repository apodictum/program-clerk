import {randomUUID} from 'node:crypto';
import http from 'node:http';
import net from 'node:net';

// What a claim that names no time gets.
const LEASE_TTL_S = 4 * 3600;

const refused = (status, code, error, details) => ({status, body: {error, code, details}});

// The server's rules, but that a resource here holds no other: a lease past its time is gone; only its
// holder's token renews, releases, or hands it over; a person's has no token and no end; a lease with a
// takeoverAfter yields to an equal rank once it is that long unrenewed, and any other to a higher one.
const leasing = (leases, now) => {
  const at = () => new Date(now()).toISOString();
  const expiryOf = ttl => new Date(now() + (ttl ?? LEASE_TTL_S) * 1000).toISOString();
  const live = () => {
    for (const [resource, {expiresAt}] of leases)
      if (Date.parse(expiresAt) < now()) leases.delete(resource);
    return leases;
  };
  const shown = ({token, ...lease}) => lease;
  const heldBy = lease =>
    refused(409, 'claimedByOther', `${lease.resource} is held by ${lease.holder}`, {
      current: shown(lease)
    });
  const fenced = lease =>
    refused(409, 'claimTokenMismatch', 'its claimToken was not presented', {current: shown(lease)});
  const NONE = refused(404, 'leaseNotFound', 'no live lease');
  const NOT_THEIRS = refused(
    ...[409, 'claimTokenMismatch', 'that claimToken belongs to another holder']
  );
  // `kept` is what a renewal keeps, when the claim was made and its token, or what a batch shares.
  const write = ({resource, holder, kind = 'agent', ...terms}, kept = {}) => {
    const isPerson = kind === 'human';
    const lease = {
      resource,
      holder,
      holderKind: kind,
      rank: terms.rank ?? 0,
      takeoverAfter: terms.takeoverAfter ?? null,
      attestation: terms.attestation ?? null,
      claimedAt: at(),
      renewedAt: at(),
      expiresAt: isPerson ? null : expiryOf(terms.ttlSeconds),
      person: null,
      token: isPerson ? null : randomUUID(),
      ...kept
    };
    leases.set(resource, lease);
    return {lease: shown(lease), ...(isPerson ? {} : {claimToken: lease.token})};
  };
  const yields = (lease, {kind, rank = 0}) => {
    if (lease.holderKind === 'human') return false;
    if (kind === 'human') return true;
    if (rank < lease.rank) return false;
    if (lease.takeoverAfter === null) return rank > lease.rank;
    return now() - Date.parse(lease.renewedAt) > lease.takeoverAfter * 1000;
  };
  // The leases a write acts on: the one it names, or, with a token alone, each of its claim.
  const written =
    act =>
    ({json}) => {
      const {resource, holder, claimToken} = json;
      const mine = [...live().values()].filter(lease =>
        resource === undefined ? lease.token === claimToken : lease.resource === resource
      );
      const [first] = mine;
      if (!first) return NONE;
      if (first.holder !== holder) return resource === undefined ? NOT_THEIRS : heldBy(first);
      if (first.holderKind !== 'human' && first.token !== claimToken) return fenced(first);
      return {body: act(mine, json)};
    };
  const claimMany = ({resources, ...terms}) => {
    const held = resources.filter(resource => live().has(resource));
    const claimed = resources.filter(resource => !held.includes(resource));
    const token = claimed.length ? randomUUID() : null;
    const expiresAt = token && expiryOf(terms.ttlSeconds);
    for (const resource of claimed) write({...terms, resource}, {token, expiresAt});
    return {
      body: {
        claimToken: token,
        claimed,
        held: held.map(resource => {
          const {holder, holderKind, expiresAt} = leases.get(resource);
          return {resource, holder, holderKind, expiresAt};
        }),
        expiresAt
      }
    };
  };

  const routes = {
    'GET /leases': ({url}) => {
      const resource = url.searchParams.get('resource');
      const prefix = url.searchParams.get('prefix') ?? '';
      const items = [...live().values()]
        .filter(l => (resource ? l.resource === resource : l.resource.startsWith(prefix)))
        .map(shown);
      return {body: {count: items.length, items}};
    },
    'POST /leases/claim': ({json}) => {
      if (json.resources) return claimMany(json);
      const current = live().get(json.resource);
      if (!current) return {body: {status: 'claimed', ...write(json)}};
      if (current.holder === json.holder && current.holderKind === (json.kind ?? 'agent')) {
        const {claimedAt, token} = current;
        if (token !== null && token !== json.claimToken) return fenced(current);
        return {body: {status: 'renewed', ...write(json, {claimedAt, token})}};
      }
      if (!yields(current, json)) return heldBy(current);
      return {body: {status: 'preempted', ...write(json), prior: shown(current)}};
    },
    'POST /leases/renew': written((mine, {resource, ttlSeconds}) => {
      for (const lease of mine) {
        lease.renewedAt = at();
        if (lease.expiresAt !== null) lease.expiresAt = expiryOf(ttlSeconds);
      }
      const [{token, ...lease}] = mine;
      return resource === undefined
        ? {status: 'ok', expiresAt: lease.expiresAt}
        : {status: 'ok', lease, ...(token === null ? {} : {claimToken: token})};
    }),
    'POST /leases/transfer': written((mine, {resource, ttlSeconds, ...to}) => ({
      status: 'ok',
      ...write({
        ...{resource, ttlSeconds, holder: to.toHolder, kind: to.toKind},
        ...{rank: to.toRank, takeoverAfter: to.toTakeoverAfter}
      })
    })),
    'POST /leases/release': written((mine, {resource}) => {
      for (const lease of mine) leases.delete(lease.resource);
      return {
        status: 'released',
        ...(resource === undefined ? {released: mine.length} : {resource})
      };
    })
  };
  return {live, routes};
};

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
  const {live, routes: leaseRoutes} = leasing(leases, () => state.now());
  const all = {
    ...leaseRoutes,
    ...projectRoutes(projects),
    'GET /data': {body: {count: 0, items: []}},
    'GET /sections': {body: {items: [], total: 0}},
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
    holderOf: resource => live().get(resource)?.holder ?? '',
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

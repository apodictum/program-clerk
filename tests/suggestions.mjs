// The server's queue of suggestions, as a sweep's passes claim and settle it.

import {randomUUID} from 'node:crypto';

// A live claim yields only to its token; a lapsed one reads as pending, so a resolve takes it and a
// release answers alreadyPending.
export const suggestionRoutes = rows => {
  const shown = ({token, context, ...row}) => row;
  const withContext = row => ({...shown(row), context: row.context});
  const routes = {
    'GET /suggestions': ({url}) => {
      const p = url.searchParams;
      const all = [...rows.values()].filter(
        r => r.kind === p.get('kind') && r.status === p.get('status')
      );
      const offset = Number(p.get('offset') ?? 0);
      const page = all.slice(offset, offset + Number(p.get('limit') ?? 100));
      const expand = p.get('expand') === 'context';
      return {body: {items: page.map(expand ? withContext : shown), total: all.length}};
    },
    'POST /suggestions/claim': ({json}) => {
      const pending = [...rows.values()].filter(
        r => r.kind === json.kind && r.status === 'pending'
      );
      const taken = pending.slice(0, json.limit);
      const token = taken.length ? randomUUID() : null;
      for (const r of taken) Object.assign(r, {status: 'claimed', claimedBy: json.holder, token});
      return {
        body: {
          claimed: taken.length,
          claimToken: token,
          claimExpires:
            token && new Date(Date.now() + 1000 * (json.ttlSeconds ?? 1800)).toISOString(),
          remainingPending: pending.length - taken.length,
          items: taken.map(withContext)
        }
      };
    },
    'POST /suggestions/resolve-batch': ({json}) => {
      let accepted = 0,
        rejected = 0,
        failed = 0;
      const results = [];
      for (const {id, decision} of json.items) {
        const r = rows.get(id);
        const refusal = !r
          ? 'suggestionNotFound'
          : r.status === 'claimed'
            ? r.token === json.claimToken
              ? null
              : 'claimedByOther'
            : r.status === 'pending'
              ? null
              : 'alreadyResolved';
        if (refusal) {
          ++failed;
          results.push({id, error: {code: refusal, message: `refused: ${refusal}`}});
          continue;
        }
        const status = decision === 'accept' ? 'accepted' : 'rejected';
        Object.assign(r, {status, claimedBy: null, token: null, resolvedBy: json.resolvedBy});
        if (status === 'accepted') ++accepted;
        else ++rejected;
        results.push({id, status});
      }
      return {body: {accepted, rejected, failed, results}};
    }
  };
  for (const id of rows.keys()) {
    routes[`GET /suggestions/${id}`] = () => ({body: shown(rows.get(id))});
    routes[`POST /suggestions/${id}/reopen`] = ({json}) => {
      const r = rows.get(id);
      const refusal =
        r.status === 'claimed'
          ? json?.claimToken === r.token
            ? null
            : 'claimedByOther'
          : r.status === 'pending'
            ? 'alreadyPending'
            : null;
      if (refusal) return {status: 409, body: {code: refusal, error: `refused: ${refusal}`}};
      Object.assign(r, {status: 'pending', claimedBy: null, token: null, resolvedBy: null});
      return {body: shown(r)};
    };
  }
  return routes;
};

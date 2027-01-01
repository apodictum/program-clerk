// The server's queue of suggestions, as a sweep's passes claim and settle it.

import {randomUUID} from 'node:crypto';
import {askedOf, pageOf} from './fake-server.mjs';

// A live claim yields only to its token; a lapsed one reads as pending, so a resolve takes it and a
// release answers alreadyPending. A page holds at most `pageMax`, whatever the limit asked.
export const suggestionRoutes = (rows, {pageMax} = {}) => {
  const shown = ({token, context, ...row}) => row;
  const withContext = row => ({...shown(row), context: row.context});
  const routes = {
    'GET /suggestions': ({url}) => {
      const {kind, status, expand, ...asked} = askedOf(url);
      const all = [...rows.values()].filter(r => r.kind === kind && r.status === status);
      const {items, total} = pageOf(all, asked, pageMax);
      return {body: {items: items.map(expand === 'context' ? withContext : shown), total}};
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

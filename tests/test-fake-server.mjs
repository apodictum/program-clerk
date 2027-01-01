// The fake API's leases keep the server's rules, since a test or a stage that rests on a lease rests on them.

import test from 'tape-six';
import {fakeServer} from './helpers.mjs';

const REPO = 'repo:github.com/example/repo';
const HOUR = 3600;
const START = Date.parse('2026-12-31T09:00:00Z');

/** A server whose clock the test moves, and `ask`, a call's status and body. */
const withLeases = async body => {
  const server = await fakeServer();
  let now = START;
  server.state.now = () => now;
  const ask = async (path, json) => {
    const answer = await fetch(
      server.base + path,
      json && {method: 'POST', body: JSON.stringify(json)}
    );
    return {status: answer.status, ...(await answer.json())};
  };
  try {
    await body({
      server,
      claim: (holder, more) => ask('/leases/claim', {resource: REPO, holder, ...more}),
      ask: (name, holder, claimToken, more) =>
        ask(`/leases/${name}`, {resource: REPO, holder, claimToken, ...more}),
      list: async (query = '') => (await ask(`/leases${query}`)).items,
      later: seconds => (now += seconds * 1000)
    });
  } finally {
    await server.close();
  }
};
const refusal = ({status, code, details}) => [status, code, details?.current?.holder];

test('a lease ends at its time: another holder claims it, and its own can only claim again', async t => {
  await withLeases(async ({server, claim, ask, list, later}) => {
    const {claimToken, lease} = await claim('a', {ttlSeconds: 1200, takeoverAfter: HOUR});
    t.equal(lease.expiresAt, '2026-12-31T09:20:00.000Z');
    later(1200);
    t.equal(server.holderOf(REPO), 'a', 'to the second');
    t.equal((await ask('renew', 'a', claimToken, {ttlSeconds: 1200})).status, 'ok');
    later(1201);
    t.deepEqual([await list(), server.holderOf(REPO)], [[], '']);
    for (const name of ['renew', 'release', 'transfer'])
      t.equal((await ask(name, 'a', claimToken, {toHolder: 'b'})).code, 'leaseNotFound', name);
    t.equal((await claim('b')).status, 'claimed', 'and takes nothing over');
    t.equal((await list())[0].expiresAt, '2026-12-31T13:40:01.000Z', 'four hours by default');
  });
});

test('a lease is renewed, released, and handed over by its holder and token alone', async t => {
  await withLeases(async ({server, claim, ask}) => {
    const {claimToken} = await claim('a');
    for (const name of ['renew', 'release', 'transfer']) {
      const more = {toHolder: 'c'};
      t.deepEqual(refusal(await ask(name, 'b', claimToken, more)), [409, 'claimedByOther', 'a']);
      t.deepEqual(refusal(await ask(name, 'a', 'x', more)), [409, 'claimTokenMismatch', 'a']);
      t.deepEqual(refusal(await ask(name, 'a', undefined, more)), [409, 'claimTokenMismatch', 'a']);
    }
    t.deepEqual(refusal(await claim('a')), [409, 'claimTokenMismatch', 'a'], 'nor claimed again');
    const again = await claim('a', {claimToken, takeoverAfter: HOUR});
    t.deepEqual(
      [again.status, again.claimToken, again.lease.takeoverAfter],
      ['renewed', claimToken, HOUR],
      'a claim with it renews, on its own terms'
    );
    const handed = await ask('transfer', 'a', claimToken, {toHolder: 'c'});
    t.notEqual(handed.claimToken, claimToken);
    t.equal((await ask('release', 'c', handed.claimToken)).status, 'released');
    t.equal(server.holderOf(REPO), '');
  });
});

test('who takes a lease over: a higher rank, an equal one once it is stale, and a person', async t => {
  await withLeases(async ({claim, later}) => {
    await claim('side');
    t.deepEqual(refusal(await claim('other')), [409, 'claimedByOther', 'side'], 'an equal rank');
    const taken = await claim('cwd', {rank: 1, takeoverAfter: HOUR});
    t.deepEqual([taken.status, taken.prior.holder], ['preempted', 'side']);
    later(HOUR);
    t.equal((await claim('next', {rank: 2})).code, 'claimedByOther', 'not before it is stale');
    later(1);
    t.equal((await claim('next')).code, 'claimedByOther', 'nor by a lower rank');
    t.equal((await claim('next', {rank: 1, takeoverAfter: HOUR})).status, 'preempted');

    const person = await claim('pat', {kind: 'human'});
    t.deepEqual(
      [person.status, person.claimToken, person.lease.expiresAt],
      ['preempted', undefined, null],
      'at once, with no token, for good'
    );
    later(100 * HOUR);
    t.equal((await claim('next', {rank: 9})).code, 'claimedByOther');
    t.equal((await claim('pat')).code, 'claimedByOther', 'an agent of that name is another');
  });
});

test('a batch gets what no lease holds, under one token that renews and releases it', async t => {
  await withLeases(async ({server, claim, ask, list}) => {
    const batch = more => ({resource: undefined, resources: ['note:a.md', 'note:b.md'], ...more});
    await claim('other', {resource: 'note:b.md', rank: 0});
    const got = await claim('a', batch({ttlSeconds: 1800, rank: 5}));
    t.deepEqual(
      [got.claimed, got.held.map(({resource, holder}) => [resource, holder]), got.expiresAt],
      [['note:a.md'], [['note:b.md', 'other']], '2026-12-31T09:30:00.000Z'],
      'whatever its rank'
    );
    const whole = {resource: undefined};
    t.equal((await ask('renew', 'b', got.claimToken, whole)).code, 'claimTokenMismatch');
    t.equal((await ask('renew', 'a', got.claimToken, whole)).status, 'ok');
    t.equal((await ask('release', 'b', got.claimToken, whole)).code, 'claimTokenMismatch');
    t.equal((await ask('release', 'a', got.claimToken, whole)).released, 1);
    t.equal((await ask('release', 'a', got.claimToken, whole)).code, 'leaseNotFound');
    t.deepEqual(
      (await list('?prefix=note:')).map(({resource}) => resource),
      ['note:b.md']
    );
    const none = await claim('a', batch({resources: ['note:b.md']}));
    t.deepEqual([none.claimToken, none.claimed, none.expiresAt], [null, [], null]);
    t.equal(server.holderOf('note:b.md'), 'other');
  });
});

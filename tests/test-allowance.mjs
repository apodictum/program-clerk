// A bulk pass reads the account's allowance from the status answer, and stops at its live reserve.

import test from 'tape-six';
import {allowanceOf, lowLine} from '../plugins/program-clerk/scripts/lib/allowance.mjs';

const bucket = available => ({available, capacity: 180000, perDay: 60000});

test('no allowance, from an account with none or a server that names none, is null', t => {
  t.equal(allowanceOf(null), null);
  t.equal(allowanceOf({ok: true}), null);
  t.equal(allowanceOf({ok: true, allowance: null}), null);
});

test('a bucket at or under its live reserve is low; one above it, or not read yet, is not', t => {
  const at = allowanceOf({allowance: {liveReserve: 0.25, requests: bucket(45000), writes: null}});
  t.deepEqual(at.low, ['requests']);
  t.deepEqual(at.requests, bucket(45000), 'the levels come with it');
  const above = allowanceOf({
    allowance: {liveReserve: 0.25, requests: bucket(45001), writes: bucket(0)}
  });
  t.deepEqual(above.low, ['writes']);
});

test('the line names what is left of each low bucket and the share kept for live work', t => {
  const allowance = allowanceOf({
    allowance: {liveReserve: 0.25, requests: bucket(40000), writes: bucket(2000)}
  });
  t.equal(
    lowLine(allowance),
    'requests 40,000 of 180,000 left, writes 2,000 of 180,000 left, at or under the 25% this account keeps for live work'
  );
});

// An account's day allowance is for live work first: a bulk pass reads the level before it starts
// work, and leaves each bucket's live reserve, a share the server sets, to the sessions at work.

const KINDS = ['requests', 'writes'];

/**
 * The allowance in `GET /system/status`'s answer, with `low` naming each bucket at or under its live
 * reserve; null for an account with none, or a server that names none. A bucket whose level the
 * server doesn't know yet is never low.
 */
export const allowanceOf = status => {
  const allowance = status?.allowance;
  if (!allowance) return null;
  const low = KINDS.filter(kind => {
    const bucket = allowance[kind];
    return bucket != null && bucket.available <= allowance.liveReserve * bucket.capacity;
  });
  return {...allowance, low};
};

const count = n => n.toLocaleString('en-US');

/** What is left of each low bucket, and the share kept for live work, in one line. */
export const lowLine = allowance => {
  const left = allowance.low.map(
    kind => `${kind} ${count(allowance[kind].available)} of ${count(allowance[kind].capacity)} left`
  );
  const share = Math.round(allowance.liveReserve * 100);
  return `${left.join(', ')}, at or under the ${share}% this account keeps for live work`;
};

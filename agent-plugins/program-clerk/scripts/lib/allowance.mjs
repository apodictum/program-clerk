// An account's day allowance is for live work first: a bulk pass reads the level before it starts
// work, and leaves each bucket's live reserve, a share the server sets, to the sessions at work.

const KINDS = ['requests', 'writes'];

// `low` names each bucket at or under its live reserve; one whose level the server doesn't know yet
// is never low. Null for an account with no allowance.
export const allowanceOf = status => {
  const allowance = status?.allowance;
  if (!allowance) return null;
  const low = KINDS.filter(kind => {
    const bucket = allowance[kind];
    return bucket != null && bucket.available <= allowance.liveReserve * bucket.capacity;
  });
  return {...allowance, low};
};

/** How many calls that write a bulk pass can make and leave each live reserve whole. */
export const roomOf = allowance =>
  allowance === null
    ? Infinity
    : Math.min(
        ...KINDS.map(kind => {
          const bucket = allowance[kind];
          if (bucket == null) return Infinity;
          return Math.max(
            0,
            Math.floor(bucket.available - allowance.liveReserve * bucket.capacity)
          );
        })
      );

const count = n => n.toLocaleString('en-US');

export const lowLine = allowance => {
  const left = allowance.low.map(
    kind => `${kind} ${count(allowance[kind].available)} of ${count(allowance[kind].capacity)} left`
  );
  const share = Math.round(allowance.liveReserve * 100);
  return `${left.join(', ')}, at or under the ${share}% this account keeps for live work`;
};

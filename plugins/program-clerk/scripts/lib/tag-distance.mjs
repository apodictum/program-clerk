// `/tags` orders by `recordCount`, so the canonical a candidate most likely duplicates, itself
// rarely used, is the first cut: the whole prefix window is fetched and ranked here, and `total`
// says when it no longer fits the server's `limit` of 100. One window a word, since no prefix
// reaches `build-vs-buy` from `adopt-vs-build`.
export const NEIGHBOR_WINDOW = 100;
export const NEIGHBOR_KEEP = 10;
// A 2-character prefix is a bucket, not a neighbourhood.
const PREFIX = 3;

const round = x => Number(x.toFixed(2));

/** The edits that make `b` of `a`, or `Infinity` when they are more than `max`. */
export const editDistance = (a, b, max = Infinity) => {
  if (Math.abs(a.length - b.length) > max) return Infinity;
  let same = 0;
  while (same < a.length && a[same] === b[same]) ++same;
  const [from, to] = [a.slice(same), b.slice(same)];
  let prev = Array.from({length: to.length + 1}, (_, i) => i);
  for (let i = 1; i <= from.length; ++i) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= to.length; ++j) {
      const swap = from[i - 1] === to[j - 1] ? 0 : 1;
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + swap);
      least = Math.min(least, row[j]);
    }
    if (least > max) return Infinity;
    prev = row;
  }
  return prev[to.length] > max ? Infinity : prev[to.length];
};

const tokens = tag => tag.split('-').filter(Boolean);

/** The candidate's own prefix, plus one per token long enough to be a word, deduplicated. */
export const neighborPrefixes = tag => {
  const prefixes = new Set([tag.slice(0, PREFIX)]);
  for (const token of tokens(tag)) if (token.length >= PREFIX) prefixes.add(token.slice(0, PREFIX));
  return [...prefixes];
};

/** Jaccard distance on the token multisets: 0 for a reordering, 1 when no token is shared. */
export const tokenDistance = (a, b) => {
  const left = new Map();
  for (const token of tokens(a)) left.set(token, (left.get(token) ?? 0) + 1);
  let shared = 0,
    size = 0;
  for (const token of tokens(b)) {
    ++size;
    const n = left.get(token) ?? 0;
    if (n > 0) {
      ++shared;
      left.set(token, n - 1);
    }
  }
  for (const n of left.values()) size += n;
  return size ? 1 - shared / size : 0;
};

// Edit distance is normalized by the longer string: a raw count buries the suffix and compound
// families duplicate detection looks for (`config` to `configuration` is 7 edits).
const nearness = entry => Math.min(entry.distance, entry.tokenDistance);

export const nearestTags = (tag, tags) =>
  tags
    .map(entry => {
      const edits = editDistance(tag, entry.tag);
      return {
        ...entry,
        edits,
        distance: round(edits / Math.max(tag.length, entry.tag.length)),
        tokenDistance: round(tokenDistance(tag, entry.tag))
      };
    })
    .sort(
      (x, y) =>
        nearness(x) - nearness(y) || y.recordCount - x.recordCount || (x.tag < y.tag ? -1 : 1)
    )
    .slice(0, NEIGHBOR_KEEP);

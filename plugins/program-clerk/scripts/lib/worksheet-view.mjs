// Every body is printed whole, in pages: an agent's own slicing cuts the rest, and an appended
// note's added chunks come last, so a head-cut view misses exactly its newest entries.

/** The most characters one page prints, under the Bash tool's output limit. */
export const PAGE_CHARS = 24000;

const toWhat = item => {
  if (item.read === 'delta') return `${item.delta?.addedChunks?.length ?? 0} added chunks`;
  if (item.read === 'folder-delta') return `${item.changedPieces?.length ?? 0} changed pieces`;
  if (item.read === 'outline') return `${item.outline?.headings?.length ?? 0} headings`;
  return `${item.body?.length ?? 0} characters of body`;
};

export const renderIndex = worksheet =>
  (worksheet.items ?? [])
    .map(
      (item, i) =>
        `${i + 1}. ${item.filePath} · read: ${item.read}${item.reason ? ` · reason: ${item.reason}` : ''} · ${toWhat(item)}`
    )
    .join('\n');

// The server confirms only a summary derived from the body as it stands, and a summary past its
// bound fails the lint.
export const holdsRefusal = item => {
  const agent = item.currentAgent;
  if (!agent) return 'it has no currentAgent (only --stale and --refresh items have one)';
  if (typeof agent.summary !== 'string' || !agent.summary.trim()) {
    return 'it has no summary to confirm';
  }
  if (item.reason === 'oversized') return 'its summary is past its bound';
  if (item.read === 'outline') return 'it was read as an outline, never whole';
  // A folder's summary is confirmed by writing it again with the folder's hash.
  if (!item.folder && agent.derived_from_hash !== item.bodyHash) {
    return 'its summary was derived from an older body';
  }
  return null;
};

const section = (heading, text) => `--- ${heading} ---\n${text}`;

export const renderItem = (item, n, total) => {
  const out = [
    `item ${n} of ${total}: ${item.filePath}`,
    `title: ${item.title ?? ''}`,
    `type: ${item.type ?? ''} · read: ${item.read}${item.reason ? ` · reason: ${item.reason}` : ''}`,
    `existingTags: ${JSON.stringify(item.existingTags ?? [])}`
  ];
  const agent = item.currentAgent;
  if (agent) {
    const refusal = holdsRefusal(item);
    out.push(
      refusal
        ? `summaryHolds: no, ${refusal}; write the summary as the enrichment`
        : 'summaryHolds: yes, when the summary still holds'
    );
    const {summary, derived_from_hash: _hash, derived_at: _at, ...rest} = agent;
    out.push(section('current summary', summary ?? '(none)'));
    out.push(section('current agent fields', JSON.stringify(rest)));
  }
  out.push(section('bodyWikilinks', JSON.stringify(item.bodyWikilinks ?? [])));
  if (item.relatedCandidates?.length)
    out.push(section('relatedCandidates', JSON.stringify(item.relatedCandidates)));

  if (item.read === 'delta') {
    const {addedChunks: chunks = [], ...counts} = item.delta ?? {};
    out.push(section('delta', JSON.stringify(counts)));
    chunks.forEach((chunk, i) =>
      out.push(
        section(`added chunk ${i + 1} of ${chunks.length} (index ${chunk.index})`, chunk.text)
      )
    );
  } else if (item.read === 'folder-delta') {
    const pieces = item.changedPieces ?? [];
    pieces.forEach((piece, i) =>
      out.push(
        section(
          `changed piece ${i + 1} of ${pieces.length}: ${piece.filePath} (${piece.updated})`,
          piece.body ?? ''
        )
      )
    );
  } else if (item.read === 'outline') {
    const {bodyBytes: bytes, headings = []} = item.outline ?? {};
    out.push(section(`outline of ${bytes} bytes`, headings.join('\n')));
  } else {
    out.push(section(`body, ${item.body?.length ?? 0} characters`, item.body ?? ''));
  }
  out.push(`--- end of item ${n} ---`);
  return out.join('\n');
};

// Returns the page printed, null for the index.
export const showWorksheet = ({path, items, item, from, index, render}, out) => {
  if (item === null) {
    out(index());
    out(`--- ${items.length} items; read each with show --worksheet=${path} --item=N ---`);
    return null;
  }
  if (!Number.isInteger(item) || item < 1 || item > items.length) {
    throw new TypeError(`--item must be 1..${items.length}`);
  }
  if (!Number.isInteger(from) || from < 0) throw new TypeError('--from must be a whole number');
  const {page, next, total} = pageOf(render(items[item - 1], item, items.length), from);
  out(page);
  if (next !== null) {
    out(
      `--- continued: show --worksheet=${path} --item=${item} --from=${next} (${next} of ${total} characters shown) ---`
    );
  }
  return page;
};

/** The first character of a text `length` long that no `[from, end)` range covers, or null. */
export const unshownFrom = (length, ranges) => {
  let reached = 0;
  for (const [from, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (from > reached) break;
    reached = Math.max(reached, end);
  }
  return reached < length ? reached : null;
};

const isHighSurrogate = code => code >= 0xd800 && code <= 0xdbff;

// Ends at the last line break inside `size` characters, or, for a longer line, at `size`, never
// inside a surrogate pair. `next` is null after the last page.
export const pageOf = (text, from = 0, size = PAGE_CHARS) => {
  if (from + size >= text.length) return {page: text.slice(from), next: null, total: text.length};
  const lineEnd = text.lastIndexOf('\n', from + size - 1);
  let end = lineEnd >= from ? lineEnd + 1 : from + size;
  if (end === from + size && isHighSurrogate(text.charCodeAt(end - 1))) --end;
  return {page: text.slice(from, end), next: end, total: text.length};
};

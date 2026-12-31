// Every body is printed whole, in pages: an agent's own slicing cuts the rest, and an appended
// note's added chunks come last, so a head-cut view misses exactly its newest entries.

import {callerOf} from './harness.mjs';

/** The most characters one page prints, under the Bash tool's output limit. */
export const PAGE_CHARS = 24000;

/**
 * What bounds a page where this runs, as `pagesOf` takes it: a size, and the bytes a line break counts for,
 * 0 for a size in characters. A terminal writes two.
 */
export const pageLimitOf = env => {
  const {pageBytes, breakBytes = 2} = callerOf([], env);
  return pageBytes ? [pageBytes, breakBytes] : [PAGE_CHARS, 0];
};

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

export const section = (heading, text) => `--- ${heading} ---\n${text}`;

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

const isHighSurrogate = code => code >= 0xd800 && code <= 0xdbff;

const lengthOf = (text, breakBytes) =>
  breakBytes
    ? Buffer.byteLength(text) + (breakBytes - 1) * (text.match(/\n/g)?.length ?? 0)
    : text.length;

/** Whether the agent that runs this is shown all of a printed `text`. */
export const isShownWhole = (text, env) => {
  const [size, breakBytes] = pageLimitOf(env);
  return lengthOf(text, breakBytes) <= size;
};

// Where `size` is full, never inside a surrogate pair.
const fullAt = (text, from, size, breakBytes) => {
  if (!breakBytes) {
    const end = Math.min(from + size, text.length);
    return end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) ? end - 1 : end;
  }
  let end = from;
  // By code point, with no string made: a worksheet can hold millions.
  for (let left = size; end < text.length;) {
    const code = text.codePointAt(end);
    if (code === 10) left -= breakBytes;
    else left -= code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (left < 0) break;
    end += code > 0xffff ? 2 : 1;
  }
  return end;
};

// Ends at the last line break inside `size`, or, for a longer line, where it is full. `next` is null
// after the last page.
export const pageOf = (text, from = 0, size = PAGE_CHARS, breakBytes = 0) => {
  const full = fullAt(text, from, size, breakBytes);
  if (full === text.length) return {page: text.slice(from), next: null};
  const lineEnd = text.lastIndexOf('\n', full - 1);
  const end = lineEnd >= from ? lineEnd + 1 : full;
  return {page: text.slice(from, end), next: end};
};

// An agent reads several short items in one call, so they share a page. A text longer than what is
// left of a page starts its own.
/** The pages of `texts`, each a list of `{n, from, end}`, the part it holds of `texts[n]`. */
export const pagesOf = (texts, size = PAGE_CHARS, breakBytes = 0) => {
  const pages = [];
  let room = 0;
  texts.forEach((text, n) => {
    // with the line break that joins it to the one before
    const joined = lengthOf(`\n${text}`, breakBytes);
    if (joined <= room) {
      pages.at(-1).push({n, from: 0, end: text.length});
      room -= joined;
      return;
    }
    for (let from = 0; from !== null;) {
      const {page, next} = pageOf(text, from, size, breakBytes);
      pages.push([{n, from, end: from + page.length}]);
      room = size - lengthOf(page, breakBytes);
      from = next;
    }
  });
  return pages;
};

/** Prints page `page` of `texts`, the worksheet's list of items and then each item. */
export const showPage = ({path, texts, page, env}, out) => {
  const pages = pagesOf(texts, ...pageLimitOf(env));
  if (!Number.isInteger(page) || page < 1 || page > pages.length) {
    throw new TypeError(`--page must be 1..${pages.length}`);
  }
  for (const {n, from, end} of pages[page - 1]) {
    if (from > 0) out(`--- ${n ? `item ${n}` : 'the list'}, continued ---`);
    out(texts[n].slice(from, end));
  }
  out(
    page < pages.length
      ? `--- page ${page} of ${pages.length}; the next, in a call of its own: show --worksheet=${path} --page=${page + 1} ---`
      : `--- page ${page} of ${pages.length}, the last ---`
  );
};

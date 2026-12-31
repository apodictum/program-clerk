# Compact

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder,
three levels above this file's folder, before you run a command or open a path that holds it.

Some folders gather pieces that no longer earn their place one by one but still carry value as
compressed history: a folder of session logs is the usual case. A compaction reads a folder's oldest
pieces, distills them into one summary note, and moves the originals to `<folder>/archive/<YYYY>/`,
by each piece's own year.

In a sweep, this pass is run by the agent that runs the sweep, never by a pass's agent. A sweep's
plan lists the candidate folders in its entry's `candidates`: run the steps below once for each,
with its `folderPath` as the folder. `/sweep compact` runs this pass alone.

## Candidates

The server's compaction scan files a `compactionCandidate` suggestion for each folder whose cold
pieces, those past their type's hot window, pass a count threshold; `execute` runs the scan again
for its folder.

The driver declines a candidate whose folder the data model keeps, such as a project's `learnings`,
`design`, or `research`, and names it under `declined`. To decline another, when the folder's count
is meant to be high, reject it with `resolve_suggestions_batch` and one item,
`{id, decision: "reject"}`, the `id` its entry in `candidates` gives. It answers 200 either way, so
read its `failed` count.

## Steps

You write the summary; the harness does the rest.

1. **Plan.** Select and lease the pieces, and write the plan:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/compact.mjs" plan <folder>
   ```

   The selection, by option, of the pieces nobody edited lately, 180 days for most types:
   - none: the oldest half;
   - `--keep=<n>`: all but the newest `<n>`;
   - `--before=<YYYY-MM-DD>`: every piece created before that date.

   When in doubt, keep more: a later pass beats compacting too much. A pass takes 20 pieces at most,
   and the plan's `truncatedToCap` says when that cut the selection. `--holder=<holder>` names the
   lease's holder; leave it out, and the script names one. The script keeps the plan in the
   session's working folder, named by the folder, and prints the plan's path and the summary file's.

   Read the plan's `about`, the folder's own note on itself. When it says not to compact the folder,
   release the plan, as below, and reject the candidate.

2. **Write the summary** by Summary quality below, as Markdown, to the summary file `plan` printed.

3. **Execute:**

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/compact.mjs" execute <folder> --related="[[<note-a>]],[[<note-b>]]"
   ```

   `execute` finds the folder's plan and summary file by itself. `--related` names one or two
   current notes the summary relates to; leave it out when none fits. With `--dry-run`, `execute`
   prints the summary note's path and every move it would make, and writes nothing.

A plan you abandon gives its lease back with
`node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/compact.mjs" release <folder>`; otherwise the lease
lapses after an hour.

### What the plan holds

`suggestedGroups` are periods of about five to ten pieces a section. `inboundBacklinks` lists the
links that will break, and `summaryPath` is the summary note's path in the account.

### Leases

`plan` leases the selected pieces for an hour, all or nothing: when another pass holds one, it exits
3, names each held piece with its holder and expiry, and keeps nothing. Leave the folder for the
next run. It also exits 3 when the selection is empty, as when each piece was edited lately.

### What `execute` reports

Every move as `from → to`, the links now broken in `inboundLinksNowBroken`, and the `rescan`. Carry
the itemized moves into the sweep's summary as they stand, never as a count.

`execute` exits 0 when all went well, 1 when some moves failed (listed in the report's `failures`)
or the plan or summary file could not be read, and 3 when it refused before any write; the lease
stays then. Fix a summary under 100 characters and run it again; when another summary is at the
plan's path, release the plan and plan again. Run it in a call of its own: a non-zero exit cancels
the calls made beside it.

## Summary quality

Write one section for each suggested group. Distill each group's pieces into a cohesive paragraph or
tight bullets. Surface:

- **what was done, decided, or discovered**;
- the cross-references that still matter, linked to _current_ notes, never archived ones;
- **concrete identifiers**, such as dates, commit hashes, names, and numbers: the hooks a later
  search recalls the pieces by;
- unresolved surprises, often the most valuable trace in a noisy log.

Drop conversation paraphrase, progress narration, and context available elsewhere. The bar: a reader
six months out learns each archived piece's _outcome_ without opening it.

## Links into archived pieces

A wikilink to an archived piece breaks at the next reindex, and the plan's `inboundBacklinks` lists
which. Leave them broken unless the person asked you to rewrite them.

## What to leave alone

`plan` exits 3 for a folder that the data model keeps, since its notes retire by a rule of their own
or never, and for `topics/`, where every note stands alone. Go around neither. Skip folders too
small to bother with. Never compact to delete: a compaction moves its pieces and deletes nothing.

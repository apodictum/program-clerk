# Enrich

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder,
three levels above this file's folder, before you run a command or open a path that holds it.

This pass writes a namespaced `agent:` block into each note's frontmatter: a summary of one or two
sentences, three to five key concepts, proposed tags and related notes, edge types for the body's
wikilinks, and a complexity label.

A pass runs in one mode:

| Mode                   | Notes                                                                                       | `prepare` options                                        |
| ---------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `backfill`             | Notes with no summary block.                                                                | none; `--type=<type>` narrows to one type                |
| `stale`                | Summaries that no longer match: the `agentEnrichmentStale` queue, the lint's stale folders. | `--stale`; `--full-threshold=<fraction>`, 0.4 by default |
| `refresh`              | The notes listed, as given, each with its summary and its whole body.                       | `--refresh --records=<file>`                             |
| `refresh` with outline | Summaries past their size bound, restated from the note's headings in place of its body.    | `--refresh --outline --records=<file>`                   |

The worksheet's `mode` names `backfill` as `missing`. `--records=<file>` names the notes, one path
or record id a line. It is how a sweep hands each agent its shard, and it narrows `backfill` and
`stale` to those notes. `--limit=<limit>` caps a worklist at 1 to 200 notes, 30 when left out; a
records file without `--limit` is taken whole, up to 200 notes.

## Which notes take a block

The server decides, and `prepare` takes its worklist from there. Never build the list yourself.

## Steps

You write the enrichment; the harness does the rest.

1. **Prepare.** Lease a batch and write its worksheet:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/enrich.mjs" prepare <mode options> --holder=<holder> --records=<file>
   ```

   Use `--limit=<limit>` in place of `--records` when you have no list. A sweep's agent takes the
   mode, the holder, and the records file or the limit from its prompt. Run alone, leave out
   `--holder`, and the script names one, and write a records list of your own in the folder step 3
   names. The script prints the worksheet's path and its counts.

2. **Read** every page, through the harness:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/enrich.mjs" show --worksheet=<worksheet>
   node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/enrich.mjs" show --worksheet=<worksheet> --page=<p>
   ```

   The first prints a line per item, then as many whole items as fit one page. Each page names the
   next. Run each `show` as a call of its own, with no loop, pipe, or redirect: two pages pass the
   Bash tool's output limit, and their output comes back cut.

3. **Judge.** Write the enrichments map as JSON to a file in a folder of your own (in a sweep, the
   `scratch` folder your prompt names; run alone, one you make with `mktemp -d`), starting from the
   worksheet's `enrichmentsTemplate`, keyed by each item's `filePath` as the worksheet gives it.
   `null` skips a note, as does a note the map leaves out. In a sweep, a note you skip goes to no
   later pass, and the sweep's report lists it as skipped.

4. **Apply:**

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/enrich.mjs" apply --worksheet=<worksheet> --enrichments=<file>
   ```

   Run alone, the script removes the file once it has served, and the folder `mktemp -d` made when
   nothing else is in it, so remove nothing yourself; in a sweep, the driver removes it. With
   `--dry-run`, `apply` lists what it would write and confirm, and writes nothing.

A pass that stops before `apply` gives its notes back with
`node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/enrich.mjs" release --worksheet=<worksheet>`.

The enrichments map:

```json
{
  "topics/retry-budgets.md": {
    "summary": "...",
    "key_concepts": ["retry-budget", "backoff"],
    "tags_suggested": ["reliability"],
    "related_proposed": ["[[circuit-breakers]]"],
    "edge_classifications": {"[[backoff]]": "derived-from"},
    "complexity": "prose"
  },
  "projects/demo/decisions.md": {"summaryHolds": true},
  "topics/draft.md": null
}
```

`{"summaryHolds": true}` answers only an item whose summary was derived from the body it carries (a
`possiblyStale` item, a `refresh` item whose body has not moved since, or a folder item), and never
one past its bound. `show` prints `summaryHolds: yes` or `no` on each item with `currentAgent`, and
`apply` refuses the answer on a `no` item before any write: write the summary as the enrichment
there. It also refuses it on an item with a page `show` has not printed, and names that page. The
sections below say when.

### Leases

`prepare` leases its notes. One another pass holds is listed under `unclaimed` and left out of
`items`. A refused enrichments file (exit 3) keeps the lease, so fix the file and apply again.

### What the worksheet holds

Each item carries the note's `body` (or a `delta`, below), `title`, `type`, `existingTags`,
`existingRelated`, `bodyWikilinks` (the links in the body, the exact keys `edge_classifications` may
use), and `relatedCandidates` (embedding neighbors at a cosine distance of 0.30 or less, minus links
the note already has). In `stale` and `refresh` modes it also carries `currentAgent`, the block to
revise instead of recreating. The worksheet's header carries the whole tag taxonomy (`taxonomy`),
the coverage counts, and `needsABody`, the notes whose body is empty, which the harness leaves out.

### Read every item whole

Read every page that holds an item before you judge it, and never through a cut of your own: on an
appended note a cut misses exactly the newest entries, and the summary goes out stamped current all
the same.

## Kinds of item

An item's `read` says what it carries.

### Full items (`read: "full"`)

The item carries the whole `body`: every `backfill` item, every `refresh` item without an outline,
and a `stale` item with no baseline to compare against or with a change past the threshold. A body
past 120,000 characters, five pages of `show`, comes as an outline instead, in every mode.

### Delta items (`read: "delta"`, `stale` only)

When the server has an enrichment baseline for a note and its body changed by at most the threshold
since, the item carries `delta` in place of `body`: `addedChunks` (the text of every chunk not there
at the last enrichment, each prefixed with its heading path), the count and bytes of removed chunks,
and `changedFraction`. Judge a delta item as a revision of `currentAgent`:

- Keep the summary when the added chunks are more entries of the kind it already describes, the
  usual case for a rolling note. Revise it only when the added text opens a subject or a section it
  doesn't cover, or moves the span it states, and drop a "newest" clause an older summary still
  carries (see `summary` in the field guide). The note's own title, type, and `existingTags` say
  what it is. Without `reason: "possiblyStale"`, the summary was derived from an older body, which
  the server refuses to confirm: keep it by writing it as the enrichment, with `currentAgent`'s
  fields.
- **An item with `reason: "possiblyStale"` is restated or confirmed.** Its hash reads current, but
  its summary stood through many writes, and its delta holds everything added since that summary was
  written. Write the summary to cover what the delta adds, or, when it still describes the note as
  it stands, answer `{"summaryHolds": true}` in place of an enrichment, and `apply` confirms it for
  the body you read. A summary returned word for word as a new enrichment keeps the note on the
  stale queue; never reword an accurate summary only to clear the flag. Before either answer, check
  each dated or positional claim of the summary (the span's end, a "next", what heads an order, what
  is open) against the newest added text, which on an appended note is the end of the last chunk.
  Write a revision from what you read. Never patch the old summary by substituting into its text:
  that keeps every claim the substitution doesn't touch.
- Keep `currentAgent.related_proposed`. A delta item carries no `relatedCandidates`.
- Take `tags_suggested` and `edge_classifications` from the added text only. `bodyWikilinks` still
  lists every link in the whole body, so `apply` checks the keys as before.
- Removed chunks come as a count, never as text. When `removedBytes` is large next to `addedBytes`,
  or the added text contradicts the summary, answer `null` for the note: the sweep lists it as
  skipped, for a full read with `--full-threshold=0`.

A `stale` item with `reason: "oversized"`, read in full or as a delta, carries a summary past its
bound. Restate it as an outline item says, and never answer `summaryHolds` for it.

### Refresh items (`refresh`)

`refresh` takes the listed notes as given, with no queue filtering them, each item with
`currentAgent` and the whole body (`read: "full"`). Judge it as a stale item read in full: write the
summary from the note as it stands, covering its newest entries, and drop a "newest", "next", or
"open" claim the body no longer supports. When the summary still holds, answer
`{"summaryHolds": true}` where `show` says `summaryHolds: yes`, and write it as the enrichment where
it says `no`.

### Outline items (`read: "outline"`)

`refresh` with `--outline` serves the summaries past their size bound, and a body past 120,000
characters arrives the same way in any mode, so a shard's notes fit one agent's reading. An item
carries `outline` in place of the body: `bodyBytes`, and the headings to level 2, each cut to 160
characters. Restate `currentAgent.summary`, or write the first one, in the rolling form under the
bound, from the outline: what the note holds and its span, never a clause per entry. Never answer
`summaryHolds` for one, since the note was never read whole.

### Folder items (`folder` set)

A note kept as an atomized folder carries its summary on the folder's `_about.md`, judged against
the note the folder composes, so a new piece makes it stale. `prepare` adds a folder without a
summary to the `backfill` worklist (`--type=meta` narrows to folders), and a stale one to `stale`.
Its item is the `_about.md` record with `folder` (the composed note's path), `pieces`, and
`folderHash`. It reads one of two ways:

- The composed note whole: `read: "full"`, with `body`.
- When stale with a summary, the pieces written since that summary, when they come to at most the
  threshold of the note: `read: "folder-delta"`, with `changedPieces`, each with its path, title,
  and body.

Summarize the folder's note as a whole, in the rolling form a decisions or learnings note takes:
what it holds and its span. Judge a folder delta as a delta item: a revision of `currentAgent` for
what the new pieces add, or `{"summaryHolds": true}`. A folder item has no `relatedCandidates`.

## What `apply` checks and writes

`apply` refuses the whole file before any write (exit 3) on a path not in the worksheet, a summary
under 10 characters, an empty `key_concepts`, a bad `complexity`, an `edge_classifications` key that
is not one of the item's `bodyWikilinks`, an edge type outside the eight below, or a `summaryHolds`
on an item `show` marks `summaryHolds: no` or has not printed every page of.

`apply` exits 0 when all went well, 1 when some writes failed (listed in the report's `failures`),
and 3 when it refused the file before any write. Run it in a call of its own: a non-zero exit
cancels the calls made beside it.

## The `agent:` block

```yaml
agent:
  derived_at: 2026-04-30T22:00:00Z # stamped by the server
  derived_from_hash: '<body hash>' # stamped by the server from "auto"
  summary: "<one or two sentences: the note's core claim and scope>"
  key_concepts: [concept-1, concept-2, concept-3]
  tags_suggested: [proposed-tag] # candidates for the top-level tags:
  related_proposed: ['[[other-note]]'] # candidates for the top-level related:
  edge_classifications: # body wikilinks to edge types
    '[[some-note]]': derived-from
  complexity: prose # prose | code-heavy | tabular | mixed | hub | log-entry
```

## Field guide

- **`summary`**: one or two sentences, about 40 to 80 words. Lead with the note's core claim or
  scope, and don't restate the title. **Name both the concrete thing and the abstract pattern,** in
  one sentence: a summary that abstracts away the concrete name (an error's text, a function, a
  product) loses the searches that use that name. **A rolling note** (a queue, a decision log, an
  archive, or a learnings, stack, or feedback note) gets a summary of what it holds and its span
  ("the decision log of the billing service, January to June: storage, sync, and pricing"), never
  its newest entry. A "Newest: …" clause goes stale at the next append and puts the note back on the
  stale queue by construction; recency is what session logs and `summaryStale` carry. Any summary
  stays under 3,000 characters: the `lint` tool counts a longer one under `oversizedSummaries`, and
  the server refuses a new one.
- **`key_concepts`**: three to five lowercase, hyphen-separated noun phrases the note hangs on. They
  are retrieval anchors and need not be taxonomy tags.
- **`tags_suggested`**: only tags in the worksheet's `taxonomy`, or a new one clearly worth adding.
  Skip when uncertain: a tag outside the taxonomy becomes a `newTag` item for the `tags` pass, and a
  loose proposal is only a typo for it to reject.
- **`related_proposed`**: judge each entry of the item's `relatedCandidates`, and propose only real
  semantic kin. Leave out an ambiguous one.
- **`edge_classifications`**: classify only the item's `bodyWikilinks`, and only where the sentence
  around the link states the relation. The value is one of eight: `cites`, `supersedes`, `revises`,
  `derived-from`, `basis-for`, `applies-to`, `contradicts`, or `related-to`. The type table in
  `edges.md`, beside this file, says when to pick each. Forward derivation ("promoted to
  [[target]]", "generalized to [[target]]") is `basis-for`, an alias stored as `derived-from` with
  the edge reversed. `extends` is not a type: "extends [[X]]", adding to X without replacing it, is
  `revises`, and "builds on" or "based on" is `derived-from`. Classify nothing the text doesn't
  state. `apply` refuses any other value.
- **`complexity`**: `prose`, `code-heavy`, `tabular`, `mixed`, `hub` (a note that is mostly
  wikilinks), or `log-entry`.

**Empty bodies are reported, never enriched.** The harness leaves them out and lists them under
`needsABody`. Whether to write content or leave the note empty is the person's call.

## Report

When you run the pass yourself, report it in this form:

```text
Enriched <n> notes: <new> new, <stale> refreshed (<delta> from a delta), <skipped> skipped,
  needs a body: <paths>, errors: <count>
<remaining> still without a summary: run /sweep enrich for the next batch.
```

The written, confirmed, skipped, `needsABody`, and `failures` figures come from the apply report;
`remaining` comes from the `lint` tool's `coverage.enrichment.unenriched`.

## Sub-agent prompt

A sweep dispatches this pass to `program-clerk:sweep` agents, one Agent call for each agent of the
plan's entry. Fill `<mode>` with the agent's `mode`, written `refresh with outline` when it has
`outline: true`; `<holder>` with its `holder`; `<scratch>` with its `scratch`; and `<count>` with
its `records` or its `limit`. Keep `--records=<recordsFile>` when the agent has a `recordsFile`, and
put `--limit=<limit>` in its place when it has a `limit` instead.

```text
subagent_type: program-clerk:sweep
description: Enrich <count> notes, mode <mode>
prompt: |
  Follow ${CLAUDE_PLUGIN_ROOT}/skills/sweep/references/enrich.md. Run its steps in mode <mode>:
  prepare with that mode's options, --holder=<holder>, and --records=<recordsFile>. Keep the
  worksheet where the script puts it. Read every page with show, each in a call of its own, with no
  loop, pipe, or redirect. Write the enrichment for every item by the field guide, whose
  rules bind you, and judge each kind of item as its section says. Answer null only for a note
  you can't judge. Write the enrichments file in <scratch>, and remove no file or folder. Apply.
  Return the apply report and at most five lines on skips and failures.
```

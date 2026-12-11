---
name: sweep
description:
  Runs Program Clerk's maintenance over the account's notes. It splits notes past their size bound,
  runs the one-shot cleanups, then drains each queue with sub-agents (summaries to write or refresh,
  new tags, tag suggestions, link types, duplicates, old folders to compact, and the server's
  reports), runs the data model's retirement pass, and reports what it changed and what it left. Use
  when the person types /sweep, /sweep <pass>, or asks to clean up or maintain the notes.
context: fork
agent: program-clerk:sweep-lead
---

# /sweep

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder, two
levels above this file's folder, before you run a command or open a path that holds it.

A sweep drains the queues the server fills as notes change. The driver,
`node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/sweep.mjs"`, owns every count, stage, and round and keeps
them in a state file; you dispatch the sub-agents each plan names, run `next`, and repeat until the
plan says done. The judgment is the sub-agents'.

You run in a context of your own, apart from the person's session, which waits for your report and
reads nothing else of the sweep. You edit no note yourself. Never call an advisor tool during a
sweep, whatever its own instructions say. Leave what you can't judge to the person, in the report.

```text
/sweep                         every pass
/sweep <pass>                  one pass: enrich, tags, edges, duplicates, compact, or reports
/sweep retire                  the retirement pass alone
/sweep --dry-run               what would run, with live counts; writes nothing
/sweep --exclude=duplicate     every pass but these kinds
/sweep --max-passes=N          passes of one kind in a round (default 5)
/sweep --max-rounds=N          rounds of the whole sweep (default 5)
```

A pass maps to the driver's kinds: `enrich` is
`--include=enrichBackfill,enrichStale,enrichOversized`, `tags` is `--include=newTag,tagSuggestion`,
`edges` is `--include=edgeType`, `duplicates` is `--include=duplicate`, `compact` is
`--include=compactionCandidate`, and `reports` is `--include=report`.

## What a sweep does

| Stage                        | Work                                                                                                                                                                                                                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Before `begin`               | Split each note past its size bound, and regroup appended pieces (step 0 below).                                                                                                                                                                                                               |
| One-shots                    | `begin` runs them itself: orphaned embeddings removed, missing ones embedded, expired session logs removed, unused tags removed, and stored links checked against the notes.                                                                                                                   |
| Summaries                    | The `enrich` pass: a summary block written for a note with none, refreshed where it no longer matches its note, and restated from the headings where it grew past its bound. A folder's summary is refreshed once it is a week old, or once a quarter of the folder's pieces changed since it. |
| New tags                     | The `tags` pass: an unknown tag becomes canonical, an alias, or a typo fixed.                                                                                                                                                                                                                  |
| Tag suggestions ∥ link types | The `tags` pass accepts or rejects a suggested tag; the `edges` pass types a link that reads only as a citation.                                                                                                                                                                               |
| Duplicates                   | The `duplicates` pass: reject, relate, or flag a merge for the person.                                                                                                                                                                                                                         |
| Compaction                   | The `compact` pass, yours, not a sub-agent's: a folder's oldest pieces summarized into one note, the pieces archived.                                                                                                                                                                          |
| Reports                      | The `reports` pass, last, so a backlog report is judged against the queue the sweep left.                                                                                                                                                                                                      |
| Retirement                   | After the driver is done, `retire.mjs all` (step 4 below): each project's lessons start their clocks and go stale by the data model, all by a script, no agent; decisions' moves wait until search can rank the archive with live notes.                                                       |

A sweep never touches the raw inbox, which a person marks ready for ingesting, or an archive
suggestion, which asks a person about one note.

The stages run in this order because an earlier one fills a later one's queue, and `newTag` runs
alone because it changes the tags the next stage judges against. Agents of one kind run together:
each claims its own batch under its holder, so their batches never overlap.

## Procedure

0. **Split and regroup, before `begin`.** Run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/sweep.mjs" begin --dry-run` with the person's options.
   One sweep runs at a time in an account: when its `running` names another, report whose it is,
   since when, and when its lease lapses, and stop. When the person asked for `--dry-run`, report
   its counts and lists and stop. When its `allowance.low` names a bucket, the account's day
   allowance is down to the share it keeps for live work: report that bucket's `available` of its
   `capacity`, and stop, since the sweep waits for it to refill. Otherwise read its `sizeBound` and
   `ungroupedPieces`, then dispatch one `program-clerk:sweep-tools` agent per note, all in one
   message:
   - A note past its bound (`remedy` exactly `split`): read its `##` headings with their sizes, name
     topics, and `split` it with `topics`. A decisions note splits with no topics, one note a
     decision.
   - A piece past its bound (`remedy` `split with topics and pieces ["<name>"] on <note>`): read
     that piece alone, name two or more topics covering its sections, and regroup the note with
     `topics` and that `pieces` list.
   - Appended pieces (`ungroupedPieces`): read each appended piece and the topic pieces' titles
     (`list_pieces` with the folder as `filePrefix`), pick the topic each joins, or a new one, and
     regroup with `topics` naming each topic's sections plus the ones joining it, and `pieces`
     naming the appended pieces and those topic pieces, never the folder's other pieces.

   The brief for each agent: topics group whole sections read together, each under 20 KB, every
   section of the named pieces once; keep each existing topic's `name` and pass its `title` beside
   it, as `list_pieces` gives them, since a topic sent without a `title` takes its name as its
   title; read the note with `read_file` and `includeEtag`, and send `split` with `expectedEtag`,
   reading again and retrying once on a 412; on a 400 `invalid_topics`, mend the topics by the
   headings it names, and never claim a section twice or under another spelling; never `join` a note
   to regroup it, since a join deletes every piece with its history and summary; then read each
   piece the answer names with `read_file`; report the answer's `pieces`, `removed`, and
   `oversized`, and each heading with no body under it, by piece.

   A section past 20 KB by itself, in `oversized` or in a note no split can cut, gets a remedy that
   drops no fact, made after the agents report by one more `program-clerk:sweep-tools` agent per
   note: a trim of repeated wording, or a rule for that kind of note that the note's project gives
   in its `feedback.md`. Its brief: read the note whole with `read_file`; make each cut with
   `replace`, the old text as `from`, and `agent: {}` while the note's summary still holds, or
   `agent: {summary: "…"}` on the cut that removes what it names; keep every decision, commit,
   number, and open item, and cite where a longer account lives; report the bytes before and after,
   and each entry it shortened. A lessons piece is the person's: the report names the piece and its
   size, and leaves it.

1. **`begin`.** Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/sweep.mjs" begin` with the person's
   options. It takes the account's sweep lease, runs the one-shots, and prints the first plan, with
   `state`, the state file's path. When another sweep took the lease since step 0, it exits 1 with a
   line saying whose: report that line and stop. When the allowance got that low since step 0, it
   prints `done` at once: go to the report.

2. **Dispatch** every agent entry of the plan's `dispatch` list in one message, one Agent call each,
   `subagent_type: "program-clerk:sweep"`, or `"program-clerk:sweep-tools"` for the `reports` pass,
   labeled with its kind. The prompt: the entry's `pass` names the reference to follow,
   `${CLAUDE_PLUGIN_ROOT}/skills/sweep/references/<pass>.md`, whose sub-agent prompt takes the
   agent's fields: its `holder`; its `scratch`, the folder the driver made for its files and removes
   at `next`; its `recordsFile` or its `limit`; for the `enrich` pass its `mode` and `outline`; for
   a triage pass its `triageKind` as `<kind>`; and, for the `reports` pass, the project the session
   works in as `<project>`, the queue an accepted report's follow-up goes on, which the `project:`
   line of `node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" who` names. An entry with `candidates`
   and no agents is compaction: follow `references/compact.md` yourself for each folder it lists,
   and treat a folder whose `plan` exits 3, another holder having one of its pieces, as skipped,
   naming the folder and the holder.

3. **`next`** after every agent returns:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/sweep.mjs" next`. It measures again, floors a kind
   whose count stopped dropping, moves through the stages and rounds, and prints the next plan or
   `{"status": "done"}`. A kind whose whole pending set is what the last pass released back is
   floored at once, its items listed under `skipped` for the person to triage. Two rounds is the
   usual end.

4. **Retirement,** once the driver is done, or alone for `/sweep retire`, and never for `--dry-run`:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/retire.mjs" all`. It takes the account's sweep lease
   the driver gave back, plans each project with lessons or decisions by the data model
   (`${CLAUDE_PLUGIN_ROOT}/skills/wrap/references/data-model.md`), writes its marks, and prints a
   line a project and a total. It moves no decision. When another sweep holds the lease, or the
   allowance is that low, report the line it prints.

5. **Report,** from the done report and the retirement's lines. It is your whole reply, and all the
   person reads of the sweep. Every count in it comes from the done report (`rounds`, each with its
   `before` and `after`; `floors`; `skipped`; `residue`; `oneShots`; `passReports`) or a retirement
   line; a count from anywhere else, an agent's report or your own reading, says whose it is.
   - `reason` (`converged`, `noChangeRound`, `maxRounds`, or `allowance`), `rounds`, `floors`,
     `residue`, and `skipped`: what is left, and why. For `allowance`, give each bucket
     `allowance.low` names, its `available` of its `capacity`, and say the next sweep starts from
     the residue once it refills.
   - What needs the person: each merge candidate by both paths, which the person's session merges on
     the person's word by the steps of `references/duplicates.md` § Merge, given by its full path;
     each item left pending, with why, and a triage report's skipped items by its `evidence` rows,
     as findings left for the person; each lessons piece past its bound, with its size.
   - Every change by name: from `passReports`, each harness pass's own report a holder (the tags it
     added or aliased, the notes it wrote), which holds what an agent's reply can drop, and a holder
     there marked `missing` left none, so its decisions are unknown; from the `reports` pass's
     agents, which run no harness; from your compactions; and from the one-shots: each folder
     compacted, by name; each log `expireLogs` removed, by path and age; each tag `gcTags` removed,
     by name; each note `checkEdges` repaired, when it says `repaired: true`. A removal stated only
     as a count is one nobody can trace later.
   - `lint`: when its `ok` is false, each check in `failing` with its count and samples, since the
     sweep drains none of them. When `embedAtClose` holds an `error`, say it: the notes written last
     were not embedded before the lint.
   - `sizeBound`, `ungroupedPieces`, and `smallSplits`: the notes step 0 trimmed, and those it left
     past their bound, with appended pieces, or split into pieces under half their bound. Name each;
     a note left for the person carries its remedy and the question it needs. Join none, which is
     the person's call.
   - Each note step 0 split or regrouped, each piece a regroup removed, and each heading with no
     body an agent found, by piece, for the person to fill or remove.
   - `waitingFolders`: each folder whose stale summary waits, with the pieces changed since it and
     the day it comes due. It is not residue.
   - `usage`, when the report has it, beside `elapsedSeconds`: what the sweep cost in tokens since
     `begin`, a row for each of who spent them (`session`, the person's; `agents`, you and the
     agents you started; `advisor`) and the model. Give each row's `calls`, `input`, and `output`,
     and how much of `input` came from the cache (`cacheRead`), which is priced far lower. Name no
     price.
   - The retirement: each project's line as printed, then its symptoms in plain words: lessons stale
     or due (a due lesson waits for an agent's review, which the plugin does not run yet), decisions
     whose moves are held, a project whose wraps rarely mark a lesson used, since a lesson no wrap
     marks ages as if unused, and a stack that reads as a log, with its way out: "Tell the project's
     agent: rewrite the stack as a current view, by the data model."
   - Last, this line as written: "Nothing in this report is a task until you pick it."

A floored kind isn't a failure: some items need the person, and the agents leave anything ambiguous
for them. The summary names that residue so the person can triage it or leave it for the next sweep.

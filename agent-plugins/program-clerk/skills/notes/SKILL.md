---
name: notes
description:
  How to write Program Clerk's notes by hand, outside the plugin's commands. It says where each kind
  of note goes, its frontmatter, links, tags, and relations, and which tool makes which write. Use
  before writing or editing a note that no command writes, such as a topic, a design, a survey, or a
  plan, and when the person asks to bring documents into the notes.
user-invocable: false
metadata: {internal: 'true'}
---

# Notes

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder, two
levels above this file's folder, before you run a command or open a path that holds it. When that
folder has no `scripts/key.mjs`, the plugin isn't installed and this skill can't work: say so, and
that https://github.com/apodictum/program-clerk#install has the steps.

The plugin's commands write most notes: `/wrap` the project notes and the session's log, `/ingest`
the notes it compiles from `raw/`, the queue skill the queue, and `/pc query` an answer worth
keeping. This skill is for the rest. A rule of the person's own, in the project's `feedback.md` or
their instructions, comes first.

## Where a note goes

```text
raw/                     the person's drafts; /ingest compiles those marked ready
topics/                  one concept a note, shared by every project
queries/                 answers /pc query keeps
tools/                   one note a tool the person uses, its description, which /pc trackers writes
projects/<project>/
  decisions.md           the project notes: what each holds and when an entry
  learnings.md           leaves is the data model, in the wrap skill's
  stack.md               references/data-model.md
  feedback.md            the person's rules for the project's sessions
  queue/, queue-archive/ one note an item, written by the queue skill's script
  plans/                 a Backlog plan, which /pickup reads to order the Backlog
  design/, research/     the project's designs and surveys
  state.md               the checkout's baseline, written by /wrap
  data/                  data files: logs and baselines, kept as text and never searched
```

Name a note's file in kebab-case, and start a dated note's name with its date:
`projects/shop/design/2026-12-05-checkout-flow.md`.

## Which tool makes which write

- **Text a file holds already,** such as a document of the repository's: the script in
  [Save a file as a note](#save-a-file-as-a-note), never a tool that has you write the text again.
- **A change to part of a note:** `append`, `replace`, `replace_section`, `insert_item`,
  `remove_item`, `move_item`, or `patch_fm` for one frontmatter key, each with the `agent` patch
  that keeps the note's summary true.
- **A new note, or one rewritten whole:** `write_file`. For a note that exists, read it first with
  `read_file` and `includeEtag`, and pass the etag as `expectedEtag`, so a newer edit isn't
  overwritten.
- **A note replaced by a successor:** `supersede`, which archives the old note with its links and
  history. Never delete a note to write another in its place.
- **A queue item:** the queue skill's script, never a hand write.
- **A rule in `feedback.md`:** `propose_rule`; the person accepts it at
  `https://app.programclerk.dev/ui/proposals#<id>`, with the `id` it answers. A better version of a
  proposal still open (`rule_proposals`) goes in with its `id` as `replaces`, never beside it.

The account's day allowance is for live work first. Before a long run of reads or writes, such as
rewriting many notes, call `status`, and leave the run for later when its `allowance` shows a bucket
whose `available` is at or under `liveReserve` times its `capacity`.

Before the first write of a session, read `references/summaries.md`, beside this file: every write
keeps its note's summary true in the same call. Before you write a note's frontmatter, links, or
tags, read `references/format.md`.

## Save a file as a note

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/notes.mjs" put projects/shop/decisions.md --file docs/decisions.md --title "shop — Decisions" --type project --summary "<what the note holds>"
```

The script saves the file's text as it stands. Read the file to say where it goes and what its
summary is. Keep its entries whole: condense, merge, or drop one only when the person asks for it,
and name in your report what you left out.

- **A part of a file, or several files in one note:** make that file with a command, such as `sed`
  or `cat`, in the folder that `node "${CLAUDE_PLUGIN_ROOT}/scripts/folder.mjs"` prints, a new one
  each time. The script removes it once the note is saved, and leaves every other file alone.
- **The project in the path** is the checkout's own, or another one the account has, whatever name
  the document uses. The script refuses any other, and says which is the checkout's.
- **A note that is there already** stays as it is, and the script says so. To replace its body, pass
  `--etag` with the etag `read_file` gives with `includeEtag`.
- **An answer with `oversized` or `unenriched`:** do what `references/summaries.md` says of it.

## A Backlog plan

A project that works its Backlog from a plan under `projects/<project>/plans/` re-clusters it at a
cluster boundary, on a new direction, or when the person asks. The new plan replaces the old one
with `supersede`, at the same path. It carries only what is open: its rules for continuing, the
rulings in force with what would reopen each, the arcs not yet done in their clusters, the open
questions, and a state line for each live arc. Arc and question numbers continue from the old plan.
Head the arcs with a line that says `in order`, such as `## Arcs, in order`, and name each queue
item by its title: `/pickup` lists the ready items in the order that part names them.

## Reading before you repeat a summary

A summary can lag its note: `resume_bundle` marks one `summaryStale` when the body changed after the
summary was written. Before you tell the person what such a note says, read the note itself.

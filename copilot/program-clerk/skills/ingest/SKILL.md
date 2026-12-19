---
name: ingest
description:
  Compiles the raw inbox's ready notes into the account's topic notes, project notes, and queue
  items in Program Clerk, archives each source once its notes are written, then triages the
  project's Inbox. Use when the person types /ingest or asks to ingest ready notes or triage the
  Inbox.
metadata: {internal: 'true'}
---

# /ingest

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder, two
levels above this file's folder, before you run a command or open a path that holds it. When that
folder has no `scripts/key.mjs`, the plugin isn't installed and this skill can't work: say so, and
that https://github.com/apodictum/program-clerk#install has the steps.

The raw inbox, `raw/`, holds quick captures. A person marks a note ripe with `ready: true` in its
frontmatter; a note without it is a draft the person is still working on. An ingest compiles each
ready note into the notes the next session reads, then archives the source. Then it triages the
project's Inbox, the queue items that came in and wait for a decision, since the raw notes may have
filed some.

## 1. List the ready notes

Call `status`: when its `allowance` shows a bucket whose `available` is at or under `liveReserve`
times its `capacity`, ingest nothing, and report what is left of that bucket and that the ingest
waits for it to refill.

Call `raw_inbox`. It returns `ready` and `drafts`, each a list of `{path, title, updated}`, and
lists a note another session holds under `held`. Work on `ready` alone: skip the drafts and every
`held` note. When `ready` is empty, say "no ready notes; N drafts waiting" and go to step 5.

## 2. Lease them as one batch

Call `lease_claim` once, with `resources` holding `note:<path>` for each ready note, your holder
(`<host>/<session>`), and `ttlSeconds: 1800`. Keep the `claimToken`. Work on the notes the answer
lists under `claimed`; a note under `held` is another session's to compile, so skip it. When the run
outlasts the TTL, renew the batch with `lease_renew`, your holder, the `claimToken`, and a new
`ttlSeconds`.

## 3. Compile each note

Take one note end to end before you start the next: its derived notes written, the source rewritten,
the source moved. Before each note after the first, call `status` again; when a bucket is that low,
stop there, release the batches (step 4), and report the notes left.

1. **Read** the note with `read_file` and `includeEtag`, and keep its etag for step 7.
2. **Extract** its concepts and put each where it belongs:
   - A pattern or fact that holds across projects goes to a topic note under `topics/`.
   - A rule the person meant for every project, or a way of working not tied to one, is proposed for
     the person's own rules note, and one meant for the whole team for the team's:
     `node "${CLAUDE_PLUGIN_ROOT}/scripts/rules.mjs" show` names both notes and the rules each
     holds. List the note's open proposals first, `rule_proposals` with that `path` and
     `status: open`: a better version of one goes in with its `id` as `replaces`. Then call
     `propose_rule` with the path, the rule's `## ` heading, and its body, the rule itself as the
     first paragraph.
   - What belongs to one project goes to a note under `projects/<project>/`.
   - Work that waits goes on the project's queue, with the `queue` skill.

   Check a topic's neighbors with `propose` first, and extend a note that covers it instead of
   writing a near copy.

3. **Lease a topic note before you extend or supersede it,** so a duplicate merge can't archive it
   under you: a second `lease_claim` batch, with its own token and the same short TTL. When `held`
   names the note, write a new note instead, or leave that point for the next run.
4. **Supersede a note the new one replaces outright** with `supersede` and that note's `claimToken`,
   never by rewriting it in place. The old note moves to an archive folder with its record id, and
   the new one gets a `supersedes` edge to it. Extend a note that stays with `append`, `replace`, or
   `replace_section`, each with the `agent` patch that keeps the note's summary true, by
   `${CLAUDE_PLUGIN_ROOT}/skills/notes/references/summaries.md`.
5. **Link and tag** the derived notes, by `${CLAUDE_PLUGIN_ROOT}/skills/notes/references/format.md`:
   wikilinks from each to the notes it draws on and from a related note back to it, tags from the
   taxonomy, and the note's relations in `edges:`.
6. **Enrich at capture.** A new topic note, or one you rewrite, carries its `agent:` block in the
   same `write_file` or `supersede` call's `frontmatter`. Follow the block's shape and the field
   guide in `${CLAUDE_PLUGIN_ROOT}/skills/sweep/references/enrich.md`. Set
   `derived_from_hash: "auto"`.
7. **Archive the source,** in this order:
   - Write it back with `write_file` and the etag from step 1 as `expectedEtag`. Send the
     frontmatter `{ready: "__unset__", processed: true}` and the body as read, with a last line
     naming the main derived note: `> Ingested <YYYY-MM-DD> → [[<derived note>]]`. The frontmatter
     you send merges over the stored one, so leaving `ready` out keeps it; the `"__unset__"` value
     removes it. On a 412, read the note again and repeat.
   - `move` it from `raw/<name>.md` to `raw/archive/<YYYY-MM-DD>-<name>.md` with the batch's
     `claimToken`, so the inbox shows only what waits.

## 4. Release every batch

Release each batch you took with `lease_release`, your holder, and its `claimToken`, on a failure
too. With no `resource`, the call releases the whole batch. A retry's batch sees your own unreleased
one as `held`, since any live lease counts, yours included: release it first while you have the
token, or let it lapse.

## 5. Triage the project's Inbox

Find the project with `node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" who`, run in the session's
folder: its `project:` line names it. List its Inbox with
`node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" list <project> --section inbox`, and decide each
item by `${CLAUDE_PLUGIN_ROOT}/skills/queue/SKILL.md` § The Inbox, with that skill's `move` and
`archive` commands. Leave in place an item you can't judge, or one that waits for the person to act,
saying why.

When `who` says the folder is not inside a git checkout, triage nothing: list the projects whose
Inbox holds items, from `node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" all --section inbox`, each
with its count, so the person runs `/ingest` in a session in each.

## 6. Report

In a few lines: each source and the notes derived from it, each note skipped as held, the count of
drafts still waiting, and each rule proposed: what it says in a few words, its note, and the address
where the person accepts it, `https://app.programclerk.dev/ui/proposals#<id>`, with the `id` that
`propose_rule` answers (with `PROGRAM_CLERK_URL` set, on that server's app). Then each Inbox item by
title and what you decided, each one left with why, or the projects whose Inbox waits.

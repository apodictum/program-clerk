---
name: wrap
description:
  Ends a stretch of work in Program Clerk. It saves what the session learned to the project's notes,
  writes the session's log for the next /pickup, and records the checkout's state so the next
  /pickup reports what moved since. Use when the person types /wrap or asks to wrap up, save the
  session, or log the work, and when they ask to remember something before the wrap.
---

# /wrap

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder, two
levels above this file's folder, before you run a command or open a path that holds it.

A wrap keeps what only this session can write: what it learned, and the story of what it did. Do the
three steps in order.

## 1. Save what the session learned

Before adding to a note, read what it already holds, so nothing is written twice, and read no more
than that write needs: a long-lived project's notes pass a tool result's limit. Call `resume_bundle`
for the project with `logs: 0`: it gives each note's summary, its size (`body_bytes`), and whether
it is split into pieces (`composed`). Then, before each write:

- A note that is not split: read it whole with `read_file`.
- A split note: list its folder, `projects/<project>/<note>/`, with `list_folder`, and read the
  piece whose subject matches what you are saving.
- Decisions: read none for a duplicate, since a decision this session made is new; `search` for an
  earlier one it changes, and cite it.
- Feedback: the session started with each rule's heading and first paragraph, and the bundle lists
  the headings when the note is long.

Then put each thing worth keeping where the next session reads it:

- A rule the person gave for how to work on the project is proposed for
  `projects/<project>/feedback.md`, which only a person writes: call `propose_rule` with the rule's
  `## ` heading and its body, the rule itself as the first paragraph, then why and how to apply it.
  To change a rule the note holds, read its section with `read_section` first and send its `hash` as
  `base_hash`. The wrap's report says the rule waits for the person on the account's proposals page,
  `https://app.programclerk.dev/ui/proposals`, or, for a server `PROGRAM_CLERK_URL` names, the same
  path on the app its `GET /system/app` answers with; never on the API's own address, where a
  sign-in can't finish.
- A rule the person meant for every project, or a way of working not tied to this one, goes where
  every session reads it: in Claude Code, a line in the person's `~/.claude/CLAUDE.md`. File the
  line in the project's Inbox with the `queue` skill, titled with the rule, with its full text and
  the person's words in the body. The report names it and asks nothing. It is written or dropped on
  the person's word in a later session; a topic note can hold the long form.
- A decision and its reasons go to `projects/<project>/decisions.md`, appended as a section of its
  own.
- A lesson about the code or the tools goes to `projects/<project>/learnings.md`, a fact about the
  stack to `stack.md`.
- Work that waits goes on the queue, with the `queue` skill.
- A pattern that holds across projects goes to a note under `topics/`. Check its neighbors with
  `propose` first, and extend a note that covers it rather than writing a near copy.
- This session's new or changed memories (Claude Code's memory files on this machine) that hold a
  durable rule or fact go to the notes above, once each. Leave the memory as a short pointer to the
  note.

Write with `append`, `replace`, or `replace_section`, which change only what they name, and keep the
note's summary true in the same write with its `agent` patch, so no later sweep has to read the note
again:

- Send `agent: {}` when every statement of the summary still holds after the write, as on an append
  of more entries of the kind it describes.
- Send `agent: {summary: "…"}` when the new text opens something the summary does not cover, or
  removes something it names. Keep its form: what the note holds and its span, never a clause for
  each write. Recheck a dated or positional claim in it ("through …", "next").
- A new note gets its summary in the `write_file` that makes it, as `agent: {summary}` in its
  frontmatter.
- A `## ` section appended to a split note becomes a piece of its own; a folder grouped by subject
  takes a lesson in its subject's piece instead. A folder's own summary is `/sweep`'s.
- An answer with `unenriched: true` or `agent_stale: true` left a note without a current summary:
  give it one with `replace` and `agent: {summary: "…"}` before the log, while the note is in this
  session's context.

## 2. Write the log and the baseline

Write one file, alone in a folder you make with `mktemp -d`:

```text
title: <what the session did, in one line>
summary: <two to four sentences: what was done and what is open>
---
<the log's body>
```

The body says what was done, the decisions made, and the key files touched. End it with a `## Open`
section, one bullet per unanswered question or pending item, and a `## Next` section naming the next
task when one is set: the next `/pickup` shows both as written. Keep those two headings in English,
whatever language the log is in, since `/pickup` finds the sections by them. Cite notes by their
paths in backticks.

Then run, from the project's checkout:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/wrap.mjs" <file> --slug <a-short-slug>
```

The script adds the project's name and the date to the title, so leave both out of it. It writes the
log, adds its line to the project's month of sessions, and records the checkout's state, printing a
line for each. With `--project <name>`, it logs to another project and records no state. When a step
fails, the steps before it landed: run the script again only when the log or its line failed. When
only the state failed, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/wrap.mjs" baseline`, which records
the state alone; if that fails too, say so, since the next `/pickup` then shows this session's
commits as moved. A line starting `npm: cannot get the latest data` after the state's line means
npm's registry did not answer, and the state kept the npm versions recorded before: pass it on. Once
the log and its line have landed, the script removes the file, and the folder when nothing else is
in it, so remove nothing yourself.

## 3. Report

In a few lines: the notes touched, the log's path, whether the state was recorded, and the title of
any line filed for the person's `~/.claude/CLAUDE.md`.

## When to wrap

- A wrap closes a stretch of work, not a day. A long session can wrap more than once, each with a
  small log of its own.
- Whether the work is done is the person's call. Offer a wrap when work shipped or the person says
  so, never because the conversation paused.
- Skip the wrap when the session produced nothing worth keeping.
- Queue items move when their work ships, not at the wrap.

## Saving before the wrap

When the person says to remember something, or the session finds a lesson worth keeping, save that
one thing then, by step 1's rules and with its summary patch, and write no log; the wrap later
writes the log and checks the summaries left behind.

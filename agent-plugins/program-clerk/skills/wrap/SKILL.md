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
for the project with `logs: 0`: it gives each note's summary, its size (`bodyBytes`), and whether it
is split into pieces (`composed`). Then, before each write:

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
  To rewrite a rule the note holds, read its section with `read_section` first and send its `hash`
  as `baseHash`; to change one passage of it, send `edit` in place of `body` and `baseHash`.
- Before any proposal, a retirement below included, list the open ones for the note:
  `rule_proposals` with its `path` and `status: open`. A better version of one goes in with its `id`
  as `replaces`, never as a second proposal, and one that no longer holds is closed with
  `withdraw_proposal`. The server refuses both for another person's proposal: file yours beside it,
  and name the two in the report.
- The wrap's report says a proposed rule waits for the person on the account's proposals page,
  `https://app.programclerk.dev/ui/proposals`, or, for a server `PROGRAM_CLERK_URL` names, the same
  path on the app its `GET /system/app` answers with; never on the API's own address, where a
  sign-in can't finish.
- A rule the person meant for every project, or a way of working not tied to this one, goes where
  every session reads it: in Claude Code, a line in the person's `~/.claude/CLAUDE.md`. File the
  line in the project's Inbox with the `queue` skill, titled with the rule, with its full text and
  the person's words in the body. The report names it and asks nothing. It is written or dropped on
  the person's word in a later session; a topic note can hold the long form.
- A decision and its reasons go to `projects/<project>/decisions.md`, appended as a section of its
  own. A decision whose work this session shipped gets an `implemented:` line in the log's header
  (step 2), with the commit.
- A lesson about the code or the tools goes to `projects/<project>/learnings.md`. A lesson this
  session added, or relied on and found right, gets a `used:` line in the log's header, which keeps
  it from retiring; one it found in the project's `archive/learnings/` and used comes back first, by
  `append` to its subject's piece with `agent: {}` or a new summary, then gets its `used:` line.
- A fact about the stack that the repository's manifests and config do not record (an external tool
  or service, a platform, a constraint and its reason) goes to `stack.md` in place of the fact it
  changes: the stack says what the project uses now, never a dated entry or a copy of a manifest.
- A feedback rule that a decision of this session absorbed, or that concerns finished work, is
  proposed for retirement: read its section with `read_section`, then call `propose_rule` with its
  heading, its text as `body`, its `hash` as `baseHash`, and `retire: {reason, absorbedBy}`, the
  reason in a sentence and `absorbedBy` the note that holds its content now, such as the decision.
  Once the person accepts it, the rule moves to the project's `archive/feedback/`. The report says
  it waits on the proposals page, as a new rule does.
- Work that waits goes on the queue, with the `queue` skill.
- A pattern that holds across projects goes to a note under `topics/`. Check its neighbors with
  `propose` first, and extend a note that covers it rather than writing a near copy.
- This session's new or changed memories (Claude Code's memory files on this machine) that hold a
  durable rule or fact go to the notes above, once each. Leave the memory as a short pointer to the
  note.
- What the wrap notices and does not do itself (a lesson it judged wrong, a stack fact it could not
  check, a note past its size bound) goes in the project's Inbox with the `queue` skill, so the next
  `/pickup` shows it. The person can exit as soon as the wrap reports.

What each note holds, and how its entries retire, is the data model in `references/data-model.md`,
beside this file; a rule of the person's own, in the project's `feedback.md` or their instructions,
replaces any part of it.

Write with `append`, `replace`, or `replace_section`, which change only what they name, and keep the
note's summary true in the same write with its `agent` patch, so no later sweep has to read the note
again. Before the first write, read how once:
`${CLAUDE_PLUGIN_ROOT}/skills/notes/references/summaries.md`. A note it says to give a summary gets
one before the log.

## 2. Write the log and the baseline

Write one file, alone in a folder you make with `mktemp -d`:

```text
title: <what the session did, in one line>
summary: <two to four sentences: what was done and what is open>
used: <a lesson's note path> <its heading, as written, or "- " and a bullet lesson's opening words>
implemented: <a decision's note path> <the commit that carried it out>
---
<the log's body>
```

Write a `used:` line for each lesson step 1 marks, and an `implemented:` line for each decision,
none when there are none. A note path starts with `projects/`, such as
`projects/<project>/learnings/tools.md ## A trap with the runner`. In a subject's piece that keeps
its lessons as bullets under one heading, name the bullet by `- ` and its opening words as written,
20 characters or more: `projects/<project>/learnings/python.md - Three offsets meet when`. The
script appends them to each project's month of marks, which the retirement pass reads.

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
marks, the log, adds its line to the project's month of sessions, and records the checkout's state,
printing a line for each. With `--project <name>`, it logs to another project and records no state.
When a step fails, the steps before it landed: run the script again only when the marks, the log, or
its line failed, since a mark written twice says nothing new. When only the state failed, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/wrap.mjs" baseline`, which records the state alone; if that
fails too, say so, since the next `/pickup` then shows this session's commits as moved. A line
starting `npm: cannot get the latest data` after the state's line means npm's registry did not
answer, and the state kept the npm versions recorded before: pass it on. Once the log and its line
have landed, the script removes the file, and the folder when nothing else is in it, so remove
nothing yourself.

## 3. Report

In a few lines: the notes touched, the marks written, the log's path, whether the state was
recorded, and the title of each item filed: a line for the person's `~/.claude/CLAUDE.md`, a rule to
retire, or something noticed. The report asks nothing.

## When to wrap

- A wrap closes a stretch of work, not a day. A long session can wrap more than once, each with a
  small log of its own.
- Whether the work is done is the person's call. Offer a wrap when work shipped or the person says
  so, never because the conversation paused.
- Skip the wrap when the session produced nothing worth keeping.
- Queue items move when their work ships, not at the wrap.
- When the session also runs `/sweep`, wrap first: the wrap's writes are the sweep's intake.

## Saving before the wrap

When the person says to remember something, or the session finds a lesson worth keeping, save that
one thing then, by step 1's rules and with its summary patch, and write no log; the wrap later
writes the log and checks the summaries left behind.

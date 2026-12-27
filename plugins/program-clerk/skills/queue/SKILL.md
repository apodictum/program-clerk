---
name: queue
description:
  Lists, files, reserves, moves, and archives the items on a project's queue in Program Clerk, and
  shows where the project's work is tracked. Use before you start on an item of the queue, when work
  is planned or put off, when an item ships or is dropped, or when the person asks what is queued.
user-invocable: false
metadata: {internal: 'true'}
---

# The queue

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder, two
levels above this file's folder, before you run a command or open a path that holds it. When that
folder has no `scripts/key.mjs`, the plugin isn't installed and this skill can't work: say so, and
that https://github.com/apodictum/program-clerk#install has the steps.

A project's queue is one note per open item, under `projects/<project>/queue/`. Each item has a
`section` (`inbox`, `active`, `backlog`, or `watching`), a `sequence_key`, the day it was `filed`,
and a `priority`, `source`, or `blocked_by` when set. One filed from another project's checkout
names that project in `filed_from`, which `file` writes by itself. Closed items move to
`projects/<project>/queue-archive/`. `queue.md` and `queue-archive.md` show each folder as one note:
read them, and write through the script.

## Commands

Run each from any folder:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" list <project> [--section backlog] [--json]
node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" all [--section active] [--priority 0] [--limit 20] [--json]
node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" file <project> --title <title> [--section backlog] [--source <ticket>] --body-file <file>
node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" move <project> "<title or file name>" --section active
node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" move <project> "<title or file name>" --blocked-by "<item>"
node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" archive <project> "<title or file name>" --reason shipped --trail "<what closed it>"
node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" take <project> "<title or file name>"
node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" release <project> "<title or file name>"
node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" trackers <project> [--json]
```

- `all` lists the open items of every project.
- `file` writes a new item in the Backlog unless `--section` says otherwise, or replaces the text of
  the open item with the same title or source, which keeps its section, priority, ticket, and
  blocker where you name no other; `patch_fm` takes a blocker off. Write the item's text to a file
  first, in the folder that `node "${CLAUDE_PLUGIN_ROOT}/scripts/folder.mjs"` prints, a new one each
  time; the text says where the item came from. Once the item is written, `file` removes the file,
  and that folder when nothing else is in it, so remove nothing yourself; a file outside the
  system's temp folder it leaves alone. `file` starts a queue for a project that has none.
- A command stops on a project the account doesn't have, and names the close ones: mend the name.
  Add `--new` to `file` only when the person means to start a project by that name.
- `--source` names a ticket the item mirrors, and nothing else: `github owner/repo#15`,
  `github owner/repo discussion#15`, `github owner/repo GHSA-xxxx-xxxx-xxxx`,
  `gitlab group/repo#15`, `gitlab group/repo!15` for a merge request, `forgejo owner/repo#15`,
  `gitea owner/repo#15`, `linear ENG-123`, or `jira VS-7`.
- `archive` takes a reason, `shipped`, `rejected`, `parked`, or `deferred`, and a trail naming what
  closed the item, such as a commit or a decision.
- `take` reserves an item for this session before you start work on it, on a lease named after the
  item, so another session doesn't start it too: another session's `take` is refused and names who
  has it, so pick another item. The session's hooks renew the lease, `archive` releases it when the
  item ships, and `release` lets it go when you put the item down; one left behind lapses unrenewed.
  `list` shows who has each item. Run `take` by itself and read the `text` it prints before you
  change anything: `list` shows titles, and the text holds what the item asks for. When it prints
  none, read the item by its `path`.
- **When another agent takes the work next,** such as a QA worker, load the handoff skill to send
  it.
- `trackers` shows where the project's work is tracked, from `trackers:` in
  `projects/<project>/queue/_about.md`, and any problem in that list.

## Backlog or Watching

`/pickup` lists the Backlog items that are ready to start, so the section says whether one is:

- **Backlog:** work that can start now, or once another queue item closes. Name that item with
  `--blocked-by`, on `file` or `move`: its title or file name, or its path when it is another
  project's. `move` adds it to any the item has. The item is ready by itself once each is archived.
- **Watching:** work that waits for anything else, such as a release, a date, a customer, or the
  person's word. Its text says what it waits for. When that comes, `move` it to the Backlog.

## A ticket in another tracker

When the project's work is tracked elsewhere too (`trackers` says where), an item that mirrors a
ticket names it in `source`:

- **Before you start on a ticket,** read what the notes already hold about it: the `links` tool with
  `key` set to the item's `source`, or `url` set to the ticket's address, lists the notes and items
  that mention it.
- **The ticket you work on** is one Active item: `file` it with `--section active` and `--source`,
  your notes as its body. Filing again with the same source replaces that item, so the call is safe
  to repeat.
- **Once the ticket is closed or merged,** archive its item: `--reason shipped` when this project
  did the work, or `--reason parked` with a trail saying it closed upstream. While it is open, the
  item stays.

## The Inbox

An Inbox item waits for triage: a stranger's thread, a CVE on an advisory, an item another tracker
brought in, or what a `/wrap` could not place. Read each, with its `source` when it has one, then
`move` it into the Backlog or Active, or archive it as `rejected` with a trail saying why. Name each
decision, and leave in place an item you can't judge, saying why. An item that asks the person to
act stays until the person acts on it.

## Rules

- Archive an item in the turn its work ships, in one message with the edits it brings to other
  notes, such as the plan's line on it. Then read each answer, and send again what failed.
- To edit an item's text, use `replace` on the item's own path.
- Read an item's section from `list`: in `queue.md`, every item shows as a heading with no section.

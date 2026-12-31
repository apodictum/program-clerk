---
name: pc
description:
  Program Clerk's account commands. It shows the account's status, answers a question from its
  notes, reports the checkout's drift since the last /wrap, runs the integrity and hygiene lints,
  declares where a project's work is tracked, reads a busy repository's forge once with no time
  limit, moves the person's own file of rules, such as CLAUDE.md, into their rules note, and the
  notes Claude Code keeps of its own into the account's notes, proposes rules from what the person
  keeps telling their agents, finds the rules that repeat or disagree across projects, and pairs
  this machine with a key. Use when the person types /pc, /pc query, /pc check, /pc lint, /pc
  trackers, /pc collect, /pc import, /pc reflect, /pc rules, or /pc pair.
metadata: {internal: 'true'}
---

# /pc

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder, two
levels above this file's folder, before you run a command or open a path that holds it. When that
folder has no `scripts/key.mjs`, the plugin isn't installed and this skill can't work: say so, and
that https://github.com/apodictum/program-clerk#install has the steps.

```text
/pc                          the account's status
/pc query <question>         an answer from the account's notes
/pc check [--update]         the checkout's drift since its baseline
/pc lint                     the integrity lint and the hygiene lint
/pc trackers [project]       where a project's work is tracked
/pc collect                  the checkout's forge read once, whole, with no time limit
/pc import                   the person's own file of rules moved into their rules note
/pc reflect [--model=NAME]   rules proposed from what the person keeps telling their agents
/pc rules [--model=NAME]     rules that repeat or disagree across the account's projects
/pc pair [code]              this machine paired with a key from the Keys page
```

## /pc pair [code]

A hook runs it when the person types it, and the agent never does: never run `key.mjs pair` or
`key.mjs set` yourself, since the person runs them in a terminal of their own. The hook puts what it
showed the person in your context under a line that starts `[pc] /pc pair`: make no call, and reply
in one line. With no such line, the hook didn't run: tell the person to run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/key.mjs" pair` in a terminal of their own, with the folder
written out.

## /pc (no subcommand)

Show the account's status, in a few lines. Every call reads:

- `status`: the count of records, edges, and pending suggestions.
- `list_folder` with an empty path for the top folders, then `list_folder` on each for its entries.
- `list_pieces` with `sort: "updated"`, `limit: 10`, and `fields: "filePath,title,updated"`: the
  notes changed last, newest first.
- `lint`: its `ok`, its `totalIssues`, and each check with a count.

## /pc query <question>

Answer a question from the account's notes.

1. **Search** with `search`: `mode: "semantic"` for a concept, the default lexical mode for an exact
   phrase. To learn why something is as it is, or whether it was decided, add `mixArchive: true`: a
   decision that was carried out is archived, and without it ranks after every live note.
2. **Read** the best hits with `read_file`, or `read_meta` when a note's title, type, status, or
   dates answer it. When one note isn't enough, widen with `neighborhood` (the notes linked to it),
   `backlinks` (the notes that link to it), or `similar` (its nearest notes by meaning). Each takes
   a record id: `search` gives it with `edges: true`, and `read_meta` gives it for a `path`.
3. **Answer,** citing each note you used by its path in backticks.
4. **File the answer** when it is substantive, so a later session finds it: a note at
   `queries/<YYYY-MM-DD>-<slug>.md` with `type: query` and wikilinks to the notes it draws on. Put
   its `agent:` block in the same `write_file` call, by the field guide in
   `${CLAUDE_PLUGIN_ROOT}/skills/sweep/references/enrich.md`.

## /pc check [--update]

Compare the checkout with the baseline `/wrap` recorded in `projects/<project>/state.md`. Run the
script from the project's checkout, in a call of its own, since a non-zero exit cancels the calls
made beside it:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/check.mjs"
node "${CLAUDE_PLUGIN_ROOT}/scripts/check.mjs" --update
```

The report lists the commits, tags, and npm publishes since the baseline, the commits not pushed,
the changes in the working tree, and each git tag without a matching npm version or the reverse.
Exit 0 means the checkout matches its baseline; exit 1 means it drifted, or, with a message and no
report, that the script could not run. A checkout with no baseline reports
`(no baseline recorded yet)`. `--update` records the checkout's state as the new baseline after the
report: use it once a commit, a push, or a publish lands during the session. A line starting
`npm: cannot get the latest data` means npm's registry did not answer: the report compares no npm
versions, the exit code follows the rest, and the baseline keeps the versions it recorded. Pass the
line on to the person.

Tell the person what moved, in a few lines, and treat it as information: what to do about drift is
the person's call.

## /pc lint

Run both, and report them apart.

**The integrity lint** is the `lint` tool. It looks for faults in the account's index: embeddings
missing, stale, or orphaned, other orphaned rows, and summaries past their size bound. Its
`coverage.enrichment` counts the notes with and without a summary block; coverage never counts as an
issue.

**The hygiene lint** checks how the notes are written: frontmatter, empty bodies, broken wikilinks,
link density, retention, duplicate folders and titles, and queue items. It is read-only, and it
exits 0 when clean and 1 on findings, so run it in a call of its own:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/lint.mjs"
node "${CLAUDE_PLUGIN_ROOT}/scripts/lint.mjs" --quiet
```

`--quiet` prints one tab-separated line a finding.

The lints report and never fix. Decide on each finding:

- Fix a legitimate finding directly: a missing frontmatter key with `patch_fm`, a broken link with
  `replace` and `agent: {}`, since a link's fix leaves the note's summary true.
- Retention: leave a session log and a query to `/sweep`, which deletes the log and archives the
  query, unless another note uses it as a source or the person kept it. For any other note, do what
  the finding says, and `move` one that is no longer current to an `archive/` folder, which keeps
  its record id; never delete it.
- A duplicate folder: pick the canonical one, `move` the other's notes into it, and point each
  inbound link at the new path. `backlinks` names the notes that link, and `replace` rewrites each
  link, with `agent: {}`.

## /pc collect

When the digest says a forge could not be read in the time `/pickup` waits, a busy repository's
first collection, or one after a long gap, needs longer than a hook has. When it says the open
threads were last read whole over 30 days ago, a thread deleted or moved since may still be listed
as open. Tell the person it reads the whole repository once and can take a few minutes, then run,
from the checkout, with a ten-minute timeout:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/digest.mjs" --wait
```

It prints the whole digest, as `/pickup` does, and writes the forge's baseline. Reply with the
Outside section's lines, and say how long it took. When it runs out of the ten minutes, say so: the
repository is too busy for even this read, and nothing changed.

## /pc import

Moves the `## ` sections of the person's own files of rules, the ones this agent loads in every
project, such as `~/.claude/CLAUDE.md` with those in `~/.claude/rules/`, or `~/.codex/AGENTS.md`,
into their rules note, which every session of theirs gets, in any agent. It takes two runs: only the
person accepts a rule, and a section leaves the file only once this machine has a copy of the note
that the agent loads.

1. **See where each section stands,** and show the person the list:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules.mjs" import
   ```

   When a file has no `## ` section, offer to propose its rules one by one with `propose_rule`, each
   under a heading the person agrees to, on the path the `note:` line names.

2. **Propose** the sections that read `not proposed`, once the person says which. Tell them first
   that the account's other members can read each proposal, and their rules note once they accept,
   so a section with something private, such as a client's name, stays in the file. Advise leaving
   there a section that only this agent or this machine can use, too. Then run:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules.mjs" propose --all
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules.mjs" propose "<heading>" "<heading>"
   ```

   Give the person the addresses it prints, to accept each one at, and say to type `/pc import`
   again in a session started after that.

3. **Cut** the sections that read `ready to cut`, in Claude Code, or `it can be cut`, in Codex: in
   another agent, the file keeps its text, so say that and stop here. First tell the person that the
   text leaves the file, and that another machine or agent that shares the file needs the key and
   this version of the plugin, or it loses those rules.
   - In Claude Code, on their yes, run `cut` with `--all` or the headings, as for `propose`.
   - In Codex, tell them the whole cost that the list ends with, show the numbered sections under
     it, and end your turn there. Once they answer, run `cut` with nothing after it: the script
     reads their answer itself, `all`, `none`, or numbers, and cuts nothing on any other. When it
     says that their message is no pick, answer what they said, and ask again.

   When the file it names is in a repository, say that the change waits there for a commit.

Report every other line as it reads. A section the note holds with other text is the person's to
settle: they say which text stands.

### The notes an agent keeps of its own

Claude Code keeps notes of its own for each project, outside the checkout, and so do Goose, where
the person turned on its Memory extension, and Codex, where they turned on its memories. Take them
after the file's steps, or alone when the person asks. Kiro's are read from the newest export of its
memory in the Downloads folder: when the person works in Kiro, have them run `/memories-export` in
Kiro's CLI, and pick Save to Downloads, first.

4. **List them,** and show the person the list as printed:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules.mjs" memory
   ```

   Ask which to take: numbers, a project's, or all. A note whose line says `proposed`, `written`, or
   `settled` was taken in an earlier run, or by a `/wrap`. One that `changed since` is to take
   again: a rule filed under the same heading goes in place of the earlier one; for a fact, change
   its section in the note, then settle it as `recorded`. For a folder with no project found, ask
   which project it is, or leave it.

5. **Read the picked notes whole,** and no other, with `memory` and their numbers, such as
   `rules.mjs memory 3 5`. Show the person where each would go, with the heading it would go under:
   - a rule for its project, or for every project, which the person accepts as a proposal, and so is
     a fact that an agent needs in every session. The account's other members can read both: say so;
   - a fact of its project, appended to the note that
     `${CLAUDE_PLUGIN_ROOT}/skills/wrap/references/data-model.md` gives it, such as `stack.md`;
   - a fact for every project, appended to a topic note, which the account's other members read too:
     say so;
   - said already by a rule or a note: name where;
   - stale, such as work since done;
   - left as it is, such as work still under way: it takes no command.

   Wait for their yes, or their changes.

6. **File each one** they said yes to, by the path step 5 printed:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules.mjs" memory-file "<path>" --heading "<heading>"
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules.mjs" memory-file "<path>" --heading "<heading>" --project
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules.mjs" memory-file "<path>" --heading "<heading>" --note "<note>"
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules.mjs" memory-file "<path>" --as recorded
   ```

   The first proposes the note's words for every project, and `--project` for its project, or
   `--project=<name>` for the one the person named. `--note` appends them to that note, and `--as`,
   `recorded` or `stale`, writes nothing. Mark a note `recorded` only where a rule or a note holds
   its words already, and `stale` only where it no longer holds, since a later cut removes a settled
   note. Give the person the addresses it prints. A note the server refuses, such as one that holds
   a secret, stays where it is: tell the person, and send it no other way.

7. **Cut** what the account now holds, in a later session: `memory` marks such a note
   `ready to cut`. First tell the person that a cut removes the file and its line in Claude Code's
   index, which each session loads as it starts, so a fact cut from it is found afterward only by a
   search or in its note, and a rule reaches every session from their rules. For another agent's
   note, the command says how that agent removes it, or that it can't. On their yes:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules.mjs" memory-cut --all
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules.mjs" memory-cut "<path>" "<path>"
   ```

## /pc reflect [--model=NAME]

Read `${CLAUDE_PLUGIN_ROOT}/skills/pc/references/reflect.md` and follow it. It spends the person's
tokens, so run it only when they type it or ask for it.

## /pc rules [--model=NAME]

Read `${CLAUDE_PLUGIN_ROOT}/skills/pc/references/rules.md` and follow it. It spends the person's
tokens, so run it only when they type it or ask for it.

## /pc trackers [project]

A project's `trackers:` list, in the frontmatter of `projects/<project>/queue/_about.md`, says where
its work is tracked: the queue, a GitHub repository, a GitLab project, a Forgejo or Gitea
repository, a Linear team, a Jira project, or any other tool the person describes. With no project
named, use the checkout's.

1. **Read what stands**, and report the `primary`, the list, and any `problems`:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/queue.mjs" trackers <project> --json
   ```

   When it says `declared: false`, ask whether to look for a Linear or Jira tracker in the
   checkout's recent history. With a yes, run, from the checkout:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/key-scan.mjs"
   ```

   It reads the last 500 commits' messages and the branch names, and lists each issue-key prefix it
   found, such as `KAFKA`, with how often, and the tracker's kind and address when a commit links to
   one. Show the list, then ask about each prefix in step 2: a prefix that is a tracker's key is its
   `ref`, the kind and address the scan found are the proposal, and the person gives them when the
   scan found none. A prefix the person doesn't know as a tracker's, such as a proposal series, is
   dropped. It finds nothing when the commits name no keys: say so, and go on with step 2.

2. **Ask** with `AskUserQuestion`, one tracker at a time:
   - `kind`: `github`, `gitlab`, `forgejo`, `gitea`, `linear`, `jira`, or `tool` for any other. The
     queue needs no question.
   - `ref`: `owner/repo` for GitHub, Forgejo, or Gitea, or the project's whole path for GitLab
     (`group/sub/shop`), read from `git remote get-url origin` before you ask; a Linear team key; a
     Jira project key; for a `tool`, its description's name, `tools/<name>.md`, in lowercase with
     hyphens.
   - `host`, for GitHub, GitLab, Forgejo, or Gitea on a host of the company's own: the host, such as
     `gitlab.example.com`. It is needed only when the person's `gh`, `glab`, or `gt` is not signed
     in to that host, or no Forgejo token is saved for it; github.com, `*.ghe.com`, gitlab.com,
     codeberg.org, and gitea.com need none.
   - `role`: `primary`, or `secondary` while the queue stays primary.
   - `create`: `here` when new work may be created in the tracker, `none` when not. A primary
     creates by default.
   - `intake`, for a secondary: `reflect` files its threads as review items under Active, a
     stranger's thread and every CVE in the Inbox; `triage` files them all in the Inbox until each
     is accepted or rejected; and `none` files nothing.
   - `write`: the fields that may be written back to the tracker; empty keeps it read-only.
3. **Check the access** before you write. For GitHub, run `gh auth status --hostname <host>`, and
   `gh repo view <host>/<owner/repo> --json isPrivate`; for GitLab,
   `glab auth status --hostname <host>`, and
   `glab api --hostname <host> projects/<the path, with each / written %2F>`, whose `visibility`
   says whether it is public. For Gitea, `gt auth status --host <the instance's address>`, and
   `gt api --host <the instance's address> repos/<owner/repo>`: it is public when `private` is false
   and its owner's `visibility` is `public`. For Forgejo, run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/forge.mjs" token show <host>`, which says whether a token is
   saved and what it reads as, never the token. With none, give the person the command to save one,
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/forge.mjs" token set <host>` with the plugin's folder
   written out, to run in a terminal of their own, and never run `token set` yourself. A repository
   that isn't public is read only when an admin lists its address under `private_repositories:` in
   `projects/<project>/_admin/settings.md`, which only an admin writes: say so, and offer to propose
   that whole note with `propose_rule` (its path, an empty heading, the note with its frontmatter as
   the body) for an admin to accept, at `https://app.programclerk.dev/ui/proposals#<id>` with the
   `id` it answers. When `rule_proposals` with that `path` and `status: open` lists one already, the
   admin can accept only one of the two: propose the note with both changes and that one's `id` as
   `replaces`, or, when the server refuses since it is another person's, say that it is to be
   settled first. Its frontmatter carries `agent: {summary: …}`, one sentence on what the note holds
   that never names its repositories, which an admin may change later: no agent can add a summary
   once the admin accepts. For Linear or Jira, look for that tracker's tools, such as its MCP
   server, in this session. Report missing access beside the declaration, and write the declaration
   anyway. For a `tool`, make sure its description exists first (`read_file` on `tools/<name>.md`).
   With none, learn the tool from its own documentation, or ask the person, and write the note with
   `write_file`, `type: meta`, and these frontmatter keys beside `title` and `status`:

   ```yaml
   what: tickets # what the tool holds: tickets, changes, ci, docs, chat
   has: [tickets, comments]
   lacks: [discussions] # what the person said it lacks
   links:
     ticket: https://zzz.example/t/{id}
     short: ZZZ-{id} # a short reference in notes
   read:
     mcp: https://zzz.example/mcp # the tool's MCP server, and the tools that read it
     tools: [get_ticket, search_tickets]
     cli: zzz ticket view {id} # or a command that reads one item
   ```

   Its body holds what the frontmatter can't, such as "Discussions are tickets labeled
   `discussion`." Show the person the note and write it once they confirm it. Anyone in the account
   can edit the note later, so an agent shows its command to the person and waits for a yes before
   each first run in a session.

4. **Write** with `patch_fm` on the queue's folder note. `list_pieces` with
   `filePrefix: "projects/<project>/queue/_about.md"` gives its `recordId`. Add an entry with the op
   `add`, the path `/trackers`, and the object as its value; `remove` with the same object drops
   one. Never rewrite the note for it. A project with no list yet needs the queue's own entry,
   `{kind: 'vault', role: primary}`, added before the first other one:

   ```yaml
   trackers:
     - {kind: 'vault', role: primary}
     - {kind: github, ref: owner/repo, intake: triage}
   ```

5. **Read it back** with the same `trackers --json` command and report the validated view. A
   non-empty `problems` list is a malformed entry: fix it in the same turn.

When the primary is a tracker outside the queue, the work a session takes up is one Active item
whose `--source` names its ticket, with the `queue` skill.

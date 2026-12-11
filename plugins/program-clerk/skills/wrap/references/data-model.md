# The data model

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder,
three levels above this file's folder, before you run a command or open a path that holds it.

What each of a project's notes holds, what stays out, and how its entries retire. Program Clerk
suggests it; a rule of the person's own, in the project's `feedback.md` or their instructions,
replaces any part. A departure is then the person's, and an agent still names its symptom, the
problem it causes, and the way out wherever it reports, never refusing the person's layout.

A **current** note says what is true now; a **record** keeps history, one entry a note. The
**working set** is what a session reads at its start and by default. The **archive**,
`projects/<project>/archive/`, is out of it, and search still finds it, ranked after live notes.
Nothing is deleted by retirement.

## Feedback: the person's rules for working on the project (current)

- **Holds:** rules for how agents work here, each a heading, the rule as its first paragraph, then
  why and how to apply it. Every session starts with each rule's heading and first paragraph.
- **Stays out:** a preference about one artifact, which becomes a decision or a change in the work.
- **Retires:** a rule a decision absorbed, or one about finished work. Only a person writes this
  note: an agent proposes the rule's retirement with `propose_rule` and its `retire`, naming the
  reason and the note that absorbed it, and the person's acceptance moves the rule to
  `projects/<project>/archive/feedback/`.

## Learnings: lessons about the code and the tools (current, by subject)

- **Holds:** a lesson a session paid for and a later one would pay again for: a trap, a tool's
  behavior, a pattern that worked. One `## ` section a lesson, in pieces by subject once split; a
  subject's piece of one heading may keep its lessons as top-level bullets instead, a bullet a
  lesson, named by its opening words.
- **Stays out:** what the code, its docs, or git hold; a session's story, which the log holds; a
  decision.
- **Retires:** a lesson no session has marked used for 180 days becomes stale, and 90 days later,
  still unused, moves to `archive/learnings/<subject>.md`. Days count only when the project had a
  session, so a paused project ages nothing. A lesson found wrong or obsolete moves at once. A
  lesson found in the archive and used comes back to its subject's piece.
- **Use** is said, never inferred from a read: the session that relied on a lesson and found it
  right marks it used.

## Decisions: why the project was built as it is (record)

- **Holds:** one note a decision: the context, what was decided, by whom, and the work that carried
  it out.
- **Stays out:** the rule a decision sets once it is in force; that lives where sessions read it
  (the code and its docs, the plan, or feedback).
- **Retires:** a decision whose work shipped moves to `archive/decisions/` 30 days after it was
  marked implemented, once the rule it set lives in a current view; a superseded or rejected one
  moves at once, with a link to the one that replaced it. Search still answers "why did we do that?"
  from the archive.

## Stack: the tech stack in use that the repository does not record (current)

Titled "<project> — Tech stack in use".

- **Holds:** what the project uses that its manifests and config do not say: external tools and
  services (a model checker, a database, a cloud service), the platforms and runtimes it targets and
  how they are installed, dependencies kept informally, and each constraint with its reason ("pinned
  at 4.x because …"). It points at the manifests for the rest. A project whose manifests say it all
  needs no stack note.
- **Stays out:** a copy of the manifests' dependencies and versions, which goes stale beside them;
  and any history: dates, "updated" entries, test counts, commit lists. Version control holds what
  changed and when, a session's log holds its story, and a decision holds its reasons; Program Clerk
  keeps no change history of its own.
- **Retires:** a fact is replaced in place when the stack changes. A stack written as a log (the
  retirement pass flags one with five or more dated entries, "Updated <day>" lines or headings that
  name a day) is archived whole once, and a current view written in its place, by the project's own
  session, which has its code: write the view to a file, `title:`, `summary:`, a `---` line, then
  its body, from what the code does not record and the old note's last facts of that kind; then run
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/retire.mjs" archive-stack <project> --file <file>`,
  which moves the old note, or every file of its split folder, to `archive/stack-<day>/` and writes
  the view at `stack.md`.

## The rest

The queue moves an item to `queue-archive/` when its work ships; a plan is replaced whole and
carries only open work; logs age out on their own; design, research, and corpus notes are written
once, and a note that replaces one supersedes it.

## Marks

A project's marks are data, a JSON line each in
`projects/<project>/data/notes/marks/<YYYY-MM>.jsonl`:
`{kind, note, heading or commit, day, at, holder}`, the kind `used` (a lesson, by its note and
heading), `implemented` (a decision, by its note and commit), `stale` (a lesson past its first
window), `start` (the day the first retirement pass ran), or `backfill` (the day the existing
decisions moved). `/wrap` writes `used` and `implemented` from its log's header;
`scripts/sweep/retire.mjs` plans a project's retirement from the marks and the session records, and
writes `start` and `stale`. `/sweep` runs it for every project as its last step, and `/sweep retire`
runs it alone.

The first pass starts an existing lesson's clock at the day its heading names, and spreads the
undated ones over the first 90 active days, so they never all come due together. The one-time move
of the existing decisions older than 30 days that no current view cites by number and no live note
links to waits, as every decision's move does, until search can rank the archive with live notes, so
a retired decision still answers "why?"; until then the pass lists them and moves none. Until a pass
runs, marks accumulate and nothing retires by itself.

## Symptoms

A note past its size bound, a stack with dated entries, lessons or decisions past their windows.
Name the symptom, what it costs (a larger read at every session's start, stale lessons in each read
of a piece), and the way out: the command that settles it, or the words to give the agent.

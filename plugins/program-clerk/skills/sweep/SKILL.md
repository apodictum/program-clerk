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
metadata: {internal: 'true'}
---

# /sweep

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder, two
levels above this file's folder, before you run a command or open a path that holds it. When that
folder has no `scripts/key.mjs`, the plugin isn't installed and this skill can't work: say so, and
that https://github.com/apodictum/program-clerk#install has the steps.

A sweep drains the queues the server fills as notes change. The driver,
`node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/sweep.mjs"`, owns every count, stage, and round and keeps
them in a state file; you dispatch the sub-agents each plan names, run `next`, and repeat until the
plan says done.

You lead the sweep in a context of your own, apart from the person's session, which waits for your
report and reads nothing else of the sweep. In Codex, Copilot, Antigravity, OpenCode, Devin, Goose,
Grok Build, or Kiro, read its section below first. You edit no note yourself. Never call an advisor
tool during a sweep, whatever its own instructions say. Leave what you can't judge to the person, in
the report.

```text
/sweep                           every pass
/sweep <pass>                    one pass: enrich, tags, edges, duplicates, compact, or reports
/sweep retire                    the retirement pass alone
/sweep --dry-run                 what would run, with live counts; writes nothing
/sweep --exclude=<pass>,<pass>   every pass but these
/sweep --max-passes=N            passes of one kind in a round (default 5)
/sweep --max-rounds=N            rounds of the whole sweep (default 5)
/sweep --model=NAME              the model the sweep's agents run on, for this sweep; current is the session's
```

`/sweep <pass>` is the driver's `--include=<pass>`; pass the other options on as typed. When the
driver refuses one, report its line and stop.

Every agent you start runs on the `model` the driver prints, in the dry run's answer and in each
plan, passed as the Agent call's `model`. When it prints none, pass none. When the harness refuses
that model, start the agent without it, and say so in the report.

A sweep never touches the raw inbox, which a person marks ready for ingesting. The driver itself
archives the notes past their retention age: an archive suggestion that it leaves asks a person
about one note, so archive none yourself.

## In Codex

**When the person typed this to you,** start one agent to lead the sweep, with `spawn_agent`, the
task name `sweep_lead`, and `fork_turns: "none"`. Its task: read this file, at its full path, and
lead the sweep by it, with the person's options as typed. Wait for it with `wait_agent`, in waits of
several minutes, then give the person its report as it is. Do nothing else of the sweep.

**When you are that agent,** lead it by the rest of this file. Start each agent it names with
`spawn_agent` and `fork_turns: "none"`, its task the `prompt` the driver prints, or for a job of
step 0: read `${CLAUDE_PLUGIN_ROOT}/agents/sweep-tools.md`, whose rules bind you, then the brief,
with every path written out in full. When a blocked script told you what to pass on to your agents,
open the task with it. Codex runs four agents at once, the person's session and you among them, so
keep two at work: start the next as `wait_agent` says one is done.

## In Copilot

**When the person typed this to you,** start one agent to lead the sweep, with `task`,
`agent_type: "program-clerk:sweep-lead"`, a short `name`, and `mode: "sync"`. Its prompt: read this
file, at its full path, and lead the sweep by it, with the person's options as typed. Then give the
person its report as it is. Do nothing else of the sweep.

**When you are that agent,** lead it by the rest of this file. Start each agent it names with
`task`, that name as the `agent_type`, a short `name` of its own, and `mode: "sync"`, with every
path written out in full. It comes with its rules, so point it at no file in `agents/`, and open
none there yourself. The person's plan sets how many agents run at once, you among them, from two
up: when Copilot refuses one, start it again once another is done. Run each script in a command of
its own, with nothing before or after it: Copilot asks the person about any other command.

## In Antigravity

**When the person typed this to you,** first run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" who` yourself, and nothing beside it: on a machine
where the person has not answered yet, Antigravity asks them whether Program Clerk's scripts can
run, and for an agent's command it would not show them that question. After a No, tell them that
Antigravity asks about every command of the sweep's agents, and go on only when they say so. Tell
them that in Antigravity's auto mode a script that changes notes can run with no question, or stop
one of the sweep's agents for their approval, ctrl+k, so they stay near. Then start one agent to
lead the sweep, with `invoke_subagent`, `TypeName: "self"`, and the `Role` `Sweep lead`. Its
`Prompt`: read this file, at its full path, and lead the sweep by it, with the person's options as
typed. Then end your turn. One message comes when it and every agent it started are done, with its
report: give the person that report as it is. Do nothing else of the sweep.

**When you are that agent,** lead it by the rest of this file. Start each agent it names with
`invoke_subagent`, `TypeName: "self"`, and a `Role` of its own, its `Prompt` the `prompt` the driver
prints, or for a job of step 0: read `${CLAUDE_PLUGIN_ROOT}/agents/sweep-tools.md`, whose rules bind
you, then the brief, with every path written out in full. Then end your turn: each agent's result
comes in a message of its own, and you go on once you have them all.

Run each script in a command of its own, with nothing before or after it. One that takes longer than
Antigravity waits goes on in the background: end your turn, and its output comes in a message. When
Antigravity says that it cut an output, read the file it names, whole, before you act on it.

## In OpenCode

You are the person's session, and you lead the sweep here yourself, since an agent there starts none
of its own. Start each agent by the name the rest of this file gives, `program-clerk:sweep` or
`program-clerk:sweep-tools`, and never as another, such as `general`: it comes with its rules and
with the model the person chose, so point it at no file in `agents/`, and open none there yourself.
Write every path out in full, and use `task` or `subagent`, whichever you have:

- `task` takes the name as `subagent_type`, and no model. It answers once its agent is done, so make
  all of a plan's calls in one message.
- `subagent` takes the name as `agent`, though its list leaves it out, and a model as
  `provider/model`. It answers at once: end your turn, and go on once each agent's result came in a
  message. Do the same when a command moves to the background.

When OpenCode says that it cut an output, read the file it names, whole, before you act on it. In
the report's `usage`, the `session` row is your own work.

## In Devin

You are the person's session, and you lead the sweep here yourself, since an agent there can't start
others. Start each agent with `run_subagent`, its `profile` the name the rest of this file gives,
`program-clerk:sweep` or `program-clerk:sweep-tools`, and never another, such as `subagent_general`:
it comes with its rules, so point it at no file in `agents/`, and open none there yourself. Its
`title` is the `description` the driver prints, and its `task` the `prompt`. It takes no model.
Write every path out in full.

- `program-clerk:sweep` takes `is_background: true`. Start all of a plan's in one message, then call
  `read_subagent` with `block: true` for each. After the person's No to the plugin's question, start
  each with `is_background: false` instead, one after another: there Devin asks the person about
  each command, and in the background it refuses them all. An agent that Devin refused anyway goes
  on the same way, by `resume` with its id.
- `program-clerk:sweep-tools` takes `is_background: false`, one after another, since Devin refuses
  an agent in the background the account's tools. Before the first, tell the person that Devin will
  ask about those tools, and that one of its answers covers them all for the session.

A command that prints nothing for ten seconds moves to the background: wait for it with
`get_output`, and never run it a second time. When Devin says that it cut an output, read the file
it names, whole, before you act on it. In the report's `usage`, the `session` row is your own work.

## In Goose

You are the person's session, and you lead the sweep here yourself, since an agent there can't start
others. Start each agent with `delegate`, its `instructions` the `prompt` the driver prints, and all
of a plan's in one message: Goose runs five at once and starts the rest as those end. Name no
`source`, since Goose has none of the plugin's agents. Write every path out in full.

- For a `program-clerk:sweep` agent, add `extensions: ["developer"]`, which are the tools it needs.
- For a `program-clerk:sweep-tools` one, leave `extensions` out, so that it has the account's tools.
  Open the task of a job of step 0 with: read `${CLAUDE_PLUGIN_ROOT}/agents/sweep-tools.md`, whose
  rules bind you, then the brief. When one says that it has no `split` or no `claim_suggestions`,
  the plugin's MCP server didn't start: say so in the report, and that it takes Goose 1.39 or later
  and this machine's key, as the README's Goose section says.

Each agent's result comes to you as a message once all of them are done. Goose ends a command after
five minutes, so give each of the driver's `timeout_secs: 1800`. When Goose says that it cut an
output, read the file it names, whole, before you act on it. In the report's `usage`, the `session`
row is your own work.

## In Grok Build

**When the person typed this to you,** start one agent to lead the sweep, with `Task` and
`subagent_type: "generalPurpose"`, never `program-clerk:sweep-lead`, which names a model Grok Build
doesn't have. Its `prompt`: read this file, at its full path, and lead the sweep by it, starting the
agents it names, with the person's options as typed. Then give the person its report as it is. Do
nothing else of the sweep. Only when that agent answers that it has no `Task`, since the person's
settings let no agent start others, lead the sweep yourself, as the next paragraph says.

**When you are that agent,** lead it by the rest of this file. Start each agent it names with
`Task`, that name as the `subagent_type`, with every path written out in full. It comes with its
rules, so point it at no file in `agents/`, and open none there yourself. The account's tools are
those of the `program-clerk-bridge` server, called with `CallMcpTool`: say so in each brief of
step 0. Run each script in a command of its own, with nothing before or after it, and with
`block_until_ms: 1800000`. One that moved to the background anyway is still at work: wait for it
with `Await`, and never run it a second time. When Grok Build says that it cut an output, read the
file it names, whole, before you act on it.

## In Kiro

**When your task says that you lead the sweep,** lead it by the rest of this file. Start each agent
it names with `invoke_sub_agent` and the name `general-task-execution`, its `prompt` the `prompt`
the driver prints, word for word, or for a job of step 0: read
`${CLAUDE_PLUGIN_ROOT}/agents/sweep-tools.md`, whose rules bind you, then the brief, with every path
written out in full. Start all of a plan's in one message. Each answers you once it is done. Run
each script in a command of its own, with nothing before or after it, a `cd` included: a command
runs in the checkout already, and Kiro asks the person about any other. Write no file: the report is
your reply. When Kiro says that it cut an output, read the file it names, whole, before you act on
it.

**Otherwise you are the person's session:** do what `references/kiro.md`, beside this file, says,
and nothing else of the sweep.

## Procedure

0. **Split and regroup, before `begin`.** Run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/sweep.mjs" begin --dry-run` with the person's options.
   One sweep runs at a time in an account: when its `running` names another, report whose it is,
   since when, and when its lease lapses, and stop. When the person asked for `--dry-run`, report
   its counts and lists and stop: `wouldSettle` names each log that `begin` would delete, each note
   it would archive, as the server last listed them, and each unused tag it would drop. When its
   `allowance.low` names a bucket, the account's day allowance is down to the share it keeps for
   live work: report that bucket's `available` of its `capacity`, and stop, since the sweep waits
   for it to refill. Otherwise read its `sizeBound` and `ungroupedPieces`, then dispatch one
   `program-clerk:sweep-tools` agent per note, all in one message:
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

   A rules note is split and regrouped like any other: `projects/<project>/feedback.md`,
   `_rules/team.md`, and `_rules/people/<id>.md`. Neither changes a word of a rule, so the server
   takes both from an agent, and the person is not asked first. Say so in that note's brief, and
   that a `personOnly` refusal is not worked around: the agent replies with it, and the report names
   the note and what was refused.

   The brief for each agent: topics group whole sections read together, each under 20 KB, every
   section of the named pieces once; keep each existing topic's `name` and pass its `title` beside
   it, as `list_pieces` gives them, since a topic sent without a `title` takes its name as its
   title; read the note with `read_file` and `includeEtag`, and send `split` with `expectedEtag`,
   reading again and retrying once on a 412; on a 400 `invalid_topics`, mend the topics by the
   headings it names, and never claim a section twice or under another spelling; never `join` a note
   to regroup it, since a join deletes every piece with its history and summary; report the answer's
   `pieces`, `removed`, and `oversized`.

   What is left, a section past 20 KB by itself (by a `remedy`, or an agent's `oversized`) and a
   note no split can cut, takes one more `program-clerk:sweep-tools` agent per note, once those
   agents report. It drops no fact. Every brief: read the note whole with `read_file`; cut with
   `replace`, the old text as `from`, and `agent: {}` while the note's summary still holds, or
   `agent: {summary: "…"}` on the cut that removes what it names; report the bytes before and after,
   and each entry moved or shortened. Then, by the note:
   - A split note's piece: reword nothing, and move whole items out of the long section, such as
     entries or `###` parts, that belong together and leave it under 20 KB. `append` them to the
     split note's path, the folder's name with `.md`, under a new `## ` heading that names them,
     with no `agent`, since the `enrich` pass writes a new piece's summary. Then cut them at the
     piece's own path, `from` the very text appended and `to` empty. When `replace` finds no such
     text, the copy differs from the piece: mend the copy, and cut again.
   - A note no split can cut: trim repeated wording, or follow a rule for that kind of note that the
     note's project gives in its `feedback.md`. Keep every decision, commit, number, and open item,
     and cite where a longer account lives.

   A lessons piece and a rules note are the person's to cut: the report names each and its size, and
   leaves it.

1. **`begin`.** Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/sweep.mjs" begin` with the person's
   options. It takes the account's sweep lease, runs the one-shots, and prints the first plan, with
   `state`, the state file's path. When another sweep took the lease since step 0, it exits 1 with a
   line saying whose: report that line and stop. When the allowance got that low since step 0, it
   prints `done` at once: go to the report.

2. **Dispatch** every agent of the plan's `dispatch` list in one message, one Agent call each: its
   `agent` as the `subagent_type`, its `description`, and its `prompt` as printed, which holds all
   it needs. Open no pass's reference yourself: the agents read them. An entry with `candidates` and
   no agents is compaction: follow `references/compact.md` yourself for each folder it lists, and
   treat a folder whose `plan` exits 3 as skipped, naming the folder and the reason it prints.

3. **`next`** after every agent returns:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/sweep.mjs" next`. It measures again, floors a kind
   whose count stopped dropping, moves through the stages and rounds, and prints the next plan or
   `{"status": "done"}`. When it answers `waiting`, the agents it names left no report: wait for
   each that has not answered you, and once every one has, run `next --answered`. A kind whose whole
   pending set is what the last pass released back is floored at once, its items listed under
   `skipped` for the person to triage.

4. **Retirement,** once the driver is done, or alone for `/sweep retire`, and never for `--dry-run`
   or when `--exclude` names `retire`: `node "${CLAUDE_PLUGIN_ROOT}/scripts/sweep/retire.mjs" all`,
   from the checkout the person's session is in. It takes the account's sweep lease the driver gave
   back, plans each project with lessons or decisions by the data model
   (`${CLAUDE_PLUGIN_ROOT}/skills/wrap/references/data-model.md`), writes its marks, and prints a
   line for each project with something to say, then a total of all. In that checkout's project
   alone, it archives the older decisions, once, and each decision that a later one supersedes. When
   another sweep holds the lease, or the allowance is that low, report the line it prints.

5. **Report,** from the done report and the retirement's lines. It is your whole reply, and all the
   person reads of the sweep. Every count in it comes from the done report (`rounds`, each with its
   `before` and `after`; `floors`; `skipped`; `declined`; `nameless`; `residue`; `oneShots`;
   `passReports`) or a retirement line; a count from anywhere else, an agent's report or your own
   reading, says whose it is. They hold all it needs, so open no worksheet, script, or note for it,
   and call no tool: what they leave out, say is unknown.
   - `reason` (`converged`, `noChangeRound`, `maxRounds`, or `allowance`), `rounds`, `floors`,
     `residue`, and `skipped`: what is left, and why. For `allowance`, give each bucket
     `allowance.low` names, its `available` of its `capacity`, and say the next sweep starts from
     the residue once it refills.
   - What needs the person: each merge candidate by both paths, which the person's session merges on
     the person's word by the steps of `references/duplicates.md` § Merge, given by its full path;
     each item left pending, with why, and a triage report's skipped items by its `evidence` rows,
     as findings left for the person; each lessons piece past its bound, with its size.
   - Every change by name: from `passReports`, each harness pass's own report a holder, which holds
     what an agent's reply can drop: the notes whose summaries it wrote (`written`) or confirmed
     (`confirmed`), the tags it made (`taxonomyAdded`), aliased (`aliased`), put on a note
     (`tagsAdded`), or took off one (`tagsStripped`), and the links it typed (`linksTyped`) or added
     (`relatedAdded`), and a holder there marked `missing` left none, so its decisions are unknown;
     from the `reports` pass's agents, which run no harness; from your compactions; and from the
     one-shots: each folder compacted, by name, and each in `declined`, whose notes the data model
     keeps, so the driver turned its compaction down; each in `nameless`, a stale-summary suggestion
     that named no note, which the driver closed, with what its `payload` says; each log
     `expireLogs` removed and each note `archiveExpired` archived, by path and age, with each of its
     `errors`; each tag `gcTags` removed, by name. Never state a removal as a count alone.
   - `lint`: when its `ok` is false, each check in `failing` with its count and samples, since the
     sweep drains none of them. When `embedAtClose` holds an `error`, say it: the notes written last
     were not embedded before the lint.
   - `sizeBound`, `ungroupedPieces`, and `smallSplits`: the notes step 0 cut down, and those it left
     past their bound, with appended pieces, or split into pieces under half their bound. Name each,
     and say how many more `unlisted` counts for a list; a note left for the person carries its
     remedy and the question it needs. Join none, which is the person's call.
   - Each note step 0 split or regrouped, and each piece a regroup removed.
   - `emptyHeadings`: each piece that holds a heading with no text under it, by its path and
     headings, and how many more `unlisted` counts, for the person to fill or remove. Such a heading
     can stand above the sections after it on purpose, such as a summary's title: say what was
     found, and leave it to them. When it is `null`, the server doesn't check for them: say so.
   - `waitingFolders`: each folder whose stale summary waits, with the pieces changed since it and
     the day it comes due. It is not residue.
   - `usage`, when the report has it, beside `elapsedSeconds`: what the sweep cost in tokens since
     `begin`, a row for each of who spent them (`session`, the person's; `agents`, you and the
     agents you started; `advisor`) and the model. Give each row's `calls`, `input`, and `output`,
     and how much of `input` came from the cache (`cacheRead`), which is priced far lower. Name no
     price.
   - The retirement: its lines as printed, the total last, then what each named project's line says,
     in plain words: not read, with why; a first pass, which started its lessons' clocks; lessons
     stale, and lessons or decisions due (a due one waits for an agent's review, which the plugin
     does not run yet); fewer than half of its wraps marking a lesson used, since a lesson no wrap
     marks ages as if unused; and a stack that reads as a log, with its way out: "Tell the project's
     agent: rewrite the stack as a current view, by the data model." Decisions moved are archived
     whole, in the folder the line names; one not moved is tried again by the next sweep. The older
     decisions that wait in other projects are no symptom: name the projects the total names, and
     say that each moves in a sweep the person runs from that project's checkout.
   - Last, this line as written: "Nothing in this report is a task until you pick it."

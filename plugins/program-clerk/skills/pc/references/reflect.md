# /pc reflect

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder,
three levels above this file's folder, before you run a command or open a path that holds it.

It finds what the person keeps telling their agents in this project, and proposes each as a rule
they accept or reject. Typing the command is their yes to the run, so ask nothing before it.

1. **Start.** From the project's checkout, with the person's `--model=NAME`, if any:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/reflect.mjs" start [--model=NAME]
   ```

   Tell the person its `said`, and its `last`, `waiting`, and `open` when they are not empty. With
   `status: none`, stop there. When `last` is empty, this is the project's first run here: add which
   model reads, and that `/pc reflect --model=NAME` picks another, with the trade-off in a sentence:
   a stronger model finds a wish said in different words each time, and a cheaper one mostly finds a
   repeated one.

2. **Read.** Start one agent for each of `readers`, all at once, also when there is one. Leave its
   reference and its pages to it: read here, they cost this session what the agent is there to save.
   When one returns and its `findings` file isn't there, start it again, once, and never read the
   pages in its place. The prompt: read
   `${CLAUDE_PLUGIN_ROOT}/skills/pc/references/reflect-read.md`, with the plugin's folder written
   out, and follow it on the reader's `folder`, writing the file `findings`, both paths whole as
   `start` printed them. Name a `model` only when `start` printed one; with none, the agent runs on
   the person's own choice. When the harness refuses that model, start the agent without it, and
   tell the person.

   - In Claude Code, with the Agent tool and `subagent_type: "program-clerk:reflect"`.
   - In Codex, with `spawn_agent` and `fork_turns: "none"`, then `wait_agent` until each is done.
   - In Copilot, with `task`, `agent_type: "program-clerk:reflect"`, and a short `name` for each. A
     plan can run as few as two agents at once: when Copilot refuses one, start it again once
     another is done.
   - In Antigravity, with `invoke_subagent`, `TypeName: "self"`, and a `Role` for each. Its `Model`
     is a tier, such as `flash`. Each one's result comes to you as a message: go on once you have
     them all.
   - In OpenCode, with `task` or `subagent`, whichever you have, and the agent
     `program-clerk:reflect`. `task` answers once the reader is done, so make every call in one
     message. `subagent` takes the agent by its name, though its list leaves it out, takes a model
     as `provider/model`, and answers at once: end your turn, and go on once each one's result came
     in a message.
   - In Devin, with `run_subagent`, `profile: "program-clerk:reflect"`, and `is_background: true`,
     then `read_subagent` with `block: true` for each. When Devin refused one the file it writes,
     start that one again with `is_background: false`, where Devin asks the person. Devin picks the
     model its agents run on, or `agent.subagent_model` in the person's `config.json` does, so on a
     first run say that in place of `--model=NAME`.
   - In Goose, with `delegate`, the prompt as its `instructions`, and `extensions: ["developer"]`,
     which are the tools it needs. Make every call in one message. Each one's result comes to you as
     a message once it is done.
   - In Grok Build, with `Task` and `subagent_type: "program-clerk:reflect"`, every call in one
     message. Its `model` takes one of the models `Task` lists. Have the prompt say to write the
     file with `Write`, since the account's `write_file` writes a note.
   - In Kiro, with `invoke_sub_agent` and `name: "general-task-execution"`. Have the prompt say to
     write the file with `fs_write`, since the account's `write_file` writes a note. Make every call
     in one message, and end your turn there: each one's result comes to you as a message, and until
     you have them all, run nothing, not even a command that waits. Its agents run on the session's
     model, so on a first run say that the person picks it with `/model`, in place of
     `--model=NAME`.

3. **Merge,** with two readers or more, since each saw its own sessions alone. Read each reader's
   `findings` file, and no page. Where two say the same, keep the better one in its own file, add
   the other's `turns` to it, and take the other out. Two `once` findings of one wish become a `new`
   one, with the fields `${CLAUDE_PLUGIN_ROOT}/skills/pc/references/reflect-read.md` names. Change
   nothing else.

4. **File.** Once every reader returned:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/reflect.mjs" file <run>
   ```

   with the `run` that `start` printed. It can first print rules of other projects that may say what
   a wish does already, with nothing filed: compare them, and run it again with `--same`, as it
   says.

   In Claude Code, it files the rule proposals and the Inbox items, keeps the counts, and removes
   the pages. The other agents mark no paste, so there it files nothing yet, and prints a numbered
   list of what the person's team would read, each with the sentence behind it. Show them the whole
   list as printed and end your turn: each entry with its text and the sentence behind it, by which
   they tell their own words from a paste, and the last line, which says how to answer. Once they
   answered, run the same command again: the script reads their pick from their own latest message,
   which has to be `all`, `none`, or numbers and nothing else. For any other message it files
   nothing, and prints the list again with why: answer what they asked, and show them the list's
   last line again.

   When it says a reader left no findings, let one that is still at work finish. One that returned,
   and that you have started once, start again; after a second time, tell the person that nothing
   was filed, and that they can type the command again, with another model, which ends this run, or
   give it up. Until then, nothing else writes to the account from this session. Once they said to
   give it up, and never by yourself:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/reflect.mjs" drop <run>
   ```

Then show the person every line it printed, each proposal with its address: only they accept a rule.
Change no rule or file because of a finding.

## The model

When the person asks which model to use, or to set one for everyone, the README's section "Which
model the agents run on" has the options, for `/sweep` too, whose key is `sweep`. The account's
default is in the note `_admin/settings.md`, under this harness's name, `claude-code`, `codex`,
`copilot`, `antigravity`, `opencode`, `goose`, or `grok`, and counts for the members who set no
model of their own in the harness:

```yaml
models:
  claude-code:
    reflect: opus
```

Only an admin writes it: offer to propose the whole note with `propose_rule` (its path, an empty
heading, the note with its frontmatter as the body, and its etag as `baseHash` when there is one),
for an admin to accept. A new note's frontmatter carries `agent: {summary: …}`, one sentence on what
the note holds: no agent can add a summary once the admin accepts. The value is a name the agent
tool takes for a model.

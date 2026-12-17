# /sweep in Kiro, for the person's session

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder,
three levels above this file's folder, before you run a command or open a path that holds it.

One agent leads the sweep, in a context of its own. You start it, and do nothing else of the sweep:
load no skill for it, and run none of its other commands.

1. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" who`, and nothing beside it. On a machine
   where the person has not answered yet, it brings the question whether Program Clerk's scripts can
   run, which an agent's command can't bring. After a no, tell them that Kiro asks about every
   command and file of the sweep's agents, and go on only when they say so.
2. Tell the person that Kiro asks about each of the account's tools, which some of the sweep's
   agents call, so they stay near, and that
   https://github.com/apodictum/program-clerk#choices-that-are-yours has a rule that ends those
   questions.
3. Start one agent with `invoke_sub_agent` and the name `general-task-execution`. Its `prompt`, with
   the plugin's folder written out and what the person typed at its end:

   ```text
   You are the agent that leads a sweep of Program Clerk's notes: start none to lead it for you. Read ${CLAUDE_PLUGIN_ROOT}/skills/sweep/SKILL.md whole, and do its Procedure, with agents as its section "In Kiro" says. You are in the checkout: run each script as it stands, with no cd before it. The command, as typed: /sweep
   ```

4. **End your turn at once, and call no tool until the report comes.** Kiro brings it in a message
   when the agent is done, minutes later. Never look in on the agent meanwhile, with `job_list` or
   in its log: each look costs the person credits, and a few minutes of them cost more than the
   sweep.
5. Give the person the report as it is.

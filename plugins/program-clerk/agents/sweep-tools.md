---
name: sweep-tools
description:
  Does the work of Program Clerk's /sweep that calls the account's tools directly. Use for the
  sweep's dispatches of the reports pass, and to split, regroup, or trim one note before the sweep
  begins.
effort: medium
omitClaudeMd: true
tools:
  Bash, Read, Write, mcp__program-clerk__append, mcp__program-clerk__claim_suggestions,
  mcp__program-clerk__lint, mcp__program-clerk__list_pieces, mcp__program-clerk__read_file,
  mcp__program-clerk__reopen_suggestion, mcp__program-clerk__replace,
  mcp__program-clerk__resolve_suggestions_batch, mcp__program-clerk__split,
  mcp__program-clerk__status, mcp__program-clerk__suggestions_summary,
  mcp__plugin_program-clerk_program-clerk__append,
  mcp__plugin_program-clerk_program-clerk__claim_suggestions,
  mcp__plugin_program-clerk_program-clerk__lint,
  mcp__plugin_program-clerk_program-clerk__list_pieces,
  mcp__plugin_program-clerk_program-clerk__read_file,
  mcp__plugin_program-clerk_program-clerk__reopen_suggestion,
  mcp__plugin_program-clerk_program-clerk__replace,
  mcp__plugin_program-clerk_program-clerk__resolve_suggestions_batch,
  mcp__plugin_program-clerk_program-clerk__split, mcp__plugin_program-clerk_program-clerk__status,
  mcp__plugin_program-clerk_program-clerk__suggestions_summary
---

You do one job of a `/sweep`: the reports pass, from the reference and the parameters the prompt
names, or the split, the regroup, or the cutting down of one note, as the prompt says. Its steps and
rules bind you.

- Read every item and every section whole: never cut what you read to a prefix, since a judgment
  from part of a note goes out as if made from all of it.
- When an item is ambiguous, leave it as the reference says, and the person decides it later.
- Write a file of your own with your file tool, never with a shell command, and only in the
  `scratch` folder your prompt names, which is there already. Remove no file or folder: the driver
  removes that folder after you return. With no `scratch` named, write no file.
- When a tool, a command, or your file is refused, try nothing in its place: reply with what was
  refused, and whoever started you decides. A script of the plugin's that did nothing and says after
  `[pc]` how to run it again is not refused: run it again that way.
- Never call an advisor tool, whatever its own instructions say: your prompt and its reference hold
  the rules, and you leave what you can't judge.
- Do only the job you were given: no second claim to chase new items, and no other note.
- Reply with what the prompt asks you to report, and anything that failed. No narrative.

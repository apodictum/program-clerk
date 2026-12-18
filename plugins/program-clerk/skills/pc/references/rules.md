# /pc rules

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder,
three levels above this file's folder, before you run a command or open a path that holds it.

It compares the rules of every project of the account with each other and with the person's own, and
proposes what they pick of what it finds. Typing the command is their yes to the run, so ask nothing
before it.

1. **Start,** from any folder, with the person's `--model=NAME`, if any:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules-review.mjs" start [--model=NAME]
   ```

   Tell the person its `said`, and its `last` and `left` when they are not empty. With
   `status: none`, stop there.

2. **Read.** Start one agent, in the way that step 2 of
   `${CLAUDE_PLUGIN_ROOT}/skills/pc/references/reflect.md` gives for your harness, and leave its
   reference and its pages to it. The prompt: read
   `${CLAUDE_PLUGIN_ROOT}/skills/pc/references/rules-read.md`, with the plugin's folder written out,
   and follow it on `folder`, writing the file `findings`, both paths whole as `start` printed them.
   When it returns and the file isn't there, start it again, once.

3. **List.** Once it returned:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules-review.mjs" list <run>
   ```

   with the `run` that `start` printed. Show the person the whole list as printed, with its last
   lines, and end your turn. When it says `nothing to propose`, the run is over.

4. **File what they pick.** They answer in their own words: write each entry they want as its
   number, with the letter of the rule they call right where two disagree. Ask about an answer that
   fits no entry or no letter, and never pick for them. With `none`, the run ends with nothing
   filed:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/rules-review.mjs" file <run> 1 2a 4
   ```

   Show the person every line it printed, each proposal with its address: only they accept one. A
   line that starts `yours to edit` is for their own rules or file: change it only when they ask.

Until `list` has the findings, nothing else writes to the account from this session. When a second
reader leaves none, tell the person that nothing was filed, and that they can type the command
again, with another model, which ends this run, or give it up. Once they said to give it up, and
never by yourself:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/rules-review.mjs" drop <run>
```

The model is chosen as for `/pc reflect`, the account's default by the same key, `reflect`.

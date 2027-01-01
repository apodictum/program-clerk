# program-clerk — AI Agent Rules

## Project identity

The public marketplace for Program Clerk's plugins, and the `program-clerk` plugin itself: the MCP
connection to an account, the hooks every session runs, and the skills. The server is a separate,
private product; nothing here is server code.

What each harness loads:

- **Claude Code:** `plugins/program-clerk/`, whose manifest names `hooks/claude.json`; its MCP
  server is `.mcp.json`.
- **Grok Build's `grok`:** the copy Claude Code installed, by `.grok-plugin/plugin.json`, which
  names `hooks/grok.json`.
- **Antigravity:** the same folder, by `.antigravity-plugin/plugin.json`, with `hooks.json` and
  `mcp_config.json` at the plugin's root, which Claude Code ignores.
- **Codex:** the same folder, from Claude Code's marketplace, by `.codex-plugin/plugin.json`, which
  names `hooks/codex.json`.
- **OpenCode:** `plugins/program-clerk/opencode.mjs`, which the repository's `package.json` exports
  as `"."` and `"./server"`, from a Git spec of the repository. OpenCode 2's terminal runs
  `opencode-tui.mjs` beside it, exported as `"./tui"`.
- **Goose:** the whole repository, by `.goose-plugin/plugin.json`, which starts the plugin's MCP
  bridge, and `hooks/hooks.json` at the root.
- **Kiro:** `agent-plugins/program-clerk/`, a package on the Agent Plugins 1.1 standard with its own
  `plugin.json`, `hooks.json`, and `mcp.json`, and copies of the plugin's `scripts/`, `skills/`, and
  `agents/`, whose rules the sweep's agents read there.
- **Copilot CLI, and the GitHub Copilot app and VS Code's Copilot, which run its runtime:**
  `copilot/program-clerk/`, with copies of `scripts/` and `skills/`, by
  `.github/plugin/marketplace.json`, which it reads before `.claude-plugin/`'s. Its hooks are in
  `com.github.copilot/hooks/hooks.json`. Copilot runs a root `hooks.json` beside them, so its
  package has none, and Kiro's can't be its package. VS Code carries a build of the runtime of its
  own, on which `vscode.sh` runs the plugin.
- **Devin:** `devin/program-clerk/`, with copies of `scripts/` and `skills/`. Devin runs a plugin's
  `hooks.json` and `hooks/hooks.json` both and injects the `AGENTS.md` at its root into every
  session, so neither the repository's root nor another harness's folder can be its plugin.

## Critical rules

### Text and code

- **The plugin's scripts use Node's built-in modules only.** Claude Code copies the plugin's folder
  and runs no `npm install`. The repository's `devDependencies` serve the tests, the benchmarks, the
  formatter, and the linter.
- **Skills, scripts, and tests hold no quote of a person, no decision, question, or arc number, and
  no prose their reader doesn't act on.** `tests/test-checkout.mjs` checks the quotes and the
  numbers. No shipped text names the product's earlier name or a machine.
- **Lines a session reads start with `[pc]`.**
- **A skill's `metadata` holds text alone,** `'true'` and never `true`, as the Agent Skills standard
  says: Copilot loads no skill that breaks it, and tells the person only how many failed.
- **Split text on `/\r?\n/`**, never on `'\n'`: the tests run on Windows.
- **The packages' `scripts/` and `skills/` are copies, and Copilot's and Devin's agent files are
  written from the plugin's** (`copilot-agents.mjs`, `devin-agents.mjs`), as is Devin's `/sweep`
  skill. Change the plugin's, then run `npm run packages`; `tests/test-agent-plugins.mjs`,
  `tests/test-devin.mjs`, and `tests/test-copilot.mjs` fail while a byte differs.
- **claude-config reads some of the plugin's files from the installed copy.**
  `tests/test-claude-config.mjs` pins each file, export, and command line it takes. Change one of
  those together with claude-config's readers and its own test, before the release that carries it.
- **Every call sends `User-Agent: program-clerk-plugin/<version>`,** the version from the package's
  own manifest, and a hook or a script of another harness than Claude Code names it after,
  `program-clerk-plugin/<version> (antigravity)`. Bump every manifest's version with a release;
  `tests/test-harness.mjs` holds them equal.
- **The README's Install section is linked from the docs**
  (`docs.programclerk.dev/setup/other-agents/`, from `apodictum/web`), by its heading and by its raw
  copy on `main`, whose agents follow the `### In <agent>` subsections. Before renaming that
  heading, the subsections' form, or the file, or moving the default branch, move apodictum-web's
  links, by a queue item there or a handoff to `repo:github.com/apodictum/web`. The same page gives
  an agent without the plugin the steps that find a project, so a change to them is made in both.

### Hooks

- **Every hook fails open.** An unreachable server, an answer it can't read, a git that does not
  answer, or a folder outside a checkout means no output and exit 0, but for the rules, whose start
  hooks then give the last ones kept (`lib/kept-rules.mjs`). A missing key means the same, except
  that `brief.mjs` says so in one line, in the harness's own steps (`noKeyLine`). The gate blocks an
  edit in the plugin's state folder (`isInStateDir`), with no key saved too, an edit under a lease
  another holder has, and a tool that writes to the account while a `/pc reflect` or a `/pc rules`
  is open.
- **The plugin lets no reader of an open `/pc reflect` or `/pc rules` write to the account:** the
  hold is on the whole session, from the run's `start` until `file`, or `list` of `/pc rules`, first
  has every reader's findings, or `drop` (`lib/reflect-hold.mjs`). The run's `run.json` is the one
  record of it, so a `file` that stops for a missing reader ends nothing.
  - A refusal names no command, since a refused agent runs the one it names, and `drop` takes a
    message that the person typed since the run began.
  - The gate refuses the account's tools in Codex, Antigravity, Kiro, and grok. A port whose readers
    have them gives `account_tool` in its payload, and matches those tools in its hooks file.
    Copilot's hooks file stays without one, since a hook that fails there refuses the call.
  - The plugin's scripts refuse by `request` (`lib/http.mjs`), in Codex, Antigravity, Kiro, and
    Goose: a port whose readers have a shell says `readersHaveShell`. grok's have none, by the
    agent's own list of tools. A script writes through `request` alone, and one that reads by a POST
    adds its route to `READ_ROUTES`, with its query where the same route writes without it.
  - `READ_TOOLS` (`lib/skill-tools.mjs`) copies what the server marks `readOnlyHint`; a tool it
    doesn't name is refused. Add each new one that only reads.
- **A hook's calls stop by `HOOK_BUDGET_MS`, under its 5 s timeout.** The exceptions are
  `digest-prepare.mjs`, `digest.mjs` on `/pickup`, and `pair.mjs` on `/pc pair` at 60 s, and
  `key-renew.mjs` in the background at 30 s. A forge's collection stops at `COLLECT_CAP_MS`; a
  busier repository is read with `/pc collect`. `digest.mjs` and `pair.mjs` leave every other prompt
  before their modules load.
- **Each of the plugin's files that a hook loads costs about a millisecond, at every tool call or
  prompt.** So a hook that runs that often imports only what its common path uses, and the rest with
  `import()` where it is used: `call.mjs`, never `http.mjs`, and no reader of a harness's files, of
  which `harness.mjs` loads the process's own (`loadHomes`). `tests/test-hook-loads.mjs` holds it.
- **Claude Code cuts every SessionEnd hook at 1.5 seconds,** whatever its `timeout`. An end hook's
  calls stop by `SESSION_END_BUDGET_MS`, and it keeps what it must deliver on the machine
  (`pending-release/`, `pending-end/`), for a session start to send, before it calls or opens a
  transcript, which can run to hundreds of megabytes.
- **A hook reads its folder from the payload alone.** The adapter gives `cwd` as text, `''` for
  none, and `topOf('')` is `''`: Antigravity runs a hook in the plugin's own folder, which
  `process.cwd()` or `git -C ''` would read as the session's checkout.
- **A hook never waits out an outage; a script does.** The hooks' `call` remembers an outage once
  its budget has no more tries, and tries once while the mark stands; a script's `request` waits
  until the outage's first failure plus its window. One rule, `repeatable` in `lib/call.mjs`, says
  what both send again: a 502, 503, or 504 by its error's `next` and `applied`, else by the lists of
  codes, a balancer's 503, which has none, included. A 500 is final whatever it says. No 502, 503,
  or 504 ends the outage, but for a suspended account's. After a lookup with no answer, a tool call
  checks the lease once a minute, and an edit each time, so the gate is back when the server is.
- **A script's `request` gives up on silence, however long the answer takes.** On a call that runs
  for minutes the server sends a space every 15 s until its JSON; when the work fails by then, the
  200 ends blank, which `request` gives a write's caller as no answer.

### How each harness takes a hook

Every handler has an explicit `timeout`, except the Agent Plugins package's, whose format has none.
`lib/harness.mjs` says what each payload and answer looks like.

- **What a session lacks until the person acts shows on their screen too,** where a start hook can
  reach it: no key or a refused one, a suspended account, a Node.js too old for the plugin, no git,
  or another holder of the checkout. The hook gives `tellStart` a text from `lib/on-screen.mjs`
  beside its lines, short and with the next step, and the adapter's `context` takes it as
  `display.plain`. Claude Code and Codex show it as `systemMessage`, and OpenCode in a toast; Goose
  shows the person every line. No other agent has a way: Copilot and Devin take `additionalContext`
  alone, grok ignores a start hook's output, the Agent Plugins format is closed, and Antigravity's
  `errorMessage` marks the turn as failed. `sessions.sh`, and `STAGE=sessions` of `codex.sh`, see it
  on the screen. Where the Node.js is too old for the adapters to load, `hooks/brief.mjs` answers by
  `oldNodeAnswer` (`lib/needs.mjs`), to which a port adds its form.
- **Claude Code:** exec form, `"command": "node"` with the script in `args` under
  `${CLAUDE_PLUGIN_ROOT}`, so it runs the same under Git Bash, PowerShell, or no shell. Name no
  event newer than the ones `hooks/claude.json` has: Claude Code 2.1.250 runs none of a file's
  hooks, the edit gate's included, when it doesn't know one of its events.
  - It puts a file's path in place of any hook text over 10,000 characters, on the screen as in the
    context, each text counted by itself. So `hooks/digest.mjs` cuts its two copies to the adapter's
    `contextMax` (`lib/fit.mjs`) and keeps the whole digest beside the prepared collections. Several
    hooks of one event show in the order they finish.
- **grok** takes the same form, in `hooks/grok.json`: Claude Code's hooks with no `async` and no
  `statusMessage`, each of which it reports as an error at every start, and without the ones on
  `/pickup`, whose digest it cuts to a few hundred characters and keeps from its model. Change the
  two files together; `tests/test-harness.mjs` holds them. With `GROK_HOOK_EVENT` in the environment
  and no `--harness=`, `harnessOf` takes its adapter. Only a tool result's `additionalContext`
  reaches its model, so a start hook says its lines through `tellStart` (`lib/lease.mjs`), and
  `after-tool.mjs` hands them over. Its hook gets an edit's path as the model wrote it, so the
  adapter puts the home folder in place of a `~` that opens one, as grok's edit tools do.
- **Antigravity:** one command line, run from the plugin's folder,
  `node ./scripts/hooks/<name>.mjs --harness=antigravity`, with no quotes, since `cmd.exe` skips a
  line with double quotes. `after-tool.mjs` runs on `PreInvocation`, whose answer reaches the model.
  The gate refuses by a `deny` with exit 0, and prints nothing to allow.
- **Codex** drops `args`: one string a handler,
  `node "${PLUGIN_ROOT}/scripts/hooks/<name>.mjs" --harness=codex`, with `commandWindows` naming
  `%PLUGIN_ROOT%`. Every answer is JSON, since a plain one that opens with `[` fails.
- **Devin** drops `args` too: `node "${PLUGIN_ROOT}/scripts/hooks/<name>.mjs" --harness=devin`.
  Context reaches its model only as JSON whose `hookEventName` names the event. It puts a typed
  command's arguments after the skill's whole text, and leaves `${CLAUDE_PLUGIN_ROOT}` in it, so
  `skill-folder.mjs` says both as a skill comes in. A model can still run a script by the variable,
  so `own-scripts.mjs` writes the folder into that call (`withFolder`, `lib/consent.mjs`) and
  answers for the command as changed, which is the one that Devin then asks about and runs. Its hook
  gets an edit's path as the model wrote it, as grok's does, so its adapter reads a `~` that opens
  one as the home folder too.
  - It stops waiting for a command ten seconds after its last output, and after 30 in all when the
    call names no time, and then only `get_output` reads it. So `own-scripts.mjs` gives each
    script's call the longest wait (`consent.adds`), and a script that waits for the server prints a
    line on the way (`at-work.mjs`).
  - An agent whose profile lists its tools gets none of an MCP server's and no `get_output`, by any
    name, and one with no list every tool, about 5,000 tokens more at each call. So `devinAgent`
    gives a list to each agent but the one that calls the account's tools.
- **Goose:** `node "${PLUGIN_ROOT}/plugins/program-clerk/scripts/hooks/<name>.mjs" --harness=goose`
  through `sh -c`. No output reaches its model; a start answers `{"banner": …}`, which the person
  sees, and other events print nothing.
- **The Agent Plugins package:** closed objects,
  `{"command": "node", "args": ["${PLUGIN_ROOT}/scripts/hooks/<name>.mjs", "--harness=agent-plugins"]}`.
  Its adapter takes an edit's targets from the standard's `file.modify` profile alone, which a
  client may not send. Before the package's root `hooks.json` serves another client, run that
  client's stage, and see each of its edit tools carry the profile and an edit go through when the
  hooks' `node` fails, as `kiro.sh` does.
  - Kiro gives its model a typed command as it stands, with no skill's text, and a loaded skill with
    no path. So `skill-folder.mjs` names the skill to load, the page for the word typed after it,
    and the plugin's folder, and, since the format's hooks match no tool, `after-tool.mjs` says the
    folder for a skill the model loads. For `/sweep` it names a page instead (`inPlace`), the few
    steps of the person's session: a small model given the whole skill led the sweep itself.
- **Copilot CLI:**
  `{"type": "command", "exec": "node", "args": ["scripts/hooks/<name>.mjs", "--harness=copilot"], "cwd": "${COPILOT_PLUGIN_ROOT}", "timeoutSec": 5}`.
  A `preToolUse` hook that fails refuses the call there, so each runs through a shell that exits 0
  whatever `node` did (`"bash": "… || true"`, `"powershell": "…; exit 0"`), and the gate matches the
  adapter's edit tools alone.
- **OpenCode runs no hooks file: `opencode.mjs` runs each hook on its events,** as
  `--harness=opencode-1` or `--harness=opencode`, with a payload in Claude Code's shape.
  - The entry is one default export and nothing else, since OpenCode 1 loads every function a module
    exports as a plugin, and it stays named by the root `package.json`.
  - `setup()` does nothing where `ctx.tool` or `ctx.event` is missing, since OpenCode 1 calls it
    too.
  - Paths stay in Unix form (`unixOf`), joined with `path.posix`; the platform's `isAbsolute` alone
    sees a drive letter.
  - Per-session state keeps `SESSIONS_KEPT` sessions.
  - The payload of a start and of the gate names the other sessions of the same OpenCode in
    `beside`, `{id, idle}`: version 1 says it by `session.status` events, version 2 by a session's
    `time.busy` and `time.idle`. One whose agent works is not idle, and one whose state is unknown
    is left out.
  - A session that the person deletes lets its lease go, by OpenCode's `session.deleted`: version 1
    gives it to the `event` hook, and version 2 to `ctx.event.subscribe`, whose stream the plugin's
    cleanup ends. `STAGE=sessions` of `opencode.sh` deletes one that holds the checkout.
  - Claude Code alone writes out `${CLAUDE_PLUGIN_ROOT}` in a skill's text, so the glue does it
    (`withFolder`) in a skill, in an agent's prompt, and in a file under `skills/` that the read
    tool opens. An agent that reads one by a command still sees it as written.
  - OpenCode 1 ends a command at two minutes, so the glue gives one that runs a script of the
    plugin's ten.
  - An agent may call the tools its file names alone (`agentsIn`), since OpenCode sends the rest
    with every request, and with `skill` the list of every skill on the machine. Version 1 sends the
    tools of every MCP server too, so `configure` denies an agent those, and the person's session
    the ones that only the sweep's agents call. Version 2 lets an agent call the account's through
    `execute`, so the glue denies those there too. In each, one rule denies all of the account's,
    and the named ones are allowed after it: a list of the others goes stale as the server's `core`
    changes. The person's own rules win over what the glue allows.
  - A start hook's text for the screen (`display.plain`) comes to the glue as `{context, screen}`,
    to which the glue adds a missing Node.js, and shows in a toast, which holds 60 columns for a few
    seconds. Version 1's server part shows it; version 2's sends it as an RPC event to the terminal
    part, which shows it only where that session is open. `STAGE=screen` of `opencode.sh` sees it on
    each version's screen.
  - OpenCode 2 runs plugins in one background service a user, which keeps the environment of the run
    that started it.
  - `PROGRAM_CLERK_OPENCODE_LOG` names a file for the glue's record of each registration, start, and
    gate.
- **A script learns its session from `sessionOf` (`common.mjs`),** which reads the variable each
  harness gives the agent's shell. A harness's port adds its variable to `SESSION_VARIABLES`
  (`harness.mjs`), by which `callerOf` also names a script's harness to the server and gives its
  claims that harness's lease, and `sessionTagOf` says how its ids are cut. Devin gives its
  process's trace alone, which its start hook maps to the session (`markTrace`); after a `/clear` it
  gives none, so `own-scripts.mjs` adds `DEVIN_SESSION_ID` to a call that runs a script of the
  plugin's (`lib/session-name.mjs`), and the person sees it in Devin's question.
- **An agent's call is its session's, whatever id it carries:** the gate would refuse the agent's
  edits otherwise. An adapter's payload gives the session as `session_id` and the agent as
  `agent_id`. Where the harness keeps the link in its own files, `sessionOfId` finds it, for a
  script in the agent's shell too (`copilot-home.mjs`, `goose-home.mjs`, `grok-home.mjs`). An agent
  there can have started that one, so a lookup goes up to the session itself.
  `tests/test-agent-edits.mjs` has a row a harness: a port adds its own, from a real run.
- **What outlives a hook is a process of its own, with no output kept:** the renewal on a harness
  with no background hook (`key-renew.mjs --detached`), and the listener `/pc pair` leaves
  (`pair-listener.mjs`), which ends at the hand-over, when its pairing is replaced, or after
  `PAIRING_WAIT_MS`.

### A sandbox around the agent's commands

Codex and Antigravity run the agent's commands with no network, and let them write in the checkout
and the temp folder alone, Antigravity in the cache too. Antigravity hides the state folder, the key
in it included. Their hooks run outside.

Copilot CLI's own sandbox, which a person turns on, holds the hooks and the MCP server too, and
hides the state folder from them, so the plugin does nothing there. The README says so.

- **An adapter's `sandbox` says the harness has one,** and how the agent asks the person to let a
  command out. In such a harness, `request` stops before its first call and says how to run the
  command again (`stopInSandbox`, `lib/sandbox.mjs`), and so does `keyedConnection` before it says
  that there is no key. A script that writes in the cache or the state folder before its first
  request calls it first.
- **In Antigravity, the plugin's hook asks once** and then runs its scripts outside, as the next
  section says. In auto mode, which a personal account starts in, Antigravity may still ask about
  one it judges irreversible, such as a script that writes notes, though not each time, so no text
  of the plugin's promises that question. No answer of a hook's prevents it: `permissionOverrides`
  adds a question. Only an allow rule of the person's does, by its docs.
- **In Codex, the person saves one rule, for the launcher `run.mjs` in the state folder,** which a
  session's start keeps (`lib/launchers.mjs`). It runs what `isLaunched` takes, in the checkout on
  record as the one the session opened in. Add a script there only when no argument of it names a
  folder to work in, the key, or a file to write or to delete outside the temp folder.
- **The launcher never asks git where it is:** a repository the agent makes can name any folder as
  its work tree, and git runs the programs a repository's configuration names.
- **A file whose text names another file is one the scripts made.** `isLaunched` takes a
  `--worksheet` or a `--plan` in the sweep's folder of the cache alone, read from the folder the
  script runs in. Antigravity's sandbox lets an agent write in the cache, and a script that the hook
  let out reads what the sandbox hides. So a script checks a path that such a file names before it
  acts on it (`isFromAgentFolder`), and writes a file back where it read it.
- **What an agent writes for a script to read goes in an `agentFolder`,** which is in the temp
  folder there and where an adapter says `readsInTemp`, in the one folder of it that `tempFolder`
  names where the harness asks about the rest. A skill whose agent writes such a file by itself has
  it ask `folder.mjs` for the folder, never `mktemp`, whose folder Copilot and OpenCode 1 ask about.
  What a script writes stays in the cache, but for what an agent opens by itself: pages go in a
  `pagesFolder`, and a sweep's lists in its scratch folder.

### One question for the plugin's scripts

Copilot CLI asks twice about each script call and never offers to remember `node`. Antigravity's
sandbox holds each script, and what it remembers is one exact command. Devin asks about each script,
what it remembers is any `node` command, and it refuses an agent in the background with no question.
Kiro asks about each script, each file outside the checkout, and each skill it loads. So
`own-scripts.mjs` puts one question in their place (`lib/consent.mjs`), and an adapter's `consent`
holds the harness's side: the question, whether someone can answer it, and the answer's form.

- **It answers for one plain call of a script `isLaunched` takes,** from this copy of the plugin, in
  a checkout, whose file arguments are in the checkout, the temp folder, or the cache. `wordsOf`
  reads a command only as Bash would, and gives null for the rest.
  - A call can carry more than its command, such as a folder to run in. An adapter gives the command
    only where it knows every argument (`copilotCommand`, `plainCommand`, `kiroCommand`,
    `agyCommand`), so a new one leaves the call to the harness. Antigravity's are
    `AGY_COMMAND_ARGS`, which `STAGE=limits` of `agy.sh` holds to what Antigravity declares.
- **It asks only where a person would see it** (`canAsk`). In a headless run and in Copilot's
  autopilot, the harness takes a hook's question for a refusal, and Antigravity, set to ask nothing,
  runs the command as if it had a Yes.
  - Copilot documents no sign of a headless run, so the session's log must show two signs that a
    person is there (`copilot-home.mjs`). The logs of the GitHub Copilot app's sessions and of VS
    Code's chats have neither the terminal's name nor its message ids, so the hook stays silent
    there, and `/pc reflect` finds no message.
  - Antigravity's files say what was typed, and not whether it asks, so `agy-home.mjs` reads the
    CLI's own process above the hook: in the foreground of a terminal, with no flag that prints and
    ends or asks nothing, and no such setting.
  - For an agent's call, Antigravity shows the person the command and leaves the question out. So
    the hook stays silent there, and a skill whose agents run scripts has the session run one first.
  - With a sign gone, the hook stays silent. Run `STAGE=questions` of `copilot.sh`, and
    `STAGE=limits` of `agy.sh`, on each new version: they fail when a sign changes.
- **A rule of the person's wins over the hook's answer, and over its question.** A harness can let a
  hook's answer go past one, so an adapter's `yields` says that one could cover the call, and says
  it too where nothing can tell. The hook then stays silent.
  - In Copilot, it is a `--deny-tool`, which the CLI's own process has on its command line.
  - In Antigravity, it is a `command(…)` rule: some accounts hold it to the commands in the sandbox
    alone, and the hook's answer takes a script out.
  - In Kiro, it is an `ask`, in the person's permissions or in an agent's.
  - The harness holds the rest over the hook's answer by itself: an administrator's rules in Copilot
    and Kiro, `unsandboxed(…)` in Antigravity, a `deny` in Kiro, and a `deny` and an `ask` in Devin.
  - Before a port's hook answers for the person, see their `deny`, their `ask`, and an
    administrator's rule stand over a kept Yes, each beside a command that isn't ours. On each new
    version, `STAGE=questions` of `copilot.sh` and `kiro.sh`, and `STAGE=limits` of `agy.sh`, check
    the person's.
- **The README's Permissions section says what the plugin answers for the person in each agent, and
  what it reads of the agent's.** A change to either changes it. What would help but is the person's
  to decide, such as an allow rule for the account's tools, goes there with its exact steps, tried
  in a real run: the plugin never sets it. An agent matches a rule by its text, where a `*` in a
  path takes `..` too, so the README offers none with one: `tests/test-checkout.mjs` checks.
- **In Devin, a hook has no question of its own, so it has the agent ask one.** At the first script
  Devin would ask about (`PermissionRequest`), the hook stops the call with the question, which the
  agent asks by `ask_user_question`. The Yes is read from the answer Devin writes
  (`tool_response.output`), to that question word for word, and from then on `PreToolUse` approves.
  - It asks only for a call whose nearest message above, in Devin's database, came from the terminal
    (`canAskInDevin`): a headless run cancels a question, and an agent has no tool to ask one.
  - A call can carry variables, another shell, one that is open, or a folder. `plainCommand` gives a
    command only with none of the first three, and `isOurs` takes a folder in the session's checkout
    alone.
  - Run `STAGE=reflect` and `STAGE=sweep` of `devin.sh` on each new version: they fail when the
    question doesn't come once, and the second when an agent loses a page or a slow command's
    output.
- **In Kiro, the agent asks in its reply, and the person types the answer.** The hook stops the
  first script with the question, which stands last in its reason, since a model repeats what
  follows it. The prompt hook (`--after`) takes a typed `yes` alone, where the last thing the
  session said asks our question and no other (`answerInKiro`, `kiro-home.mjs`), and tells the agent
  to go on, after a no too.
  - It asks only for a call in the session's own record, for a message typed at the prompt
    (`canAskInKiro`): an agent's call comes under its session's id. Kiro can write a call down after
    its hook ran, so in a session that started no agent, each call is its own.
  - A call that carries more than a command, a folder, and how long or where to wait gets no answer
    (`kiroCommand`).
  - It asks nothing where the person lets Kiro go on without asking (`asksNothing`):
    `approve-for-me` or `allow-all` among the policies in a `permissions.yaml`, `/tools trust-all`
    typed in the session, or `--trust-all-tools` on the terminal's process.
  - Run `STAGE=questions` of `kiro.sh` on each new version: it fails when the question doesn't come
    once, or a yes leaves one of Kiro's. `STAGE=sweep` lists what Kiro asked about and what it cost:
    watch it, and stop it when the session looks in on its agent.
- **In Copilot, Devin, and Kiro, the same Yes covers a write whose every file is in a folder
  `agentFolder` made** (`isInAgentFolder`), by its real path. A patch names its files in its text
  alone, so `lib/patch.mjs` must read every header that Copilot's parser takes: it trims a header,
  and ends a line at a bare carriage return. In Devin the hook takes `write` and `edit` alone, since
  nobody has seen what its `apply_patch` sends. Antigravity asks nothing about a file in the temp
  folder.
- **Only the Yes to its own question is kept,** by the call's id, once a session. A question whose
  words change to cover more keeps its answer in a file of a new name, so an old Yes never grows. A
  new script within the launcher's limits is covered by the words as they stand.
- **Copilot and Devin ask about no read in the checkout, the plugin's own folder, or the temp
  folder.** Kiro asks about each outside the checkout, so there the Yes covers a read of the
  plugin's own files and of a run's pages (`isOwnRead`), and a load of its skills. Copilot asks
  about a read elsewhere, about each file written outside an `agentFolder`, and about a command that
  does more than run one script. So a skill tells its agents there to run each script alone, and to
  write with the file tool.

### What is read, and what an outage means

- **git opens no submodule by itself, in any harness.** A submodule's `.git` is a file that an
  agent's edit can point at a repository of its own. A status takes `STATUS`, and a read inside a
  submodule the `as` that `submodulesOf` gives (`checkout.mjs`), or `heldSubmodules` for one that no
  `.gitmodules` lists (`handoff-cli.mjs`), which names the repository the checkout's own `.git`
  keeps.
- **A git that does not answer never reads as "none".** `checkout.mjs`'s `git` takes an exit status
  as git's answer, except where the config names an origin, and where git refuses a repository that
  is there, such as another user's (`topOf`); any other failure gets one more run with twice the
  time, and then a throw. A hook then fails open, and a script stops and says what git did. One
  failed git read fails `drift.mjs`'s whole snapshot, so no report shows and no baseline is written.
- **A script's read that fails never reads as "none" either.** Only a 404 means that there is no
  such note, file, or list. A script reads what may be missing through `strictly` (`lib/http.mjs`),
  which rejects any other failure, and says what could not be read; a hook fails open.
- **A list whose rest would change what a script does is read to its end,** by `everyPage`
  (`lib/pool.mjs`): the server caps a page, and one can hold fewer items than were asked for.
- **A service outside the machine that does not answer is said, and its last record kept.** With
  npm's registry down, `drift.mjs` compares no npm versions, the baseline keeps those it recorded,
  and a line says so. Only a 404 means a package has no versions.
- **So are the rules.** `rules.mjs` and `account-rules.mjs` keep the text each start gave, a file a
  key, a kind of rules, a place, and an agent, and a start in an outage gives it under a line that
  says from when. Such a start is not marked as given, so `/pickup` gives the current ones. A
  refused key or a suspended account is no outage, and gets none. What the account no longer has is
  forgotten at the next start, the rest after `KEPT_RULES_MS`, and all of it by `key.mjs remove`.
- **A bulk pass leaves the account's live reserve to live work.** Before a script starts a run of
  many reads or writes, it reads `GET /system/status`'s `allowance` (`lib/allowance.mjs`), and stops
  when a bucket's `available` is at or under `liveReserve` of its `capacity`. A skill that runs such
  a pass through the tools says the same with `status`. It reads a list through `pool`
  (`lib/pool.mjs`), never with a `Promise.all` over it, and one project after another: past a burst,
  the server refuses calls of the whole account.
- **A forge's list of threads that fails ends its collection,** with nothing stored, since the next
  one starts where the stored one ended (`openCollection`, `lib/github.mjs`). Any other part that
  fails keeps what the baseline holds (`section`), and one never read yet is named in the snapshot's
  `unread`, which `diff` compares with nothing. The parts stay objects, since claude-config walks
  them. The parts are read side by side, and one gate holds a collection's calls (`gated`,
  `lib/pool.mjs`): `CALLS_AT_ONCE` for a person who waits, and one at a time for a sweep.
- **A link to the account's pages names the app `GET /system/app` answers with** (`appOf`); any
  other answer leaves the page named with no link, never an address guessed from the API's.
- **Every folder the plugin keeps on the machine has a bound.** A folder that gains a file a
  session, a key, or a handoff is pruned by age with `pruneOlder`, where it is written or at session
  start; a session's own files last `SESSION_FILES_KEPT_MS`. `pending-release/` and `pending-end/`
  are drained by session starts, and `renewing/` is emptied at each renewal that lands. Never prune
  the state folder's root, where the person's `key` lives, or `forges/`.

### Projects and leases

- **A project comes from the server, through `lib/project.mjs` alone.** `identityOf`
  (`checkout.mjs`) says what a checkout is found by: the first line of `.program-clerk/project`, the
  address of its origin, or its folder's name. Out of reach with nothing kept, there is no project,
  and the folder's name never stands in. The address is recorded before the first write of a command
  the person runs (`recordProject`), never by a hook, whose records wait on the machine until the
  account has the project, and never while the project is undecided: only the person says whether
  this is the same project.
- **An address has one form, and every side computes it alike:** `addressOf` here, the server's
  `src/records/project-identity.ts`, and claude-config's lease gate for shell commands. Change it in
  each; their tests' lists of forms hold it.
- **The lease key's form follows the mode,** `leases` in the account's `_admin/settings.md`, which
  only an admin writes; no other note's value counts. Repository mode: `repo:<remote>`; checkout
  mode: `repo:<remote>@<host>:<path>`; no remote: `repo:<host>:<path>`. `<remote>` is `addressOf`
  the origin, `<host>` the short host name, `<path>` the checkout's real path with forward slashes.
  The handoff address is `repo:<remote>` in both modes. In repository mode a linked worktree is
  outside the lease (`outsideLease`).
- **A queue item's lease is `item:<project>/<item file>`** (`itemResource`): `queue.mjs take` claims
  it, `after-tool.mjs` renews it, and `release`, `archive`, and `lease-release.mjs` let it go.
- **A queue item's blocker is the path of an open item,** so it lifts when that item's note moves to
  the archive. Read `blocked_by` through `withOpenBlockers` (`queue.mjs`), never as it stands.
- **A session's lease lives as long as its adapter's `lease` says.** A harness with no session-end
  event sends `ttlSeconds` with its claims and renewals, since a renewal without it resets the lease
  to the server's default.
- **A session judges its lease by files of its own,** the claim's token and the renewal's stamp,
  each named by the holder and the resource. The record of who holds a resource is the whole
  machine's, and any session's lookup writes it. A session that was told another holds its checkout
  (`markSubordinate`) is told once it holds it (`heldNowLine`).
- **An idle session's lease passes to the one the person works in,** at that one's start and at its
  edit in its own checkout (`takeFromIdle`, `lib/lease.mjs`), by the server's `/leases/transfer`,
  which moves it in one step. The session that lost it learns at its next tool's result, and takes
  it back the same way. Queue items it took stay its own. An edit from another checkout goes through
  and moves no lease, and the idle session is told of it (`noteEdits`).
  - Both are sessions of one harness on one machine. A session's file in the cache names its
    harness, and `lib/idle.mjs` asks the harness's own files whether the session, or an agent of
    its, is at work: each reader's `isIdle` says true, false, or undefined where nothing does, which
    leaves the lease. A record in a form the reader doesn't know is undefined, never idle.
    OpenCode's glue answers by itself, in `beside`.
  - Kiro's agents, Devin's, and grok's work on in the background after the turn that started them,
    so their `isIdle` reads the agents' records too.
  - Closing the terminal's window ends a session in Claude Code and grok, and fires no hook in Devin
    and Goose, nor does quitting the GitHub Copilot app, so there a closed session is handed over as
    an idle one.
  - No hook says it: `Stop` comes for no stopped turn in Antigravity and Kiro, Kiro sends one for an
    agent too, and a hook added to Codex's file has each person approve the hooks again.
  - A port whose `/new` or `/clear` ends no session needs an `isIdle`, `handedOver` in its lease's
    `end`, and a row in `tests/test-idle.mjs`. Run `STAGE=sessions` of `codex.sh`, `copilot.sh`,
    `agy.sh`, `devin.sh`, `goose.sh`, `grok.sh`, and `opencode.sh` on each new version: they fail
    when an agent's files change form.
  - In Claude Code no session hands the checkout over: the first keeps it until it ends, and one
    that was killed until a session starts an hour after its last renewal. `sessions.sh` shows it in
    both lease modes.
- **A private repository is collected only when an admin opts it in,** by its address under
  `private_repositories` in `projects/<project>/_admin/settings.md` (`optedInOf`,
  `lib/digest-run.mjs`), since its threads reach every member. An agent proposes that note whole
  with `propose_rule`, its summary in its frontmatter. A tracker entry opens nothing.
  - A reader asks `isOptedIn` with the address the forge answers, since a repository can move.
  - What a public repository shows to its own people alone, such as an unpublished advisory, takes
    the same opt-in, but for the counts of GitHub's alerts and a draft release's name. A reader
    leaves it out of the snapshot and the events, which every member reads, and names it in
    `withheld` by kind, count, and page, never by a title: the digest says that, and no note does. A
    new field a reader takes from a forge is checked for who sees it there.

### Keys and tokens

- **The key lives in the person's key file, and never enters the agent's environment.** The person
  saves it with `scripts/key.mjs set` or `pair` in a terminal of their own; the agent names the
  command and never runs either. `connectionOf` reads the file first and `PROGRAM_CLERK_KEY` after
  it. No command the agent runs carries the key or its path.
- **A secret goes into a header only as one word.** A header's refusal quotes the value it refused,
  and an error's text can reach the model. So a key file read through `savedKeyOf` alone holds a key
  only when its text is one word, and a forge's saved token the same (`isToken`); any other text is
  read as none.
- **The MCP tools read the same file at each call:** Claude Code's through
  `scripts/mcp-headers.mjs`, and OpenCode 1's, Goose's, grok's, Copilot's, Devin's, and the Agent
  Plugins package's through `scripts/mcp-bridge.mjs`. grok's names the launcher `session-mark.mjs`
  keeps in the state folder, a path that stays put across updates. Every place that starts the
  bridge passes `--harness=`. The bridge never sends a message twice. A client that speaks MCP's
  2026-07-28 names the version in each request's body, and the server refuses one whose headers
  don't repeat it, so the bridge sets them (`metadataOf`), and the stages' stand-in refuses the
  same.
- **A client that loads every tool it is given asks for `core` and the skills' tools, each in a
  line** (`wholeListAddress`, `lib/skill-tools.mjs`), which the bridge does where an adapter says
  `loadsEveryTool`; one that searches its tools asks with `toolsetAddress`. A skill that names a new
  tool adds it to `SKILL_TOOLS`, and one that only a sweep's agents call goes in `SWEEP_TOOLS`,
  which the bridge asks for where an adapter says `sweeps`, and OpenCode 1's address always.
  `tests/test-skill-tools.mjs` holds both lists to the text.
  - `.mcp.json` keeps the bare address, though Claude Code searches its tools: Codex reads that file
    too and names its OAuth client by a hash of the address, and the account's sign-in takes the
    bare one's client alone.
- **A key renews itself, and a renewal never sends two next secrets for one key,** which would
  recall it. `lib/renew.mjs` saves the next secret in `renewing/` before it sends it, and every
  session holding that key sends the one saved. Only a key from the key file is renewed, on a
  harness whose adapter has `renewsKey`, when its check passed or its next secret waits.
  `computerOf` is a contract with every key already renewed: never change it. No test renews a real
  key. `key.mjs remove` drops the next secret too, which is the live key once its renewal landed,
  with the renewal's record and a pairing begun (`forgetRenewals`, `forgetPairing`).
- **A pairing's claim is sent once,** with one `fetch`, never through `call`: its first try uses the
  code up and may have made the key. The new key is saved before the old one is recalled. The old
  one is recalled first by the next secret saved for it (`takeNext`), which works only where a
  renewal landed and its answer was lost, and by its own text only when this machine renewed it
  (`renewedHere`).
- **A key typed where a pairing's code goes is never sent,** in any form (`holdsKey`): in quotes,
  with a word beside it, or on a line of its own. After `/pc pair` it blocks the prompt, so it
  reaches no model.
- **No note and no line holds a secret from the origin's URL.** `withoutSecret` (`checkout.mjs`)
  drops the user over HTTP, where a user name can be a token, and the password in any other scheme.
  `remoteOf` and the drift baseline keep its answer, and a baseline written before it is read
  through it.
- **A forge's token is the person's, and goes only to the address saved with it.** The person saves
  it with `scripts/forge.mjs token set <host>` in a terminal of their own; the agent never runs
  `set`. `lib/forgejo.mjs` follows no redirect, and asks for each page by its number at that
  address, whatever address a link names. No line printed holds a token.

### The rules above the project

- **The person's rules reach every folder, the team's its repositories alone:** a checkout whose
  address, or its owner's, is under `team_repositories` in the account's `_admin/settings.md`
  (`teamRulesFor`). A project the account has is no test, since opening a session in a repository
  records it.
- **The team's rules are never a file in Claude Code,** whose rules folder every project loads; the
  person's are (`rulesFolder`). The rest is the hook's answer, whole within the adapter's
  `contextMax` and short past it, or with none. A server out of reach leaves the file as it was; a
  note that is gone removes it, and so does `key.mjs remove`.
- **An import never leaves a rule without a copy:** `lib/rules-cli.mjs` cuts a section from the
  person's own file only when each session of the agent has its whole text: by a file that this
  machine keeps, as in Claude Code, or by what a start gives its model, as in Codex (`givesWhole`).
  A Codex session whose hooks the person has not trusted has none of it, so there the list says what
  a cut costs, and `cut` takes the sections from the person's own answer to it, never from the call
  (`lastTypedSince`, `pickedIn`). Claude Code's cut costs no session a rule, so there the call names
  them. The other agents get a short form, which the server makes shorter as the note grows, so
  there it only proposes.
- **`/pickup` gives the rules where the start's lines reached no model:** a session with no mark
  (`markRulesGiven`, `lib/lease.mjs`), and a project `/pickup` names. `session-mark.mjs` leaves its
  own mark first (`markStarted`), so a Codex session with none is told that Codex ran no hook, and
  how to trust them.
- **An agent that a session starts is given nothing at its start,** the brief and the rules
  included: each would be read again at every call of the agent's, and its task says what it needs.
  Antigravity and Goose run the start hooks for an agent too, so each hook stops at a payload's
  `agent_id`.
- **A test's hook writes under the test's own `CLAUDE_CONFIG_DIR`** (`hookEnv`), never the tester's.

## Code style

- Prettier, as `.prettierrc` sets it, such as the 100-character line and single quotes.
- ES modules, `.mjs`. A comment is the shortest marker of a constraint the code can't show; none
  narrates the code.

## Layout

- `plugins/program-clerk/`: the plugin. `skills/` holds one folder per skill, `scripts/hooks/` one
  file per hook, and `agents/` the agents of `/sweep`. An agent's `tools` are named one by one,
  never by a wildcard: every schema is read again at each of its calls. It names no `model`, which
  would override the person's own choice; a script prints the one the command or the account's
  default names (`modelFor`, `agents-model.mjs`), and none when the person set their own.
  `sweep-lead`, which no call starts in Claude Code, is the exception. Codex, Goose, and Kiro take
  no agent from a plugin, and Antigravity none of these files: their sweep's agents are told to read
  them, so what binds an agent is in the file's body. Copilot takes them from its package's
  `com.github.copilot/agents/`, and, all but the lead, Devin from its package's `agents/` and
  OpenCode from its glue (`AGENTS`, `lib/opencode.mjs`): the person's session leads a sweep in those
  two and in Goose, since an agent can't start others. So Devin's copy of `/sweep`'s skill leaves
  out the `agent` that Devin would run it in (`devinSkill`). grok takes them as Claude Code
  installed them, but for the lead, whose `sonnet` it doesn't have: there a general agent leads, and
  starts the rest.
- A script under `scripts/` or `scripts/sweep/` is a thin entry that imports its logic from
  `scripts/lib/` and calls it, with no `import.meta.main` guard, which Node 22 lacks before 22.18.
- `scripts/lib/`, by what is easy to miss:
  - `args.mjs` reads every script's options. Name what a script takes, command by command: the rest
    is refused with its usage, before anything runs.
  - `run.mjs` is what the launcher may run, and `sandbox.mjs` what a blocked script says.
  - `home-folder.mjs`: the person's home folder, by the environment a caller has. Nothing else asks
    `homedir()` for it, but for `agy-home.mjs`, whose callers can name the folder: a test gives a
    home of its own.
  - `common.mjs`: settings, paths, the holder id, a hook's payload and answers. `harness.mjs`: one
    adapter a harness. `call.mjs`: a hook's `call`. `http.mjs`: a script's `request`, and what it
    alone loads.
  - `digest-run.mjs` gathers `/pickup`'s parts and `digest.mjs` writes its text. `wrap.mjs` makes
    `/wrap`'s writes, and `retire.mjs` the data model's retirement; `lessons.mjs` says for both
    which lesson a `used` mark names; the model is `skills/wrap/references/data-model.md`.
  - `sessions/` holds one reader a harness behind `index.mjs`'s interface, and is the one reader of
    a person's words in a transcript: a row the harness, a hook, or another agent wrote, a paste,
    and a `!` command are none of theirs. Only Claude Code marks a paste, so nothing a team reads
    quotes another's sessions (`marksPastes`). In Codex's, the version of a message's id says who
    made it: a typed one's is random, and one that another agent sends by `codex queue` holds the
    time. A message that nothing shows as typed, with no such id in Codex or in no history of the
    terminal's prompt in Goose and OpenCode 1, is read, and answers nothing for the person
    (`unsure`): `STAGE=limits` of `codex.sh`, and `STAGE=reflect` of the other two and `grok.sh`,
    fail when that changes. Antigravity's log has the same rows for a headless run: its terminal's
    `history.jsonl` says which ones a person typed, and `STAGE=reflect` of `agy.sh` fails when
    either file's form changes. OpenCode's two versions keep theirs in one database
    (`opencode-home.mjs`), and record no command, whose message holds the command's text: the glue
    adds the line typed to the message's metadata (`opencode-typed.mjs`), which no model gets.
    `STAGE=reflect` of `opencode.sh` reads both in each. In Devin's, an id that its terminal gives a
    message is the one sign that a person typed it, and `STAGE=reflect` of `devin.sh` fails when
    that changes. In Goose's, a note that its terminal leaves as it opens a session says that a
    person is there, and after a `/new` the prompt's history alone does (`goose-home.mjs`):
    `STAGE=reflect` of `goose.sh` fails when either changes. In Kiro's, the history of its
    terminal's prompt says what was typed. A message typed while Kiro works is in none, and its row
    differs from Kiro's own notes and an agent's messages in carrying no note of what it is:
    `STAGE=reflect` of `kiro.sh` fails when either changes. In grok's, the history of its terminal's
    prompt holds a headless run's prompts too, whose session has a file that says so
    (`grok-home.mjs`): `STAGE=reflect` of `grok.sh` fails when either changes. `reflect.mjs` is
    `/pc reflect`; no test or fixture holds a real person's transcript. Where a paste has no mark,
    its `file` lists and files nothing until the person's latest message in the session's own record
    is a pick and nothing else (`lastTypedSince`, `pickedIn`). The agent's call carries no pick, so
    it can neither give one for the person nor misstate theirs.
  - `memory.mjs` reads what an agent keeps of its own across sessions, a reader an agent. A Claude
    Code folder's project comes from the `cwd` that a transcript beside it records, never from its
    name. A Goose note is an entry of a category's file, named by the file and a hash of its text,
    and a Codex note a `# ` block of its `MEMORY.md` or a `## ` section of `memory_summary.md`; a
    Kiro note a line of the newest `kiro-memories*.jsonl` in Downloads, the export Kiro documents,
    named by its own id, since each export has a new name; only Claude Code's files are the plugin's
    to delete. What each note taken became is kept in the state folder's `memory.json`, an entry
    while its file or entry is there, with a hash of its words: one that changed since is never cut
    (`isChanged`). An agent can file a note, or list them all, with no word of the person's, as
    `/wrap` does, so only the reading of the notes they picked counts as an import (`keepImports`).
  - `/pc reflect` files a repeated rule of the project's, the team's, or a file of the checkout. One
    of the person's note, or of a file under their home folder in any agent, is printed for them, as
    is each finding whose words `quotes.mjs` finds in those.
  - `wikilinks.mjs` reads a note's links for the lint and the sweep as the server's parser does
    (`src/markdown/wikilinks.ts` there): a link that one of them alone sees is a false finding, or
    one that a sweep's agent types for nothing. Change it with that parser.
  - `alike.mjs` finds the rules of the account's other projects that are near a new wish of
    `/pc reflect`, by the server's search by meaning. `file` proposes nothing until the session has
    named the ones that say the same (`--same`): a step that the prompt alone asks for gets skipped,
    so the script waits for it. A score tells no match from a miss, so none decides.
  - `rules-review.mjs` is `/pc rules`, run by `reflect.mjs`'s machinery. The team can read each
    proposal, so one names a heading of the person's own rules or instruction file and quotes
    nothing of them, and a change to either is printed for the person to make. `quotes.mjs` holds
    that: it checks each text the reader wrote against the person's, since a prompt alone doesn't.
    There the agent's call does carry the pick: what it files holds no words of a session, and only
    the person accepts it.
  - `forges/` holds one module a forge behind `index.mjs`'s interface; `placeRemote` finds the forge
    of a remote. `github.mjs` also holds the shapes every forge shares: the digest, the runs, and a
    baseline at `data/<kind>.json`.
  - `sweep.mjs` is `/sweep`'s driver. Its `next` answers `waiting` while an agent of the last plan
    has left no report, since a lead can run ahead of agents in the background, and goes on with
    `--answered`. One can start an agent twice too, and an agent told that its pass has ended can
    judge it again, so `prepare`, `apply`, and `resolve` each answer with the report of a pass that
    ended (`endedPass`), and a second `prepare` claims nothing while the first one's claim is live
    (`takenPass`). `sweep-prompts.mjs` holds each agent's whole task, which the plan prints, so the
    lead opens no reference; `enrich.mjs`, `triage.mjs`, and `compact.mjs` are its passes'
    harnesses, and `sweep-api.mjs` what those three share. `worksheet-view.mjs` cuts what an agent
    reads of a command in pages that its harness shows whole: an adapter's `pageBytes` says how
    much, where Claude Code's limit doesn't fit, and its `breakBytes` keeps a page under a limit in
    lines too.
- `tests/`: tape-six tests. `helpers.mjs` runs a hook as Claude Code does, and `fake-server.mjs`,
  all that the container stages take of the two, serves a fake API that keeps leases by the server's
  rules. `session-helpers.mjs` and `forge-helpers.mjs` hold what the session readers' tests and the
  forges' share.
  - A script's test gets its folder, its server, and its environment from `fakeAccount`, and never
    builds an environment by hand: `hookEnv` keeps the tester's own files out.
  - A port gives `checkTwoSessions` its payloads, which checks the claim, the refusal, the holder's
    own edit, and the release.
  - A stand-in answers as the server does: a list by `pageOf`, a lease by the fake's own routes, a
    refusal by a code the server sends. `test-fake-server.mjs` holds the leases' rules.
- `bench/`: the generators that show how a pass's time grows with its input.
- `tests/containers/`: the container stages, which `npm test` doesn't run. They hold no key and no
  host name.

## Commands

- `npm test`: every test file.
- `npm run test:crlf`: the same on the working tree as a Windows checkout has it, with CRLF line
  ends, untracked files included. Run it before each push: CI's Windows jobs fail where a test or a
  script takes `\n` alone.
- `npm run test:decoys`: the same in a home whose key, `gh`, `glab`, `gt`, and git settings are
  decoys, as if an agent's session ran it. Run it before each push too: CI's Linux jobs do. It fails
  when a test starts one of those commands, looks for a file in that home, or leaves one in the temp
  folder, so a test gives a stub, and a home by `hookEnv` or `NO_HOME`. It fails too when a test
  sees the agent: `helpers.mjs` drops the variables that `INHERITED` matches, to which a port adds
  its own, and a test that asks what process stands above gives one (`standInPs`).
- `npm run test:clock [-- <days>...]`: the same with Node's clock moved ahead, once for each number
  of days, 5, 37, 400, and 3,000 by default. Run it at a release's prep: it fails where a test
  passes in this month or year alone, so a test pins the date that its data has. CI doesn't run it.
  A program that is not Node, such as git, keeps the real clock (`tests/shift-clock.mjs`).
- `npm run bench`: every file of `bench/`, one question a file, each timed on generated input at
  doubling sizes; `npx nano-bench bench/<file>` runs one. Run it before and after a change to what
  it times, and add a file for a pass whose time could grow faster than its input. CI doesn't run
  it.
- `npm run lint`: Prettier, then oxlint for a name that nothing binds, such as a missing import's,
  or that only CommonJS has (`.oxlintrc.json`). `npm run lint:fix`: Prettier alone.
- `npm run packages`: the packages' copies of the plugin's scripts and skills.
- `claude plugin validate .` and `claude plugin validate plugins/program-clerk`: the manifests.
- `tests/containers/build.sh`: the test images. Then `tests/containers/<stage>.sh [<commit>]`, HEAD
  by default, `--tree` for the working tree, untracked files included. Each script's header says
  what it shows, whose account's usage it spends, the sign-in volume it needs, and its `STAGE`
  values.
- `tests/containers/free.sh [<commit>]`: every stage that costs nothing, several at a time, on the
  latest release of each agent, since CI starts no agent. Run it at a release's prep, and after a
  change to a hook, a skill's frontmatter, or a stage. A new stage with no sign-in and no cost joins
  its list. Its stages run side by side, so one that downloads an agent into the cache takes a lock
  first.
- **`tests/test-stages.mjs` holds what a stage may spend,** with stand-ins for `docker` and `curl`.
  A script names its stages to `stage_among` (`lib.sh`), since one it doesn't know would run its
  default, so a new stage joins that list. A run on the OpenRouter key takes the key and its ceiling
  from `use_openrouter`, and what runs inside holds it, by `holdCeiling` or `stopReason`
  (`skills-run.mjs`).
- **The stages on the real server are `account.sh`, `agy-account.sh`, and `wrap.sh`,** in the
  throwaway project `pc-test-sandbox`; the others run on a stand-in. They stop before saving the key
  when the container has a machine ID (`refuseRenewal`), since a session there would renew the test
  key.
- **`copilot-app.sh` needs a GitHub sign-in that can write to every repository of its account.**
  Once the stage has run, delete its volume, `pc-test-copilot-app-home`, and have the person revoke
  the app in GitHub's settings.
- **`pc-test-agy-home` holds a person's own Google sign-in.** Never read that volume. What a
  stand-in model can show is shown on it (`STAGE=limits`, `reflect`, `sweep`), with no sign-in and
  no network, since Antigravity's sandbox needs Docker's own limits off.

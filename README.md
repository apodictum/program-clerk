# Program Clerk for Claude Code

Program Clerk keeps the working record of your software projects: what was decided and why, what was
learned, and what comes next. Your coding agents write it, and you, your team, and the next agent
read it.

This plugin connects Claude Code to your Program Clerk account:

- **The notes:** the account's MCP tools are in every session, so your agents share notes across
  projects, machines, and sessions.
- **The checkout:** hooks tell each session where the project stands, and take a lease on the
  checkout it works in, so that two agents don't edit one working tree at once. An agent that can't
  have the checkout hands its work to the one that does.
- **The commands:** they pick a project up (`/pickup`), wrap a session (`/wrap`), keep the project's
  queue, maintain the notes (`/sweep`, `/ingest`), and reach the account's other commands (`/pc`).

The plugin also runs in other coding agents. Each has its own steps under [Install](#install).

## Install

You need a Program Clerk account, and Node.js 22 or later and git on your `PATH`: the hooks run
`node` and read your checkouts with `git`. When a session starts with an older Node.js, or in a
checkout with no git installed, its first lines say so and what to install.

Your agent can set itself up. Paste this sentence into it: it installs the plugin by its own section
below, or, where the plugin doesn't run, adds the account's MCP server to its own configuration, and
it leaves the key to you.

```text
Read https://docs.programclerk.dev/setup/agent.md and set up Program Clerk for me.
```

To set up Claude Code by hand:

1. In Claude Code, add the marketplace and install the plugin:

   ```text
   /plugin marketplace add apodictum/program-clerk
   /plugin install program-clerk@program-clerk
   ```

2. Pair this machine with a key of its own. Start a session in Claude Code: its first line says
   Program Clerk has no key. Type `/pc pair`. It opens your account's
   [Keys page](https://app.programclerk.dev/ui/keys) in a browser, with this machine's name filled
   in. Sign in if the page asks, and select **Pair this machine**: the page hands the key to this
   machine, and its tab says so. Over SSH, or when no browser opens, the session shows the page's
   address instead: open it on any computer, select **Pair this machine**, and type `/pc pair` with
   the code the page shows, such as `/pc pair BCDFG-HJKLM`. The key goes into
   `~/.local/state/program-clerk/key`, a file only you can read, and the plugin's MCP tools, hooks,
   and scripts all read it from there. The agent doesn't see the key, though a command you approve
   runs as you, so it can read the file, as it can read your other files.
3. To receive each release, turn on auto-update for the `program-clerk` marketplace in `/plugin`.
   Auto-update is off by default for marketplaces that Anthropic doesn't publish. To update without
   it, run this in a terminal:

   ```bash
   claude plugin marketplace update program-clerk && claude plugin update program-clerk@program-clerk
   ```

   Either way, an open session keeps the version it started with. To update it, type
   `/reload-plugins` there, or start a new session.

4. Start a new session. What needs you, such as a missing key or another session that holds the
   checkout, shows on your screen as it opens. The agent gets the rest in lines that start with
   `[pc]`: ask it what they say, such as whether the session holds the checkout's lease.

If you added the account's MCP server to Claude Code yourself, remove your entry with
`claude mcp remove <its name>`. Claude Code uses your entry in place of the plugin's, and a key
written in it stops working once the plugin renews that key.

In [Orca](https://github.com/stablyai/orca), a bot or a worker that runs on Claude Code has the
plugin once Claude Code does, with nothing to turn on in Orca. A worker finds its project by the
repository it works in. A bot works in a folder of its own, also when you link it to a project in
Orca, so name the project in the bot's description: "Its notes are in Program Clerk, in the project
shop: start each chat with /pickup shop." In a chat that is open, type `/pickup shop`. These steps
were checked in Orca 1.4.314 on Linux.

### In Grok Build

Grok Build's terminal agent, `grok`, loads the plugins Claude Code installed, this one among them,
so it needs no install or update of its own. After an update, start a new session. What differs
there:

- `grok` runs a repository's plugin hooks only once you trust its folder: type `/hooks-trust`, or
  start `grok --trust`. Until then, a session there has no lease, no edit gate, and no brief, and
  nothing says so.
- `grok` gives the model what a hook says only with a tool's result, so the `[pc]` lines a session
  starts with reach the model with its first tool call. A session that answers before calling a tool
  works without them, the project's rules included: start one with `/pickup`, which calls a tool at
  once.
- `/pc pair` can't show its address there; pair the machine in Claude Code, or with
  `node "<the plugin's folder>/scripts/key.mjs" pair` in a terminal of your own.
- `grok` runs no `headersHelper`, so the account's MCP tools reach the account through the plugin's
  bridge, which reads the key file. Add it once, in a terminal, after a Claude Code or `grok`
  session has started on the machine, which writes the bridge's launcher into the plugin's state
  folder:

  ```bash
  grok mcp add -s user program-clerk-bridge node -- ~/.local/state/program-clerk/mcp-bridge.mjs --harness=grok --toolset https://api.programclerk.dev/mcp
  ```

  With `XDG_STATE_HOME` set, the launcher is in `$XDG_STATE_HOME/program-clerk/`. The plugin's own
  `program-clerk` server still shows in `grok` and can't sign in; the tools are
  `program-clerk-bridge`'s.

- An agent of its own leads a sweep there and starts the others. With `max_depth = 1` under
  `[subagents]` in `~/.grok/config.toml`, no agent can start others, so your own session leads it:
  type `/program-clerk:sweep` in a new one.

### In OpenCode

OpenCode installs the plugin from this repository, and updates it from its `main` branch: at each
start in OpenCode 1, and in OpenCode 2 at the start after a change, while that session runs. You
need OpenCode 1.18 or later, or OpenCode 2.5 or later, and Node.js 22 or later and git on your
`PATH`.

1. Add the plugin:
   - In OpenCode 2, run `opencode plugin add 'github:apodictum/program-clerk#main'` in a terminal.
   - In OpenCode 1, add it to `~/.config/opencode/opencode.json`:

     ```json
     {
       "plugin": ["github:apodictum/program-clerk#main"]
     }
     ```

     The next start takes about a minute longer, while OpenCode sets up its folder for plugins. A
     message you send before then waits for it. Since 2026-12-31, that start hangs in OpenCode
     1.19.6 with any plugin: the terminal stays blank. If it does, close it, set the folder up with
     npm, and start OpenCode again:

     ```bash
     npm install --prefix ~/.config/opencode "@opencode-ai/plugin@$(opencode --version)"
     ```

2. Give the machine its key. A machine where Claude Code already has it needs nothing more: both
   read the same key file. Otherwise, run the pairing in a terminal of your own, with the plugin's
   folder in OpenCode's cache:

   ```bash
   node "$(find ~/.cache/opencode -path '*plugins/program-clerk/scripts/key.mjs' | head -n 1)" pair
   ```

   In OpenCode 1, the account's MCP tools read the same file, through a small local server the
   plugin starts, so they need no sign-in of their own.

3. In OpenCode 2, sign the account's MCP tools in, in a terminal, and again every 30 days, when the
   sign-in ends:

   ```bash
   opencode mcp auth program-clerk
   ```

   Open the sign-in page OpenCode names, and sign in. The browser then lands on a page on this
   machine; when the browser runs on another machine, that page doesn't load: copy its address and
   paste it where OpenCode asks. OpenCode says "Connected to program-clerk".

4. Start a session. What needs you, such as a missing key or another session at work in the
   checkout, shows in a corner of your screen for a few seconds. The rest of its `[pc]` lines go to
   the model alone: ask the agent what they say.

What differs there:

- OpenCode 2 runs the plugin in its shared background service, so a setting in your environment,
  such as `PROGRAM_CLERK_KEY`, reaches it only when that service starts: run
  `opencode service restart` after you change one. A key saved in the key file needs no restart.
- OpenCode has no session end, so a lease that no other session takes lapses within 20 minutes of
  quiet. Type `/new`, and the new session edits at once:
  [an idle session hands its checkout over](#leases).
- In OpenCode 1, each terminal runs an OpenCode of its own, which can't see the other's sessions. A
  session in a second terminal waits until you quit the first, or its lease lapses.
- `/pickup`, `/wrap`, `/pc`, `/ingest`, and `/sweep` are commands that load the skill of the same
  name.
- Your own session leads a sweep there, since an agent in OpenCode can't start others. It reads its
  whole conversation again at each step, so type `/sweep` in a new session.
- `/pc reflect` and `/sweep` take Node.js 22.13 or later, which can read the database OpenCode keeps
  its sessions in.
- OpenCode 1 can ask during a sweep whether an agent may look into the plugin's own folder. Choose
  **Allow always**, and it doesn't ask again in that session.
- `/pc pair` isn't there: pair from a terminal, as in step 2.
- A sub-agent's session counts as its parent's, so its edits pass the gate when the parent holds the
  lease.

### In Goose

These steps are for Goose's command line, where we test the plugin. We haven't run it in Goose
Desktop. Goose installs the plugin from this repository, and can keep it current. You need Goose
1.39 or later, which starts a plugin's MCP server, and Node.js 22 or later and git on your `PATH`.

1. Add the plugin, in a terminal:

   ```bash
   goose plugin install --auto-update https://github.com/apodictum/program-clerk.git
   ```

   If you installed it without `--auto-update`, run `goose plugin update program-clerk` to update
   it, then start Goose again.

2. Give the machine its key. A machine where Claude Code or OpenCode already has it needs nothing
   more. Otherwise, run the pairing in a terminal of your own:

   ```bash
   node ~/.agents/plugins/program-clerk/plugins/program-clerk/scripts/key.mjs pair
   ```

   The account's MCP tools reach it through the plugin's bridge, which reads the same key file, so
   they need no sign-in of their own. A session that starts before the pairing says that it failed
   to start the extension `program-clerk:program-clerk`: pair, then start a new session.

3. Start a session with `goose session`. Its `[pc]` lines show on your screen before the first
   prompt.

If you added the account's MCP server yourself for an earlier version of the plugin, turn that
`program-clerk` extension off under **Toggle Extensions** in `goose configure`. Otherwise, Goose has
each of the account's tools twice.

What differs there:

- The `[pc]` lines reach you and never Goose's model, so start each session with
  `/program-clerk:pickup`, which tells the model where the project stands and gives it your team's
  rules, your own, and the project's.
- Type the plugin's other commands with its name too, as in `/program-clerk:wrap`.
- `/program-clerk:pc reflect` takes Goose 1.55 or later, which notes that you opened a session in
  its terminal, and Node.js 22.13 or later, which can read the database Goose keeps its sessions in.
- Your own session leads a sweep there, since an agent in Goose can't start others. It reads its
  whole conversation again at each step, so type `/program-clerk:sweep` in a new session.
- When Goose names no folder as the session starts, the lease is claimed at the session's first tool
  call, and the start shows the account's lines alone.
- Goose runs its agent's commands without asking you, unless you type `/mode approve` in a session,
  so the agent can read the file that holds the key, as it can read your other files.

### In Kiro

Kiro installs the plugin as a Power from this repository's `agent-plugins/program-clerk` folder, a
package on the Agent Plugins standard. You need Kiro CLI 3.9 or later, which runs a Power's hooks,
and Node.js 22 or later and git on your `PATH`.

1. Clone this repository and install the folder as a Power, in a terminal:

   ```bash
   git clone https://github.com/apodictum/program-clerk.git ~/program-clerk
   kiro-cli powers install ~/program-clerk/agent-plugins/program-clerk
   ```

   Kiro keeps a copy of its own. To update it, run `git -C ~/program-clerk pull` and the same
   `kiro-cli powers install` again, which says it updated the Power, then start Kiro again. To
   remove it, run `kiro-cli powers uninstall program-clerk`.

2. Give the machine its key. A machine where another agent already has it needs nothing more.
   Otherwise, run the pairing in a terminal of your own:

   ```bash
   node ~/program-clerk/plugins/program-clerk/scripts/key.mjs pair
   ```

   The Power's MCP tools reach the account through the plugin's bridge, which reads the same key
   file, so they need no sign-in of their own.

3. Start a session with `kiro-cli chat`. Its `[pc]` lines go to the model, not to your screen: ask
   the agent what they say.

4. Let the plugin's scripts run. The first time the agent runs one, such as after you type
   `/pickup`, it asks in the chat whether Program Clerk's scripts may run, and its agents may read
   and write their working files, without asking. Type `yes`, and Kiro asks about none of these from
   then on, in your other projects and in the agents that a skill starts too. After a `no`, it asks
   about each one.

Your answer in step 4 covers the plugin's own scripts, run by themselves in a git checkout on files
in that checkout, the system's temp folder, or the plugin's cache. It also covers the plugin's own
skills and files, the pages that its scripts cut for its agents, and a file that an agent writes in
a folder that a script made for it in the temp folder. Kiro still asks about every other file and
command, about a skill that it loads before you answered, and about each of the account's tools,
which [a rule of your own can allow](#choices-that-are-yours). A `deny` or `ask` rule of your own
still counts. Type the answer alone: the plugin takes no other words for a yes. With **Approve for
me** on, or every tool trusted, the question doesn't come, and Kiro goes on as you set it. Nobody
can answer in a `--no-interactive` run, so answer once in an interactive session before you use a
skill there. To take the answer back, delete `~/.local/state/program-clerk/kiro-allowed`.

What differs there:

- Kiro has no session end, so a lease that no other session takes lapses within 20 minutes of quiet.
- The Power's hooks run in every session, and its MCP tools and skills load when the conversation
  names one of its keywords, such as "program clerk", "pickup", or "wrap". You type each command by
  its own name, such as `/pickup` or `/pc reflect`.
- A smaller model runs commands of its own on the way, such as `ls`, and Kiro asks about each, so
  stay near while `/pc reflect`, `/pc rules`, or `/sweep` runs. Read each command before you allow
  it. In one of our test runs, an agent that had lost its way asked to print the key file, and
  **Approve all pending** would have let it.
- `/pc pair` isn't there: pair from a terminal, as in step 2.

### In GitHub Copilot CLI

Copilot CLI installs the plugin from this repository's marketplace, and Copilot Free includes it.
You need Node.js 22 or later and git on your `PATH`.

1. Add the marketplace and install the plugin, in a terminal:

   ```bash
   copilot plugin marketplace add apodictum/program-clerk
   copilot plugin install program-clerk@program-clerk
   ```

   To update it, run `copilot plugin update program-clerk`, then start a new session, or type
   `/restart` in an open one.

2. Give the machine its key. A machine where another agent already has it needs nothing more.
   Otherwise, run the pairing in a terminal of your own:

   ```bash
   node ~/.copilot/installed-plugins/program-clerk/program-clerk/scripts/key.mjs pair
   ```

   With `COPILOT_HOME` set, the plugin is under `$COPILOT_HOME/installed-plugins/` instead. The
   account's MCP tools reach it through the plugin's bridge, which reads the same key file, so they
   need no sign-in of their own.

3. Start a session with `copilot`. Its `[pc]` lines go to the model, not to your screen: ask the
   agent what they say.

4. Let the plugin's scripts run. The first skill that runs one, such as the pickup skill, makes
   Copilot ask whether Program Clerk's scripts may run, and its agents may write their working
   files, without asking. Choose **Yes**, and Copilot asks about none of these from then on, in your
   other projects and in the agents that a skill starts too. After a **No**, it asks about each one.

Your answer in step 4 covers the plugin's own scripts, run in a git checkout on files in that
checkout, the system's temp folder, or the plugin's cache. It also covers a file that an agent
writes in a folder that a script made for it in the temp folder. Copilot still asks about every
other file and command, about a script that works in another folder, and, on Windows, about each
script. A `--deny-tool` of yours that could cover any of these still counts. Nobody can answer in
autopilot or in a `copilot -p` run, so answer once in an interactive session before you use a skill
there. To take the answer back, delete `~/.local/state/program-clerk/copilot-allowed`.

What differs there:

- You type a command with the plugin's name in front, such as `/program-clerk:pickup` or
  `/program-clerk:pc reflect`.
- Your Copilot plan sets how many agents run at once: two on Copilot Free.
- A `copilot -p` run ends its session after each prompt, so it releases its lease and records its
  end each time.
- The plugin can't work in Copilot's own sandbox, which `/sandbox enable` turns on. Copilot runs the
  plugin's hooks and its MCP server inside it, where the key is out of reach. The session then has
  no lease and no edit gate, and its first `[pc]` line says that the machine has no key.
- We haven't run the plugin in Copilot's cloud agent. Its machine has no key, and its firewall
  blocks your account's address unless you allow it.
- `/pc pair` isn't there: pair from a terminal, as in step 2.

### In the GitHub Copilot app

The GitHub Copilot app, GitHub's desktop app, runs the same package on a Copilot CLI of its own. You
need a GitHub sign-in in the app, and Node.js 22 or later and git. These steps were checked in
version 1.8.0 on Linux.

1. Add the marketplace and install the plugin. Click **Customize** in the sidebar, then **Add** >
   **Manage marketplaces…**, enter `apodictum/program-clerk`, and click **Add**. Close the dialog,
   click **Add** > **Plugin…**, enter `program-clerk@program-clerk`, and click **Install**. A plugin
   that Copilot CLI installed is already there: the two share the `~/.copilot` folder.

2. Give the machine its key. A machine where another agent already has it is ready. Otherwise, run
   the pairing in a terminal of your own:

   ```bash
   node ~/.copilot/installed-plugins/program-clerk/program-clerk/scripts/key.mjs pair
   ```

3. Start a session on a local folder or repository. Its `[pc]` lines go to the model, not to your
   screen: ask the agent what they say. For a command, type `/` and its name, such as `/pickup`, and
   pick it from the list.

To update the plugin, click **Customize** > **Installed** > **Update**, then start a new session.

What differs there:

- The app asks about each script of the plugin's until you trust the repository. After that, unless
  you change its settings, it asks about no command at all. The plugin still refuses an edit, as
  [Leases](#leases) describes.
- The app starts a session in a git worktree of its own unless you choose otherwise. Each worktree
  has its own lease, or none where your account's leases cover a whole repository.
- Deleting a session lets its checkout go. Quitting the app doesn't: the next session you start in
  that checkout, in the app or in Copilot CLI, takes it when the last turn there was over.
- `/pc reflect` finds no message of yours in the app's sessions, since the app doesn't note which
  ones you typed.
- We haven't tested `/sweep` there.
- `/pc pair` isn't there: pair from a terminal, as in step 2.

### In VS Code

GitHub Copilot in VS Code runs the same package as Copilot CLI: its Copilot harness shares Copilot
CLI's runtime. Copilot Free includes it. You need Node.js 22 or later and git on your `PATH`. These
steps were checked in VS Code 1.150, and the lease and the edit gate in 1.151.

1. Add the marketplace and install the plugin. In the Command Palette, run **Chat: Add Plugin
   Marketplace** and enter `apodictum/program-clerk`. Then run **Chat: Open Customizations**, open
   **Plugins**, and install `program-clerk`. A plugin that Copilot CLI installed is already there:
   VS Code finds it.

2. Give the machine its key. A machine where another agent already has it is ready. Otherwise, run
   the pairing in a terminal of your own:

   ```bash
   node ~/.copilot/installed-plugins/program-clerk/program-clerk/scripts/key.mjs pair
   ```

   VS Code installs the plugin where Copilot CLI does: with `COPILOT_HOME` set, it's under
   `$COPILOT_HOME/installed-plugins/` instead.

3. Run **Chat: Open Chat**, and pick **Copilot** in the chat's session target if it shows another
   harness. The session's `[pc]` lines go to the model alone: ask the agent what they say.

To update the plugin, run **Chat: Update Plugins** in the Command Palette, then start a new chat.

What differs there:

- `/pc reflect` finds no message of yours in VS Code's chats, since VS Code doesn't note which ones
  you typed.
- We haven't tested `/sweep` there.
- The one question about the plugin's scripts, which Copilot CLI asks, doesn't come there, and a yes
  you gave it in Copilot CLI doesn't count: VS Code asks about each script by its own settings.
- `/pc pair` isn't there: pair from a terminal, as in step 2.

### In Codex

These steps are for Codex's command line, where we test the plugin. It takes a ChatGPT plan from
Plus up, or an OpenAI API key: the Free and Go plans have Codex in the ChatGPT desktop app alone.
That app takes plugins too, but we haven't run this one there. Codex's IDE extension takes none.

Codex installs the plugin from the same marketplace as Claude Code. You need Node.js 22 or later and
git on your `PATH`.

1. Add the marketplace and install the plugin, in a terminal:

   ```bash
   codex plugin marketplace add apodictum/program-clerk
   codex plugin add program-clerk@program-clerk
   ```

   Codex refreshes the marketplace when it starts. To refresh it at once, run
   `codex plugin marketplace upgrade program-clerk`, then start a new session.

2. Trust the plugin's hooks: start `codex`, type `/hooks`, and turn on each hook whose name starts
   with `Program Clerk:`, each marked `new`. Until you do, Codex runs none of them, and says nothing
   about it: the session holds no lease, its edits pass no gate, and it gets no `[pc]` lines. The
   pickup skill's digest says so. Codex asks again after each update that changes a file of the
   plugin.

3. Give the machine its key. A machine where another agent already has it needs nothing more.
   Otherwise, ask the agent for the pairing command its first `[pc]` line names, and run that
   command in a terminal of your own.

4. Sign the account's MCP tools in, in a terminal, and again every 30 days, when the sign-in ends:

   ```bash
   codex mcp login program-clerk
   ```

5. Let the plugin's scripts reach your account. Codex keeps the agent's commands off the network, so
   the first skill that runs a script, such as `$program-clerk:pickup`, makes Codex ask whether to
   run `node` with the plugin's `run.mjs`. Choose the second answer, **Yes, and don't ask again for
   commands that start with** `node …/run.mjs`. It holds in later sessions, in your other projects,
   and in the agents that a skill starts.

Trust the folder when Codex asks whether you do. In a folder that you don't trust, the agent can
write no file, and `/wrap`, `/sweep`, and `/pc reflect` need it to.

Your answer in step 5 covers one file, which runs the plugin's own scripts in the git checkout where
the session started. Codex still asks each time for a script that works in another folder, such as
one that sends a handoff with its patch, and for every script in a session outside a git checkout.
`codex exec` can't ask, so answer once in an interactive session before you use a skill there. To
take the answer back, delete the line that names `run.mjs` from `~/.codex/rules/default.rules`. Keep
`~/.local/state/program-clerk` out of Codex's `writable_roots`: an agent that can write there can
change what your answer lets run.

What needs you, such as a missing key, shows on your screen after your first message. The rest of
the session's `[pc]` lines go to the model alone: ask the agent what they say. What differs there:

- You type a skill with `$`, such as `$program-clerk:pickup`.
- `/sweep` runs two of its agents at a time, since Codex runs four at once, your session and the
  sweep's lead among them.
- `/pc pair` isn't there: pair from a terminal, as in step 3.

### In Antigravity

These steps are for Antigravity's command line, `agy`, where we test the plugin. You need version
1.5.22 or later, and Node.js 22 or later and git on your `PATH`.

1. Install the plugin, in a terminal:

   ```bash
   agy plugin install https://github.com/apodictum/program-clerk
   ```

   To update it, run the same command again, which replaces the plugin, then start a new
   conversation.

2. Give the machine its key. A machine where another agent already has it needs nothing more.
   Otherwise, run the pairing in a terminal of your own:

   ```bash
   node ~/.gemini/config/plugins/program-clerk/scripts/key.mjs pair
   ```

3. Start a session with `agy`, and sign its tools in to your account: type `/mcp`, select
   **program-clerk_program-clerk**, press Enter, and choose **Authenticate**. Sign in on the page it
   opens or shows, and paste the code that page gives you back into Antigravity. Do this again every
   30 days, when the sign-in ends.

4. Let the plugin's scripts run. The session's `[pc]` lines go to the model, not to your screen:
   type `/program-clerk:pickup` to see where the project stands. The first script that runs makes
   Antigravity ask whether Program Clerk's scripts may run outside its sandbox. Choose **Yes**, and
   it holds for your other projects and for the agents that a skill starts. After a **No**,
   Antigravity asks about each one. A `deny` or `ask` rule of your own still counts. To take the
   answer back, delete `~/.local/state/program-clerk/antigravity-allowed-2`.

Antigravity keeps some questions of its own:

- **In auto mode,** which a personal account starts in, it sometimes asks about a command outside
  the sandbox that it judges hard to undo, such as a script that writes notes. It decides each time,
  so a script that writes notes can run with no question. When it asks, you can choose the answer
  that always allows commands that start the same way, and it asks about those no more. When an
  agent that a skill started runs the script, press Ctrl+K to approve it.
- **The account's tools:** it asks about each one that an agent calls. Choose the answer that always
  allows the tool, and it asks about that one no more. One rule covers them all:
  [Choices that are yours](#choices-that-are-yours) has it.

What differs there:

- You type a command with the plugin's name in front, such as `/program-clerk:wrap`. Type `/wrap`,
  and Antigravity offers it.
- Antigravity has no session end, so a lease that no other session takes lapses within 20 minutes of
  quiet.
- Antigravity's App and IDE load plugins from the same folder, so they can load this one too. We
  haven't run it there: don't count on the lease or the edit gate in them.
- On Windows, the question in step 4 doesn't come, since the plugin can't tell there whether you are
  at the terminal. Antigravity then treats each script by your settings.
- `/pc pair` isn't there: pair from a terminal, as in step 2.
- A free account's quota is small. One `/pc reflect` and most of one small `/sweep` used up what
  ours had left, with more only after about a week. For what they read, see
  [Which model the agents run on](#which-model-the-agents-run-on).

### In Devin

The Devin CLI installs the plugin from this repository's `devin/program-clerk` folder, and Devin's
Free plan includes it. You need Node.js 22 or later and git on your `PATH`, and the CLI signed in to
your Devin account (`devin auth login`).

1. Install the plugin, in a terminal:

   ```bash
   devin plugins install apodictum/program-clerk#devin/program-clerk
   ```

   Devin lists what the plugin adds and asks before it installs. To update it, run
   `devin plugins update program-clerk`, then start a new session.

   Devin also adds the plugin to your account, so Devin Desktop and your cloud sessions load it too.
   We haven't run it in either, and a cloud session has no key. To install it on this machine alone,
   add `--local` to the command.

2. Give the machine its key. A machine where another agent already has it needs nothing more.
   Otherwise, ask the agent for the pairing command its first `[pc]` line names, and run that
   command in a terminal of your own. The account's MCP tools reach it through the plugin's bridge,
   which reads the same key file, so they need no sign-in of their own.

3. Start a session with `devin`. Its `[pc]` lines go to the model, not to your screen: ask the agent
   what they say.

4. Type `/program-clerk:pickup`. The first time the agent runs one of the plugin's scripts, it asks
   whether Program Clerk's scripts may run, and its agents may write their working files, without
   asking. Choose **Yes**, and Devin asks about none of these from then on, in your other projects
   and in the agents that a skill starts too. After a **No**, it asks about each one, and a sweep's
   agents run one at a time.

Your answer in step 4 covers the plugin's own scripts, run by themselves in a git checkout on files
in that checkout, the system's temp folder, or the plugin's cache. It also covers a file that an
agent writes in a folder that a script made for it in the temp folder. Devin still asks about every
other file and command, and a `deny` or `ask` rule of your own still counts. Nobody can answer in a
`devin -p` run, so answer once in an interactive session before you use a skill there. With a
Node.js earlier than 22.13, the question never comes, and Devin asks about each script. To take the
answer back, delete `~/.local/state/program-clerk/devin-allowed`.

What differs there:

- After a `/clear`, Devin gives the agent's shell nothing to tell its session by, so the plugin adds
  the session's id to each command that runs one of its scripts. Where Devin asks you about one, it
  shows as `DEVIN_SESSION_ID=… node …`.
- Type the plugin's commands with its name, as in `/program-clerk:pickup`.
- `/pc reflect` takes Node.js 22.13 or later, which can read the database Devin keeps its sessions
  in.
- Your own session leads a sweep there, since an agent in Devin can't start others. It reads its
  whole conversation again at each step, so type `/program-clerk:sweep` in a new session.
- A sweep's agents call the account's tools to split a long note or to check one of the server's
  reports. Devin asks you about those tools, and one of its answers covers them all for the session.
- `/pc pair` isn't there: pair from a terminal, as in step 2.

## What the plugin does

- **Connects the account.** The plugin registers the `program-clerk` MCP server at
  `https://api.programclerk.dev/mcp`, so a session can search and edit the account's notes, take and
  release leases, and file handoffs.
- **At session start**, it claims a lease on the checkout the session starts in, prints a brief of
  the account and the project, which opens with the trial's day and the days left while the account
  is a trial, with any service notices and the proposed rules waiting for a person, gives the
  session your team's rules, your own, and the project's (see
  [Your rules and your team's](#your-rules-and-your-teams)), and notes the state of the checkout. In
  the background, it renews the key in the key file when it is due, and records the session's model
  as the project's, once the account has the project: the first session on a newer version of a
  model family the project ran files an item in its Inbox to review its feedback rules, when it has
  any, since rules written for one model can work against the next.
- **Before an edit** through the Edit, Write, MultiEdit, or NotebookEdit tool, it checks the lease
  of the checkout that holds the file. An edit into a checkout that another session holds is
  blocked, with the steps to do the work in a worktree and hand it over instead.
- **Before a tool of the account writes**, in Codex, Antigravity, Kiro, and Grok Build, it checks
  that no `/pc reflect` is reading your messages in the session, and no `/pc rules` your rules, as
  [What you keep telling your agents](#what-you-keep-telling-your-agents) describes.
- **After each tool call**, it renews the session's lease every 15 minutes and passes on new service
  notices.
- **At session end**, it releases the session's leases, records what the session did for the next
  session's brief (its commits, the notes it wrote, and whether it changed the checkout). Claude
  Code stops these steps after 1.5 seconds, so the plugin keeps what it must send on the machine
  first, and the next session start on that machine sends what didn't reach the server. Opening or
  ending a session in a repository never adds it to the account: `/pickup` and `/wrap` do, and until
  then its records wait on your machine, for 30 days at most.
- **On `/pickup`** (or `/program-clerk:pickup`), it shows a digest of the project: how the last
  session finished, what is upcoming and open, drift in the checkout since its recorded baseline,
  the project's threads on GitHub, GitLab, Forgejo, or Gitea, and the notes changed since the last
  session. At a fresh start it collects the checkout's repository there in the background, so the
  digest arrives in about a second.
- **On `/wrap`** (or `/program-clerk:wrap`), the agent saves what the session learned to the
  project's notes, writes the session's log, and records the checkout's state for the next
  `/pickup`.
- **The `queue` skill** gives the agent the project's queue: list, file, move, and archive items,
  and show where the project's work is tracked. Before an agent starts an item, it takes it, so
  another session doesn't start it too: the item stays taken while the session runs and is released
  when the item ships or the session ends, and `/pickup` names who has each item taken.
- **The `notes` skill** tells the agent how to write a note no command writes, such as a topic, a
  design, or a plan: where it goes, its frontmatter, links, tags, and relations, which tool makes
  which write, and how each write keeps the note's summary true.
- **The `handoff` skill** sends work in a repository to the session that holds its lease, or takes
  in the work others sent to its own: it files a handoff with its patch and tells the holder, and it
  applies, checks, and resolves the handoffs that arrive.
- These skills have no command: the agent loads each when the work needs it, or when you ask in your
  own words, such as "what's queued?" or "check the handoffs".
- **On `/sweep`** (or `/program-clerk:sweep`), the agent runs the account's maintenance: it splits
  notes past their size bound, runs the server's one-shot cleanups, archives the notes past their
  retention age, and drains the review queues with the plugin's own sub-agents. Its summary says
  what the sweep cost in tokens.
- **On `/ingest`**, the agent compiles the raw inbox's ready notes into topic notes, project notes,
  and queue items, archives each source, then triages the project's Inbox.
- **On `/pc`**, the agent shows the account's status. With a subcommand it does more, such as
  answering a question from the notes (`query`) or proposing rules from what you keep telling your
  agents (`reflect`). For the whole list, see [/ingest and /pc](#ingest-and-pc).

Every hook fails open: when the server is unreachable, a hook stays silent and the session goes on.
The rules are the exception. Each start keeps the ones it got on your machine, in
`~/.local/state/program-clerk/rules/`, and a start that gets no answer gives your agent those, with
a line that says from when. They can be out of date by then, and `/pickup` gives the current ones
once the server answers. A machine's first session in a project has none kept, and after 90 days
they go. With no key, a session starts with one `[pc]` line that says so and how to save one.

## /pickup

`/pickup` brings the agent up to speed on the project the session runs in, and stops: what to work
on next is yours to say. `/program-clerk:pickup` always reaches it, should Claude Code ever add a
command of the same name.

In Claude Code, it also names the session after the project, so an agent in another session can find
this one and tell it about a handoff. A name you gave the session stays, and `/rename` changes it.

To pick up a project from another folder, add its name: `/pickup project42`. Any folder works, with
or without a checkout, so an agent on a server where the project is deployed can read where the
project stands once you [pair the machine](#keys). The name is one your account already has. When
you mistype it, `/pickup` warns you and shows the close names, so you can type it again. The
project's GitHub, GitLab, Forgejo, or Gitea threads come as last stored, with the date, since only a
`/pickup` in a checkout reads the repository itself. Leases and the edit gate need a checkout, so a
session in a plain folder works without them.

A digest too long for one message on Claude Code's screen, or for what another agent shows its model
of a command's output, is cut: its longest lists lose their last lines. A line under the project's
name says so and names the file that holds the whole digest, which stays on your machine for a day
or so.

In Claude Code's terminal, the digest's colors have meanings. Cyan is something you can open or
type, such as a path, a link, or a command. Yellow waits for you, or is not settled yet. A CI result
is green when it passed and red when it failed.

Under the project's name, a line says who else is on it, when anyone is: whose agents work in its
repository now, and who saved a note or a log in it in the past week. The digest's sections:

- **How we finished:** the last session log's title, summary, and the path of its data file, and any
  session that ended after it with no log of its own.
- **Upcoming:** the last log's next steps, the queue's Active items, the plan, the first Backlog
  items that are ready to start, in the plan's order when there is one, what entered the Backlog
  since the last session, and up to five of the Backlog items filed since the plan was written that
  the plan doesn't name. An item is ready when no other queue item blocks it and no session has
  taken it. One that waits for something else, such as a release, belongs in Watching.
- **Open:** the last log's open questions, handoffs waiting, each version a person marked wrong in a
  draw and has not marked fixed (the account's, read from its newest 100 draws), with the notes that
  link to it, which may repeat what was wrong, items that mirror a ticket, the Inbox, and the
  checkout's drift: commits, tags, and npm publishes since its baseline, unpushed commits, the
  working tree, and git tags without a publish.
- **Outside:** the project's trackers, and for its GitHub, GitLab, Forgejo, or Gitea repository the
  last CI result, what moved since the last look, and each open thread's title.
- **Changed since the last session:** the notes written since, by title.
- **Upkeep:** the data model's symptoms in the project's notes, each with what it costs and its way
  out: retirement not yet run, lessons gone stale, lessons or decisions due for review, wraps that
  rarely mark the lessons they used, a stack written as a log, and a run of `/pc reflect` that is
  due. A line with nothing for you to do shows once on each machine. The section is left out when
  there is none.
- **A tool to try:** once on each machine, that `/pc reflect` is there.
- **Waiting for you:** how many proposed rules the account holds for a person to accept or reject,
  with the page's link, and how many items the project's Inbox holds to triage, the counts the
  dashboard shows. It is left out when nothing waits.
- **Terms to accept:** while you haven't accepted Apodictum's current terms, what changed in them
  and the link where you accept them. Until then, your keys don't renew.
- **This account is to be deleted:** when an admin asked the account system to delete the account,
  when it runs and where an admin stops it, last so the end of the output keeps it in view.

When another session on the project wrote its log while the last log's session was running, that
session may not have read it. The digest then shows that log's next steps and open questions as
well, under its title, for the three newest such logs.

Nothing in the digest is a task until you pick it. When you pick a line, the agent does what its
kind asks: places a new Backlog item by the plan, triages the Inbox, fixes a note marked wrong in a
draw and leaves the Fixed mark to you, or archives an item whose ticket closed.

`/pickup` waits 30 seconds for a forge. A busy repository's first collection, or one after a long
gap, can take longer; the digest then says so, and `/pc collect` reads it once with no time limit,
which can take a few minutes. Later collections read only the threads that moved since the last one,
and the comments of the 15 most-commented among them, so a day's movement fits in `/pickup`'s wait
even on a busy repository. A reaction alone moves no thread, so `/pickup` doesn't report it, and a
thread deleted or moved to another repository stays among the open ones until `/pc collect` reads
them whole again; the digest names `/pc collect` when that read is over 30 days old. To fit,
`/pickup` reads a repository's forks and watchers as counts on GitLab and Forgejo, and leaves
GitHub's to the fleet sweep, which names who forked or watched.

Reading GitHub needs the [`gh` command](https://cli.github.com/) signed in; without it, the digest
says so and shows the last stored view. A new issue, pull request, or discussion a person opened, a
security advisory once it is published, and a CVE that lands on one, are filed on the project's
queue in the section its GitHub tracker names. A thread opened by anyone but the repository's
owners, members, and collaborators, and every CVE, goes to the Inbox instead, so a stranger's words
reach no session's start until a person triages them. The GitHub baseline then moves forward, so the
next digest shows only what moved after it.

Every `/pickup` in the project shares that baseline, a teammate's and a fleet sweep's included. So
the digest also shows what those found since the last `/pickup` on your machine, and files a new
thread a sweep found, while it is still open and no item on the queue, open or closed, names it. On
a machine's first `/pickup` in a project, it goes back to the end of the project's last session.

The last CI result is the one for the default branch's newest commit. When that commit has no run,
the newest run of the branch or of a pull request merged since stands in. A repository with no
active workflow file has no CI, and the line leaves CI out. When a workflow file has no run the
reader finds, or the read fails, the line says `CI unknown` and why.

When GitHub or GitLab has no machine free for a job, it ends the run as failed, though no test
failed. When such jobs are the only ones that didn't pass, the line says `CI incomplete` and names
them, and the next result is compared with the one before that run. Forgejo and Gitea don't say why
a job was cancelled, so there the line says `CI cancelled`.

A private repository is read only when an admin of the account opts it in, since its threads reach
every member. The digest says when the checkout's repository is private and no admin has opted it
in. An admin lists the repository by its address in the frontmatter of
`projects/<project>/_admin/settings.md`, a note that only an admin writes, in the app:

```yaml
private_repositories:
  - github.com/owner/repo
```

An agent can propose that note, and an admin accepts it on the account's Proposals page; an agent
can't write it. A renamed or moved repository has a new address, so its entry needs the new one, and
a private one is not read until then.

A public repository can show some things to its own people alone: on GitHub, a vulnerability
reported privately and any other security advisory not yet published; on GitLab, confidential
issues, internal notes, and each feature a project keeps for its members. `/pickup` keeps those out
of the notes until an admin lists the repository the same way, and the digest says what it left out
and where to see it. It never quotes an internal note, though the issue's count of comments includes
it.

The project's tracker list says where the repository's threads go. List the repository in the
frontmatter of `projects/<project>/queue/_about.md`, beside the queue's own entry, which stays
primary:

```yaml
trackers:
  - {kind: 'vault', role: primary}
  - {kind: github, ref: owner/repo, intake: triage}
```

`intake: triage` files a person's new threads in the Inbox; leave it out to list them without
filing.

On GitHub Enterprise, sign in with `gh auth login --hostname <your host>` in a terminal of your own.
A repository on GitHub Enterprise Cloud (`*.ghe.com`) is known from its address. One on GitHub
Enterprise Server is read once your `gh` is signed in to its host, or once the project's tracker
list names the host on its `github` entry:
`{kind: github, ref: team/app, host: github.example.com}`. Enterprise Server has no security
advisories, and the digest says so.

On GitLab, the digest reads the project through the
[`glab` command](https://gitlab.com/gitlab-org/cli), signed in with `glab auth login` in a terminal
of your own, adding `--hostname <your host>` for a self-managed instance. It shows merge requests as
`!5` beside issues as `#5`, the default branch's latest pipeline, releases, stars, and a count of
forks, and files a person's new threads as it does GitHub's; a thread opened by anyone but the
project's members goes to the Inbox. A project on gitlab.com is known from its address. One on a
self-managed instance is read once your `glab` is signed in to its host, or once the project's
tracker list names the host: `{kind: gitlab, ref: group/sub/shop, host: gitlab.example.com}`. GitLab
has no security advisories, discussions, or watchers, and the digest says so; it does not read
GitLab's vulnerability counts.

If you turn on Claude Code's sandbox, `glab` can't save the sign-in it renews there, so after a
`/pc collect` or a `/pc trackers` it can ask you to sign in again. To prevent that, add the folder
that `glab config path --dir` prints to `sandbox.filesystem.allowWrite` in
`~/.claude/settings.json`, and on macOS the login keychain too, as
[GitLab describes](https://docs.gitlab.com/cli/authentication/#claude-code-sandboxing). Every
command in the sandbox can then write there. GitLab's other option, `glab` in `excludedCommands`,
doesn't help `/pc collect`, where a script of the plugin's starts `glab`.

On Forgejo, Codeberg or an instance of your own, the digest reads the repository with a token you
make on the instance's **Settings > Applications** page, with the scopes `read:repository`,
`read:issue`, `read:organization`, and `read:user`. Save it in a terminal of your own, where it is
read without being shown, and give the instance's address when it has a port or a path:

```bash
node "<plugin folder>/scripts/forge.mjs" token set codeberg.org
```

The plugin folder is where Claude Code installed the plugin; when no token is saved, the digest's
line names the whole command. The token is kept on your machine, mode 600, and sent only to the
address you saved it for. `token show` lists the hosts with a saved token, and `token remove <host>`
deletes one. A Codeberg repository is known from its address, and one on your own instance once its
token is saved, or once the project's tracker list names the host:
`{kind: forgejo, ref: team/app, host: git.example.com}`. A person's new threads are filed on the
queue as GitHub's are; one opened by anyone but the owner, a collaborator, or a member of the
organization goes to the Inbox. Forgejo has no security advisories, discussions, or alerts, and the
digest does not read its reactions, since its lists carry no counts.

On Gitea 28 or later, gitea.com or an instance of your own, the digest reads the repository through
the [`gt` command](https://gitea.com/gitea/cli), signed in with
`gt auth login --host <your instance>` in a terminal of your own. A gitea.com repository is known
from its address, and one on your own instance once your `gt` is signed in to it, or once the
project's tracker list names the host: `{kind: gitea, ref: team/app, host: git.example.com}`. New
threads are filed as Forgejo's are. Gitea has no security advisories, discussions, or alerts, and
the digest does not read its reactions.

A company's repository on GitHub Enterprise, GitLab, Forgejo, or Gitea is usually private, internal
on GitLab, or, on Forgejo and Gitea, in an organization that not everyone can see. The first
`/pickup` then says it is not read, and names the note an admin writes to opt it in, as shown
earlier. `/pc trackers` writes the project's tracker entry for you.

When the trackers name Linear or Jira, the digest names the tracker, and the agent reads its open
items updated since the last session through that tracker's tools, such as its MCP server, when the
session has them. It files none of them on the queue.

For any other tool, tell your agent about it, such as "I use ZZZ for tickets; it has no separate
discussions". With `/pc trackers`, the agent learns the tool from its documentation or from you, and
writes its description, `tools/<name>.md`, for you to confirm: what the tool has and lacks, how its
links look, and how an agent reads it (its MCP server and tools, or a command). Every project that
uses the tool shares that note. From then on, `/pickup` names the tool and how to read it, and the
agent reads it that way: with the MCP tools your session already has, or with the command, which the
agent shows you and runs only once you say yes, since anyone in the account can edit the note.

## /wrap

`/wrap` ends a stretch of work: a session can wrap more than once. The agent saves what the session
learned to the project's notes (decisions, lessons, and work for the queue) and proposes the rules
the person gave, which the person accepts on the account's proposed rules page, since only a person
writes a project's rules. A better version of a proposal still waiting there replaces it. A rule
meant for every project is proposed for your own rules note, and one for the whole team for the
team's, as in [Your rules and your team's](#your-rules-and-your-teams). Then it writes a file with
the log's title, summary, and body, and the lessons the session relied on and the decisions whose
work it shipped, and runs the plugin's `wrap.mjs` on it. The script marks those lessons and
decisions, writes the log, adds its line to the project's month of sessions, and records the
checkout's state in `projects/<project>/state.md`. The next `/pickup` shows the log's open items and
next steps as written, and reports what moved in the checkout since.

## Handoffs

A handoff asks the session that holds a repository's lease to take a change, a check, or a question.
It is addressed to the repository, so it waits for your next session to hold the lease, one that
starts tomorrow included. To send one, the agent does the work in a worktree on a branch of its own,
files the handoff with its patch by the plugin's `scripts/handoff.mjs`, and records the checks it
ran. Then it sends a line to each session on the same machine that works in the target's project;
with none, the next `/pickup` there lists the handoff. In Claude Code, Remote Control carries that
line to your sessions on your other machines too: turn it on with `/remote-control` in each session,
and the line starts a turn in an idle one. It needs a claude.ai sign-in, not an API key, and Claude
Code 2.1.225 or later; on a Team or Enterprise plan, an Owner turns Remote Control on first. It
reaches only your own account's sessions, never a teammate's, and a line to a machine that's off
arrives when it reconnects. When the target project's rules say it takes pull requests, the agent
opens one and files the handoff with its address instead of a patch. The holder applies the patch,
runs the repository's checks, and resolves the handoff as done, or returns it for rework with a
note. Ask the agent to check the handoffs, and it lists what waits in both directions: what arrived
for the project, and what it sent that another session hasn't resolved.

## Tools you run when you want them

These commands spend tokens on agents of their own, and only you start them. They run in Claude
Code, in Codex, in Copilot CLI, in Antigravity CLI, in OpenCode, in the Devin CLI, in the Goose CLI,
in Grok Build, and in the Kiro CLI.

- **`/pc reflect`** finds what you keep telling your agents in a project, and proposes each as a
  rule. Your team sees each proposal, and how often a rule had to be said again. Its cost grows with
  what you typed in the project since the last run. See
  [What you keep telling your agents](#what-you-keep-telling-your-agents).
- **`/pc rules`** compares the rules of all your projects with each other and with your own, and
  lists the ones that repeat, disagree, or read as rules for every project. Your team sees a
  proposal for each one you pick. Its cost grows with the rules your projects have. See
  [Rules that repeat or disagree](#rules-that-repeat-or-disagree).
- **`/sweep`** writes and refreshes the notes' summaries, archives expired notes, and settles the
  suggestions that pile up as notes change. Your team sees every change, in the notes. Its cost
  grows with the notes that anyone changed since the last sweep. See [/sweep](#sweep).

Each ends with what the run used, by model, except in Grok Build and Kiro: `grok` counts no agent's
tokens, and Kiro shows the credits itself after each turn. For what we measured, and how to choose a
cheaper model, see [Which model the agents run on](#which-model-the-agents-run-on).

## /sweep

The server files suggestions as notes change: a summary to write or refresh, a new tag to place, a
tag to add, a link to type, two notes that may be duplicates, a folder old enough to compact, a
report on the account's shape. `/sweep` drains them. Its driver, `scripts/sweep/sweep.mjs`, measures
every queue live, runs the one-shot cleanups, and plans each stage in order. A small agent of the
plugin's runs the sweep apart from your session, which reads only its report: it dispatches the
sub-agents a plan names, each claiming its own batch, compacts the folders itself, and asks the
driver for the next plan until it says done. Compacting moves the oldest notes of a folder, such as
its logs, to an archive under one summary. It leaves alone each note edited in the last half year
and each folder that the data model keeps, such as a project's lessons, designs, research, and
plans. One sweep runs at a time in an account: a second one says whose is running and stops, and a
sweep whose session closed holds the next one off for an hour at most. `/sweep <pass>` runs one
pass: `enrich`, `tags`, `edges`, `duplicates`, `compact`, or `reports`.
`/sweep --exclude=compact,reports` runs every pass but the ones you name, and `/sweep --dry-run`
says what would run and writes nothing. Last, a sweep runs the retirement pass,
`scripts/sweep/retire.mjs all`, which `/sweep retire` runs alone and `--exclude=retire` leaves out:
a script, with no agent, starts each project's lessons' clocks and marks the ones long unused as
stale, by the data model in `skills/wrap/references/data-model.md`. Once, for the project whose
checkout you run it in, it also archives the decisions made before that, older than 30 days, that no
plan, `feedback.md`, `AGENTS.md`, `CLAUDE.md`, or other live note still names. One that changes a
decision still in place stays with it. Where decisions have numbers, the one with the highest stays,
for the next to follow. While your decisions are sections of one note, none moves: that comes a
month after a split makes each a note of its own. Each sweep there also archives a decision that a
later one supersedes, unless your plans, rules, or instruction files still cite it. Your agent finds
the archived ones by a search that asks for the archive too. The summary names every change by note,
and what was left for you: an item a pass found ambiguous stays pending, and the summary lists it.

Each sweep, one of a single pass too, first settles what is past its retention age. It deletes
expired session logs, and archives any other expired note, such as an answer or a report that nobody
has edited for months. It leaves a note that another one names as its source, a note you chose to
keep on your account's archive review page, and the drafts in the raw inbox. An archived note stays
in its place with its text and its links, and the summary names it. To bring one back, set its
`status` to `active`, and it ages anew. To see all of this before a sweep, type `/sweep --dry-run`:
it names each log, each note that the server has listed so far, and each unused tag that a sweep
would settle, and changes nothing.

In Codex, type `$program-clerk:sweep`, and in Copilot CLI, Antigravity CLI, Devin, Goose, and Grok
Build, `/program-clerk:sweep`. In Antigravity, stay near while it runs: it can wait for your
approval when an agent changes notes, as [In Antigravity](#in-antigravity) says. In OpenCode, where
you type `/sweep`, and in Devin and Goose, start it in a new session, which leads the sweep itself.
In Kiro, type `/sweep`, and stay near too: Kiro asks about each of the account's tools, unless you
[allow them](#choices-that-are-yours), and about any command that an agent adds of its own. In Grok
Build, stay near as well: it can ask you about a script, and it asks about each of the account's
tools that an agent calls, where **Always allow** covers that tool from then on. The report can't
say what the sweep used there, since `grok` counts no agent's tokens.

## /ingest and /pc

`/ingest` works the raw inbox: a note you mark `ready: true` is compiled into the notes it feeds,
leased while it is read, and archived after; a draft waits. A rule a note gives for every project is
proposed for your own rules note, and you accept it on the account's proposed rules page. Then, in a
project's checkout, it triages that project's Inbox, the queue items that came in: each one moved to
the Backlog or Active, archived as rejected with why, or left for you with why. Outside a checkout,
it names the projects whose Inbox waits.

`/pc` gathers the account's other commands:

| Command                      | What it does                                                                                                                                                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/pc`                        | The account's status: notes by folder, the latest changes, and the lint's warnings.                                                                                                                                                                 |
| `/pc query <question>`       | An answer from the notes, citing them, and a note under `queries/` when the answer is worth keeping.                                                                                                                                                |
| `/pc check [--update]`       | The checkout against the baseline `/wrap` recorded, with `scripts/check.mjs`; `--update` records the checkout as the new baseline.                                                                                                                  |
| `/pc lint`                   | The server's integrity lint and the hygiene lint, `scripts/lint.mjs`: frontmatter, empty bodies, broken links, link density, retention, duplicates, and queue items.                                                                                |
| `/pc trackers`               | Where a project's work is tracked, declared one tracker at a time and written to its `trackers:` list. With none declared, it offers to find a Linear or Jira tracker from the issue keys in the checkout's recent commits, `scripts/key-scan.mjs`. |
| `/pc collect`                | The checkout's forge read once with no time limit, its open threads read whole, when `/pickup` said a busy repository took longer than it waits, or that the open threads were last read whole over 30 days ago.                                    |
| `/pc import`                 | The sections of your agent's own file, such as `~/.claude/CLAUDE.md`, proposed as your own rules, and, in Claude Code and Codex, cut from the file once you accept them, with `scripts/rules.mjs`.                                                  |
| `/pc reflect [--model=NAME]` | Your own messages from this project's sessions read for what you keep telling your agents, and each proposed as a rule, as in [What you keep telling your agents](#what-you-keep-telling-your-agents).                                              |
| `/pc rules [--model=NAME]`   | The rules of all your projects compared with each other and with your own, and the ones you pick from the list proposed, as in [Rules that repeat or disagree](#rules-that-repeat-or-disagree).                                                     |
| `/pc pair [code]`            | This machine paired with a key from the Keys page, as in [Install](#install), run by a hook when you type it.                                                                                                                                       |

## Your rules and your team's

A project's own rules are in its `feedback.md`. Two more notes hold the rules above it, and only a
person writes them, in the app or by accepting an agent's proposal:

- **`_rules/people/<your ID>.md`**: your own rules. They follow you into every folder on a machine
  that has your key, and reach no one else's sessions. They are personal, not private: the account's
  other members can read and change the note, as they can any other.
- **`_rules/team.md`**: your team's rules. They apply in the repositories that your team lists, so a
  member's own project, or an open-source clone, stays free of them.

To move the rules you already keep in your agent's own file, such as `~/.claude/CLAUDE.md` or
`~/.codex/AGENTS.md`, type `/pc import` in that agent, or the form it takes, such as
`$program-clerk:pc import` in Codex. It lists the `## ` sections of that file, and of each file in a
rules folder that the agent loads in every project, such as `~/.claude/rules/`. It proposes the ones
you pick, and you accept them on the account's proposed rules page. Your team can read each
proposal, so leave in the file a section with something private, such as a client's name. In Claude
Code, type `/pc import` again in a later session: it offers to cut from the file the sections that
this machine now loads from your note, so no rule is loaded twice. If another machine shares the
file, pair it and update its plugin before you cut. Devin and Grok Build read this file too, and so
does OpenCode where it has none of its own: after a cut, they get those rules from the server alone.
In Codex, it offers the cut too, and says what it costs: each session gets your whole note as it
starts, so a session whose hooks you haven't approved would have none of those rules. It numbers the
sections, and cuts the ones you answer with: `all`, `none`, or numbers, such as `1, 3`. Any other
answer cuts nothing. In the other agents, your file keeps its text, and the agent reads a moved rule
twice, since they get a short form of each rule, which gets shorter as your note grows. A file that
opens with settings, such as Kiro's for some files alone, is proposed only by the headings you name,
since a rule of yours applies everywhere.

Claude Code also keeps notes of its own for each project, outside the repository, in
`~/.claude/projects/`, and so do Goose's Memory extension, Codex's memories, and Kiro's Memory,
where you turned them on; Kiro's are read from the export its `/memories-export` saves to your
Downloads folder. No other agent reads them. `/pc import` lists them by agent and project, in any
agent, with each note's kind, date, and description. Your agent reads the notes you pick and says
where each would go: a rule for one project or for every project, or a fact for the project's notes
or a topic note, which the account's other members read too. It files them once you say yes, and a
rule waits for you on the proposed rules page. In a later session, it offers to remove from Claude
Code's folder the notes your account now holds, and their lines in its index, on your pick, and
names the ones to have Goose forget. A fact removed there no longer shows as each session starts,
and an agent finds it by a search or in its note: file a fact that every session needs as a rule.
`/pickup` says when an agent has kept notes for the project since the last import, except in Kiro,
whose notes come only from an export you make. `/wrap` files the notes Claude Code kept in the
session, and leaves them in its folder until you pick them in `/pc import`.

To stop an agent from keeping such notes, turn off its memory, which the plugin never does for you:

- **Claude Code:** the auto-memory toggle in `/memory`, which saves `autoMemoryEnabled: false` to
  `~/.claude/settings.json`; the same key in one project's settings; or
  `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`.
- **Codex:** **Enable Codex memories** in the app's **Settings > Personalization**, or `memories`
  under `[features]` in `~/.codex/config.toml`. It is off until you turn it on.
- **Goose:** the Memory extension, under **Toggle Extensions** in `goose configure`.
- **Kiro:** the Memory level in the Memories view, or `/memories` in the CLI. It is off until you
  turn it on.

To list the team's repositories, an admin adds them to the note `_admin/settings.md`, or accepts the
change as an agent's proposal. An owner's address covers every repository under it:

```yaml
team_repositories:
  - github.com/OWNER
  - gitlab.com/GROUP/REPOSITORY
```

Until a repository is listed, the team's rules reach no session, and each session says so when it
starts.

How much of a note the model gets depends on the agent:

| Agent                                                       | Your rules                                                                       | Your team's rules                                          |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Claude Code                                                 | In full, as a file in `~/.claude/rules/program-clerk/`.                          | In full up to 10,000 characters, from the session's start. |
| Codex                                                       | In full, from the session's start.                                               | In full, from the session's start.                         |
| Antigravity, OpenCode, Kiro, GitHub Copilot, VS Code, Devin | Each rule's heading and first paragraph, from the session's start.               | The same.                                                  |
| Grok Build                                                  | Each rule's heading and first paragraph, with the result of its first tool call. | The same.                                                  |
| Goose                                                       | Each rule's heading and first paragraph, from `/pickup`.                         | The same.                                                  |

A longer note arrives in the short form that the other agents get. The limit is 100,000 characters
everywhere but for the team's rules in Claude Code. Put the rule itself in its first paragraph, so
every agent gets it. The model reads these notes in every session, so each rule you add makes every
session cost a little more. When your session starts an agent of its own, the plugin's hooks don't
give it these notes: the session passes on what that agent's task needs.

In Claude Code, the plugin writes the file with your rules again when the note changes, over any
change you make to it. Claude Code loads the file in every session on the machine, even with the
plugin turned off. To remove it, run `node "<the plugin's folder>/scripts/key.mjs" remove`, which
also removes your key and the rules kept for an outage, or delete `~/.claude/rules/program-clerk/`
after you uninstall the plugin. The session that writes the file gets the short form of your rules
too, since a version of Claude Code earlier than 2.1.345 loads a changed file only from the next
session on.

Program Clerk carries rules alone. Keep your own settings, skills, and hooks in a private Git
repository or a dotfiles manager. Share a team's skills and hooks in the project's repository or as
a plugin, and set what everyone must have in your agent's managed settings. Tools that copy such
files between machines, agents, or team members exist too. Compare what each one covers for the
agents you use before you choose one.

## What you keep telling your agents

Type `/pc reflect` in a project's checkout, in Claude Code, OpenCode, or Kiro. In Codex, type
`$program-clerk:pc reflect`, and in Copilot CLI, Antigravity CLI, Devin, Goose, and Grok Build,
`/program-clerk:pc reflect`. It reads your own messages from that project's sessions of the last 30
days in the same agent, finds what you had to say more than once, and proposes each as a rule. You
accept or reject it on the account's proposed rules page, and the next session starts with it, in
every agent the plugin serves. It runs only when you type it. `/pickup` names it once on each
machine, in a project that has rules. After a first run in a project, `/pickup` says when the next
one is due: two sessions or more wait, the oldest of them within a week of the 30 days a run reads
back.

- **Before it reads,** one line says how many sessions and messages are new since the last run, and
  about how many tokens they take. A run has a bound: what doesn't fit waits for the next one.
- **Before it proposes a new rule,** it looks for the same rule in your other projects. When one has
  it already, that rule is proposed for your own rules, in the words it has there, so you don't get
  a second copy. The other project keeps its own until you pick it in `/pc rules`.
- **After,** it lists each proposal with its address, whether the rules you accepted earlier held,
  and, except in Grok Build and Kiro, the tokens its readers used. A wish it can't read goes to the
  project's Inbox as a question to you. The project's and the team's rules that you had to repeat go
  there as one item, with clearer words or with what a check, such as a hook, would look for. A
  repeated rule of your own, from your rules note or from your agent's own file, such as
  `~/.claude/CLAUDE.md` or `~/.codex/AGENTS.md`, is shown to you alone.
- **What stays on your machine:** the pages it cuts from the sessions your agent keeps, which it
  removes after the run, and what it met only once. The commands you run with `!` are left out, and
  in Claude Code the text you paste. The other agents don't mark a paste, so there the agents that
  read your messages read it too.
- **What your team can read:** each proposal, what goes to the project's Inbox, and for each of the
  project's rules the number of sessions it had to be repeated in. From Claude Code, a proposal or a
  question can hold one sentence of yours. A longer quote, or one that looks like a secret, is left
  out.
- **While it reads in Codex, Antigravity, Goose, and Kiro,** the agents that read your messages have
  a shell, and your team reads what is written to your account. So from the start of a run until it
  has what they found, the plugin's scripts refuse to write, in that whole session: `/wrap` and the
  queue wait. In Codex, Antigravity, and Kiro, the account's tools that write refuse too. In Grok
  Build the readers have no shell, so the tools alone refuse. If you don't want to finish a run,
  tell the agent: it ends the run and removes the pages. A run left open holds for a day at most.
- **You pick first in the other agents.** A rule drawn from an email you pasted could carry its
  words, so there the agent shows you each proposal and question with the sentence behind it, and
  files only the ones you keep. Answer `all`, `none`, or the numbers, such as `1, 3`, and nothing
  else in that message: the plugin reads your pick from your own words, never from the agent's.
  Until then, your team sees nothing, and the next run reads the same messages again.
- **In Antigravity,** it reads what you typed in the CLI's terminal, as far back as the CLI keeps
  its prompt history: 2,000 entries, unless you set `historySize` in the CLI's `settings.json`. It
  doesn't read the sessions of the Antigravity App or its IDE, and doesn't run in them.
- **In Kiro,** it reads what you typed in the CLI's terminal, what you typed while Kiro worked
  included. Where you set `chat.historyMode` to `global`, a message counts as yours while it is
  among the last 1,000 entries of that history. It doesn't read the sessions of Kiro's other apps.
- **In Goose,** it reads what you typed in the CLI's terminal. Goose doesn't note who is there after
  a `/new` or a `/clear`, so from then on a run takes a message for yours when it is among the last
  100 entries of the CLI's prompt history. It doesn't read the sessions of Goose Desktop, and
  doesn't run there.
- **In OpenCode,** a message that one of your own commands makes holds the command's text. So as
  OpenCode stores such a message, the plugin adds the line you typed to it, from the command's call
  in OpenCode 1 and from the terminal's prompt history in OpenCode 2, and a run reads what follows
  the command's name. No model gets that note. The whole text counts as yours in a session from
  before the plugin did this, and in OpenCode 2's apps.
- **In Grok Build,** it reads what you typed in the terminal, by `grok`'s own history of your
  prompts. It can't say what its readers used: `grok` counts no agent's tokens.
- **A program's message in a session you opened** reads as yours in Codex, Goose, Grok Build, and
  OpenCode 1, such as one that a script adds with `codex exec resume`, `goose run --resume`,
  `grok --continue -p`, or `opencode run --continue`. In an open session it is no answer to the
  list, unless the prompt history of Goose or OpenCode 1 still has that same answer from you. A
  session that a program started is left out, and so is a message that another agent sends to a
  Codex session with `codex queue`.
- **In Codex,** your answer to the list counts when you type it in Codex's terminal or its editor
  extension. Another editor's client can send it with no sign that you typed it: then answer in the
  terminal, in the same session, which `codex resume` opens. A run can't read a session that Codex
  compressed, which Codex does a week after its last change if you turn on
  `local_thread_store_compression`. It tells you how many it left out.

With more than one agent, run it in each: a run reads the sessions of the agent you type it in, and
sends them to that agent's model alone.

- **What they share:** the rules, the proposals that wait for you, those you rejected in the last 30
  days, the questions in the project's Inbox, and how often a rule had to be said again. The agents
  that read your messages are told to leave out what any of these already holds.
- **What you told each agent once** counts as told twice. For that, the agent's one-line summary of
  it stays on your machine, and the next run's model reads it, whichever agent that is in.
- **A rule about one agent alone** names it, as in "In Codex, …". Every agent reads it, and the
  others have nothing to do for it.

You choose the model that reads, as [Which model the agents run on](#which-model-the-agents-run-on)
says.

## Rules that repeat or disagree

A rule you gave in two projects stays in both, also after you move it to your own rules. To find
such rules, type `/pc rules` in any project, in Claude Code, OpenCode, or Kiro. In Codex, type
`$program-clerk:pc rules`, and in Copilot CLI, Antigravity CLI, Devin, Goose, and Grok Build,
`/program-clerk:pc rules`. It runs only when you type it.

One line says how many rules it reads, and about how many tokens they take, without the whole text
of each rule it names. One agent then reads each project's rules as a session gets them, the heading
and the first paragraph, beside your own rules, your team's, and the instruction file your agent
loads everywhere, such as `~/.claude/CLAUDE.md`. You get one numbered list:

- **A copy:** a project's rule says what your own rules, your team's, or your file says. The entry
  names what only the copy says. If you pick it, the copy's retirement is proposed. Anyone else on
  the project, and a machine or an agent without your rules or that file, would lose the rule, and
  the plugin can't tell whether there is one.
- **Two rules that disagree:** say which one is right, and new words are proposed for each place
  that says the other thing.
- **A rule for every project:** if you pick it, it's proposed for your own rules, and its retirement
  in the project beside it.
- **A rule that stops too soon:** its first paragraph ends in a colon, so a session never sees the
  instruction. If you pick it, words that put the instruction first are proposed.

Answer with the numbers, such as `1, 2a, 4`, or `none`. Nothing is proposed until you answer, and no
rule changes until you accept its proposal on the account's proposed rules page.

- **What your team can read:** each proposal. It names a heading of your own rules or your file, and
  quotes nothing from them: the command checks the agent's words against yours, and new words that
  repeat them are printed for you to apply, never proposed. A change to your rules or your file is
  yours to make too, and printed the same way.
- **What it doesn't read:** past 360,000 characters of rules, it leaves out the projects longest
  without a `/wrap`, and names them.
- **While the agent reads,** nothing else in that session writes to your account in the agents where
  that holds for `/pc reflect`, and for the same reason: it reads your agent's own file, and your
  team reads what is written to your account.

In December 2026, Claude Opus 5.5 compared 293 rules in 26 projects for $1.37, at Anthropic's list
price. A stronger model also finds the rules that disagree. A cheaper one mostly finds the copies.

## Which model the agents run on

`/pc reflect`, `/pc rules`, and `/sweep` start agents of their own, and you choose their model.
`/pc rules` takes what is said here of `/pc reflect`, and the account's default under the same key.
The first of these that is set counts:

1. **The command, for one run:** `/pc reflect --model=opus`, or `/sweep --model=haiku`. `current` is
   the model your session runs on (with `/sweep`, the default version of its family, such as Opus).
   - Claude Code starts a subagent by `sonnet`, `opus`, `haiku`, or `fable` alone. Another
     provider's model goes in your own setting.
   - Codex takes any model it lists for you, as in `$program-clerk:pc reflect --model=gpt-6-luna`.
   - Copilot takes any model that its `/model` lists for you, as in
     `/program-clerk:pc reflect --model=gpt-6-luna`.
   - Antigravity takes a tier, `flash_lite`, `flash`, or `pro`, as in
     `/program-clerk:pc reflect --model=flash`.
   - OpenCode 2 takes any model you connected, with its provider, as in
     `/pc reflect --model=openrouter/openai/gpt-6-luna`. OpenCode 1 takes none here: set the agent's
     own, below.
   - Devin takes none here either: its own setting, below, is the one choice there.
   - Kiro takes none, here or in a setting of its own: its agents run on your session's model, which
     you pick with `/model`.
   - Goose takes any model of the provider your session runs on, as in
     `/program-clerk:pc reflect --model=gpt-6-luna`.
   - Grok Build takes any model that its `/model` lists for you, as in
     `/program-clerk:pc reflect --model=grok-4.6`.
2. **Your own setting,** for every agent your agent starts for you.
   - In Claude Code, with any provider's model you connected, in `~/.claude/settings.json`:

     ```json
     {"env": {"CLAUDE_CODE_SUBAGENT_MODEL": "haiku"}}
     ```

   - In Codex, in `~/.codex/config.toml`:

     ```toml
     [agents]
     default_subagent_model = "gpt-6-luna"
     ```

   - In Copilot, type `/subagents`, and pick a model for `reflect` or for `sweep`. The sweep's other
     agents, `sweep-lead` and `sweep-tools`, have their own lines there.

   - Antigravity CLI has no such setting.
   - In OpenCode, in `~/.config/opencode/opencode.json`, under `agents` in OpenCode 2 and `agent` in
     OpenCode 1:

     ```json
     {"agents": {"program-clerk:reflect": {"model": "openrouter/openai/gpt-6-luna"}}}
     ```

     The sweep's agents are `program-clerk:sweep` and `program-clerk:sweep-tools`, each with an
     entry of its own.

   - In Devin, in `~/.config/devin/config.json`, for every agent it starts but its general one:

     ```json
     {"agent": {"subagent_model": "swe-2-flash-medium"}}
     ```

   - In Goose, in `~/.config/goose/config.yaml`:

     ```yaml
     GOOSE_SUBAGENT_MODEL: gpt-6-luna
     ```

     Set in your environment instead, it also counts before a model you name for one run.

   - In Grok Build, in `~/.grok/config.toml`:

     ```toml
     [subagents.models]
     "program-clerk:reflect" = "grok-4.6"
     ```

     The sweep's agents are `program-clerk:sweep` and `program-clerk:sweep-tools`, each with a line
     of its own.

3. **The account's default,** for members who set none. An admin adds it to the note
   `_admin/settings.md`, or accepts the change your agent proposes. Models go under the agent they
   are for, since a model's name means something in one agent alone:

   ```yaml
   models:
     claude-code:
       reflect: opus
       sweep: sonnet
     codex:
       reflect: gpt-6-luna
       sweep: gpt-6-luna
     copilot:
       reflect: gpt-6-luna
     antigravity:
       reflect: flash
       sweep: flash
   ```

With none of them, each runs on your session's model, but for `/sweep` in Claude Code, which runs on
what that calls `sonnet`, and for Devin, which picks its agents' model itself. When your Copilot
session is on **Auto**, Auto picks each agent's model too.

In Claude Code, the small agent that leads a sweep stays on `sonnet`, whatever you choose for the
others. It was a tenth to a quarter of the cost in the sweeps we measured. To move it too, set
`CLAUDE_CODE_SUBAGENT_MODEL_FORCE` to `1` beside your own setting: Claude Code then runs every
subagent on that model, and a name in a command no longer counts.

What to expect for `/pc reflect`:

| Choice           | What you get                                                                                                     | What it costs                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| A stronger model | It also finds a wish you put in different words each time, and words the rule well.                              | $0.61 for 134 messages with Claude Opus 5.5.        |
| A cheaper model  | It finds what you repeat in much the same words, and a rule that was broken again. It can miss the subtler ones. | $0.29 for the same messages with Claude Sonnet 5.5. |

What to expect for `/sweep`:

| Choice                | What you get                                                                                                            | What it costs                                                                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `sonnet`, as it comes | Summaries that name what a search looks for.                                                                            | $1.09 to $3.28 a sweep with Claude Sonnet 5.5, in an account with several projects in daily use.            |
| A stronger model      | We have not compared it.                                                                                                | About twice as much with Claude Opus 5.5, by its price.                                                     |
| A cheaper model       | Thinner summaries: over 12 notes, Claude Haiku 5.5 missed 18 subjects where Sonnet missed 7, with as many false claims. | About a tenth of Sonnet's cost on ordinary notes, and a third on long ones. The lead's cost stays the same. |

We measured these in December 2026, on one account, at Anthropic's list prices. In Codex we ran both
on made-up sessions and notes alone, their agents on `gpt-6-luna`: `/pc reflect` read 564,000 tokens
for 276 messages, 500,000 of them from the cache, and `/sweep` read 1.3 million for 14 summaries and
5 suggestions, 1.2 million of them from the cache. In Copilot CLI, on Copilot Free and **Auto**,
`/pc reflect` used 0.73 AI Credits for 8 made-up messages, and `/sweep` 2.3 for 3 summaries and 5
suggestions. In Antigravity CLI, on Gemini 4 Hydrogen, `/pc reflect` read 217,000 tokens for the
same 8 messages, 156,000 of them from the cache, and `/sweep` 1.2 million for 3 summaries and 4
suggestions, 953,000 of them from the cache. In OpenCode, on DeepSeek V4 Pro, `/pc reflect` read
125,000 tokens for the same 8 messages, 85,000 of them from the cache, and cost $0.04. `/sweep` read
0.8 to 0.9 million for 3 summaries and 5 suggestions, most of them from the cache, about $0.30 at
the list price. In Devin, on its Free plan, `/pc reflect` read 162,000 to 225,000 tokens for the
same 8 messages, most of them from the cache. `/sweep` read 0.6 to 0.7 million for 3 summaries and 5
suggestions, and 0.8 million for 14 and 5, most of them from the cache. In Goose, on NVIDIA's
Nemotron 3 Ultra, `/pc reflect` read 236,000 to 406,000 tokens for the same 8 messages, most of them
from the cache. `/sweep` read 0.5 million for 3 summaries and 5 suggestions, and 0.6 million for 14
and 5, over half of them from the cache. In the Kiro CLI, `/pc reflect` used 0.3 to 0.9 of the
plan's credits for the same 8 messages on Qwen3 Coder Next, and 1.3 to 1.9 on MiniMax M2.5. `/sweep`
used 1.3 to 1.4 for 3 summaries and 5 suggestions on Qwen3 Coder Next. We compared no other models.
Each run's report says what it used, by model, except in Grok Build, whose `grok` counts no agent's
tokens, and in Kiro, which shows the credits itself after each turn.

## Leases

A lease names one holder for a working tree. The first session in a checkout holds it, a second
session there is subordinate (it reads freely and sends its edits as a handoff), and a lease left
unrenewed for an hour passes to the next session that starts in the checkout.

In Codex, Copilot, Antigravity, Devin, Goose, Grok Build, Kiro, and OpenCode, an idle session hands
its checkout over: another session of the same agent on your machine takes it when it starts there,
or at its first edit. So you can type `/new`, go on in a second terminal, or close the first one's
window. The first session takes the checkout back the same way, and is told that files may have
changed. An edit from a session that works in another folder goes through too, and the idle session
keeps its checkout. While a session or an agent of its works, another session's edits are refused,
and the refusal says so: wait for that turn to end, or stop it.

- In OpenCode 1, this reaches the sessions of one terminal.
- In Antigravity, Devin, and Goose, it takes Node.js 22.13 or later, which can read the agent's
  database.
- When a terminal of Codex, Devin, or Goose closes in the middle of a turn, nothing says that the
  turn is over. Its lease stays until an hour after its last renewal, when the next session you
  start takes it. The same holds when you stop Goose while its model thinks, or a turn in Devin that
  waits for an agent, until you type in that session again. In Codex and Goose, the same holds when
  you close a terminal's window and then delete its session.

Your account chooses what a lease covers, for every member at once:

- **`checkout`** (the default): each clone has its own lease, keyed by its host and path. Members
  who each work in their own clone never wait for each other, and git brings their work together
  through branches and pull requests.
- **`repository`**: one lease covers every clone of a repository on every machine, keyed by its
  remote. Work from another clone arrives at the holder as a handoff. Use this mode only in an
  account with one person, who keeps one line of history across several machines: a teammate's agent
  would wait for yours, and the handoff it sends goes to that teammate's own agents alone. A linked
  worktree of a clone is outside its lease: a session that starts there claims none, and its edits
  go through, so an agent working in a worktree never takes the repository from the session in its
  main checkout.

To choose `repository`, an admin of your account creates the note `_admin/settings.md` in the app
with the following content, or accepts it on the account's Proposals page when an agent proposes it.
An agent can't write the note:

```markdown
---
title: Program Clerk settings
type: meta
leases: repository
---
```

Each session reads the setting when it starts and keeps it until it ends. A session that can't read
the setting uses the value it read last on that machine, or `checkout`.

Handoffs are addressed to the repository (`repo:github.com/OWNER/NAME`) in both modes, so any
session of the same person working in a clone of it can take one. The `handoff` skill files them,
moves their patches, and applies them.

### What the gate doesn't check

The hook checks the edit tools only. A write through a shell command isn't checked: before an agent
writes into a checkout that way, it claims the lease with `lease_claim` and acts on the answer. On
Windows, the same holds for the PowerShell tool.

## Permissions

Your agent decides what to ask you before it acts, by its own settings, and the plugin never edits
them. Some agents would ask about every script the plugin runs. There, the plugin asks you once, and
after a yes its hook answers for its own scripts.

### What the plugin answers for you

| Agent                        | Who asks about the plugin's scripts                              | What the plugin does after your yes                                                                                           |
| ---------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Claude Code, Grok Build      | The agent, by its own settings                                   | No change                                                                                                                     |
| The GitHub Copilot app       | The app, until you trust the repository                          | No change                                                                                                                     |
| VS Code                      | VS Code, by its own settings                                     | No change                                                                                                                     |
| OpenCode, Goose              | Nobody, unless you set the agent to ask                          | No change                                                                                                                     |
| Codex                        | Codex, with a rule for you to save                               | No change: the rule is yours                                                                                                  |
| Antigravity                  | The plugin, once                                                 | Approves its scripts, and runs them outside the sandbox, where they reach your account                                        |
| Copilot CLI, Devin, and Kiro | The plugin, once, in Copilot's own dialog or by the agent itself | Approves its scripts and its agents' working files, and in Kiro its own skills, files, and the pages it writes for its agents |

A yes covers one plain command at a time that runs a script of the plugin's in a git checkout. It
doesn't cover another program, a command that does more, or the script that saves your key. Each yes
is a file in `~/.local/state/program-clerk/`, such as `kiro-allowed`: delete the file to take the
yes back.

Your own rules come first:

- **A rule that denies a command, or asks about it,** wins over your yes in Antigravity, Copilot
  CLI, Devin, and Kiro. An administrator's rules do too in Copilot CLI and Kiro.
- **In Antigravity, Copilot CLI, and Kiro,** the plugin first looks for a rule of yours that could
  cover its scripts. When it finds one, it leaves each call to your agent, which asks or refuses as
  you set it. In Kiro, any `ask` rule does this, whatever it names. In Copilot CLI, any
  `--deny-tool` does, except one on another program, such as `shell(git push)`.

The plugin changes a few calls in other ways:

- It can refuse an edit, as [Leases](#leases) describes, and a tool that writes notes while
  `/pc reflect` reads your messages, or `/pc rules` your rules.
- It refuses your agent's edit of any file in `~/.local/state/program-clerk/`, where your key and
  each yes are. To change a file there, use a terminal of your own. A command that your agent runs
  can still reach the folder: your agent's own rules decide on commands.
- It gives its own scripts more time: up to ten minutes in OpenCode 1, and 280 seconds in Devin.
- In Devin, when a command runs one of its scripts by the variable that its skills use for the
  plugin's folder, it writes the folder out before Devin asks you about the command or runs it.
- In OpenCode, it adds the line you typed to a message that one of your commands makes, for
  [`/pc reflect`](#what-you-keep-telling-your-agents).
- In OpenCode, the agents of a sweep get only the tools their work needs, and your own session
  doesn't get the tools that those agents alone use. Your own rules win here too.

### Choices that are yours

These settings decide how much your agent does without asking you, and when the plugin's code
changes, so the plugin leaves each to you:

- **Any agent: say no when it offers to remember `node`.** A yes covers every program that Node.js
  can run. For the plugin's scripts, answer the plugin's own question where it asks one. Claude Code
  and Grok Build have no such question: there, allow each script when the agent asks about it.
- **Kiro: call the account's tools without asking.** Add this rule to
  `~/.kiro/settings/permissions.yaml`, under its `rules:` line if it has one:

  ```yaml
  rules:
    - capability: power
      match: ['program-clerk', 'program-clerk/*']
      effect: allow
  ```

  It covers the tools that write your notes too. Every version of a note is kept, so you can bring
  an earlier one back.

- **Antigravity: call the account's tools without asking.** Add this rule to
  `~/.gemini/antigravity-cli/settings.json`, in the `allow` list of its `permissions` if it has one:

  ```json
  {
    "permissions": {
      "allow": ["mcp(program-clerk_program-clerk/*)"]
    }
  }
  ```

  Like the rule for Kiro, it covers the tools that write your notes, and no other server's. To allow
  one tool alone, choose the answer that always allows it when Antigravity asks.

- **Goose: be asked before a command runs.** Type `/mode approve` in the session.
- **OpenCode: choose when the plugin updates.** OpenCode follows this repository's `main` branch by
  itself. To stay on one version, put a commit's full ID, from the repository's
  [commits page](https://github.com/apodictum/program-clerk/commits/main), in place of `main` in the
  plugin's address. To update, change the ID.
- **Goose: choose when the plugin updates.** Install it without `--auto-update`, and run
  `goose plugin update program-clerk` when you want the new version.

### What the plugin reads of your agent's

The plugin reads some of your agent's own files on your machine:

- **Its session records,** to tell which session an agent works for, whether another session is
  idle, and whether you typed the message that started the work. `/pc reflect` also has agents read
  the messages you typed, as [What you keep telling your agents](#what-you-keep-telling-your-agents)
  describes.
- **Its instruction files,** such as `~/.claude/CLAUDE.md` and those in `~/.claude/rules/`, which an
  agent of `/pc reflect` or `/pc rules` reads beside your rules.
- **Its permission settings, and the command that started it,** to see whether you would be asked,
  and whether a rule of yours comes first.
- **The notes Claude Code keeps of its own,** in `~/.claude/projects/`, which `rules.mjs memory`
  lists by project with each note's description. It reads a note whole only when you pick it, and it
  learns a folder's project from the working folder that a transcript beside it records.
- **The entries Goose's Memory extension keeps,** in its own folder and in `.goose/memory/` in each
  folder that its sessions record, read the same way.
- **The memory Codex writes of its own,** `MEMORY.md` and `memory_summary.md` in
  `~/.codex/memories/`, read the same way. Codex rebuilds them from its sessions, so the plugin
  removes none of it.
- **The newest export of Kiro's Memory,** `kiro-memories.jsonl` or a numbered one in `~/Downloads`,
  read the same way. Kiro keeps the memory itself in a database the plugin doesn't open.

Program Clerk gets none of their text but the notes that you pick in `/pc import`, and what
`/pc reflect` files. In Claude Code, that is every proposal and question it makes, some with a
sentence of yours. In the other agents, it is the ones you pick.

## Keys

On each machine, the plugin keeps your key in a file only you can read,
`~/.local/state/program-clerk/key`. Its MCP tools, hooks, and scripts read the file at each call, so
a new key needs no restart.

### Give a machine its key

To give a machine its key without copying one, pair it: in Claude Code, type `/pc pair`, as in
[Install](#install). Outside a session, run `node "<the plugin's folder>/scripts/key.mjs" pair` in a
terminal of your own: in Antigravity, which has no `/pc pair`, and before a session starts on a
machine that shares its key with others (see [Several machines](#several-machines)). It works the
same way, and the code the page shows goes at its prompt, or later into `key.mjs pair <code>`. A
pairing's code works once, for 10 minutes, and only on the machine that started the pairing.

When this machine renewed the key the file held before, pairing recalls that key, since no other
machine holds it, even when the answer to its last renewal was lost. Otherwise the old key stays,
and the command says so: recall it on the Keys page once no machine uses it.

To paste a key instead, make one named for the machine on the Keys page, and save it with
`node "<the plugin's folder>/scripts/key.mjs" set` in a terminal of your own. It asks for the key
and shows nothing as you type.

### Renewal

The plugin renews the key in the key file itself: at its first session start on a machine, then
weekly, it replaces the key's secret, so the key never reaches its date while you work there. The
first renewal ties the key to that machine, and within about a quarter of an hour the key's old text
stops working everywhere it was copied, as [Several machines](#several-machines) describes. When a
key has leaked, don't wait for a renewal: recall it on the Keys page.

The plugin never renews a key in `PROGRAM_CLERK_KEY`, or one on a machine with no ID of its own,
such as many containers: that key ends 30 days after it was made, on the date that the Keys page
shows. When a renewal is refused, the next session start says why. Every 90 days the account system
asks you to approve your keys again with **Keep** on the Keys page, and mails you a week before; in
that week, each session start says so too.

In Codex, OpenCode 2, and Antigravity, the MCP tools hold no key, so a renewal leaves them working.
They sign in to your account with a sign-in of their own, which ends after 30 days, however often
you use it. The tools then stop while the hooks go on: take the sign-in step of
[In Codex](#in-codex), [In OpenCode](#in-opencode), or [In Antigravity](#in-antigravity) again. In
Antigravity, the sign-in works in its App, its CLI, and its IDE from 2.6.0; an older IDE, and
Antigravity's Remote Agents, can't make it, so update an older IDE to use the tools.

### Replace a key

To replace a machine's key, pair the machine again. The hooks and scripts of running sessions read
the new key at their next call, and the MCP tools once the old key stops working. A key in
`PROGRAM_CLERK_KEY` reaches only the hooks and scripts of sessions started from a shell that has it,
and never the MCP tools, so pair the machine to give the tools a key in the key file. Each session
start says so when the tools have no key.

### Several machines

Give each machine a key of its own. A key belongs to the first machine that renews it, and within
about a quarter of an hour its old text stops working everywhere else. So have your own scripts on a
machine read its key file, never a copy of the key.

To set up another machine, install the plugin there, start a session, and type `/pc pair`.

If your machines share one key, move them to a key each in this order:

1. Choose the machine that keeps the shared key. If one of them renewed it already, that one keeps
   it, and a session start on each of the others says the key was refused.
2. On each other machine, before its next session starts, run
   `node "<the plugin's folder>/scripts/key.mjs" pair` in a terminal of your own. A session start
   renews the key in the key file, and the first machine to renew the shared key keeps it, so
   `/pc pair` inside a session comes too late here.
3. Wherever else a machine holds a copy of the shared key, such as `PROGRAM_CLERK_KEY` in a shell
   profile, replace it with that machine's own key.
4. Start a session on the machine that keeps the shared key. It renews the key there, and every copy
   left anywhere else stops within about a quarter of an hour.

When you stop using a machine, recall its key on the Keys page.

## Settings

| Variable            | Use                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| `PROGRAM_CLERK_KEY` | The key when no key file is saved. The hooks and scripts read it; the MCP tools read only the key file. |
| `PROGRAM_CLERK_URL` | The address the hooks and scripts call. The default is `https://api.programclerk.dev`.                  |
| `XDG_CACHE_HOME`    | Where the hooks keep their cache (`program-clerk/` under it).                                           |
| `XDG_STATE_HOME`    | Where the plugin keeps what lasts, such as your key file and the rules kept for an outage.              |

Without the `XDG_` variables, the hooks use `~/.cache/program-clerk/` and
`~/.local/state/program-clerk/`.

### How a checkout finds its project

A project goes by its repository's address, such as `github.com/acme/shop`, so everyone on a team
who clones the repository shares its notes, whatever each folder is called, over SSH or HTTPS. An
SSH alias for a host counts as that host. The notes are under the repository's name, `shop`; when
another repository in your account has that name, the second gets a longer one, such as
`other-shop`. The first line of a session shows both: `shop (github.com/acme/shop)`.

- **A fork is a project of its own.** When a repository's name is taken, the session asks you
  whether it is the same project or its own, and saves nothing to it until you answer.
- **A repository that moves** to another organization or host keeps its project: tell your agent it
  is the same project, or add the new address on your account's Projects page, where you also remove
  the old one. To move many, have your agent add each new address before your team switches its
  remotes.
- **To choose the project yourself,** write it on the first line of a file named
  `.program-clerk/project` at the root of the checkout, and commit it for your team. Write a
  repository's address, the one whose project this is: several repositories can share a project that
  way, and forks carry the file. A plain name works too, and means the project of that name in the
  account of whoever has the clone, so keep it to a folder with no remote.
- **A folder with no remote** is named after the folder, in lowercase, with a hyphen for each
  character that isn't a letter, a digit, or a dot: `My_App` is the project `my-app`.

A change on the Projects page reaches a session when it starts, and at `/pickup`.

## Support

For help with the plugin or your account, write to
[support@apodictum.com](mailto:support@apodictum.com).

## Release notes

- 0.10.1 _A server that stops responding no longer slows each edit, a session that is working keeps
  its checkout, and the hooks take less time at each tool call. It fixes ways for a secret, or a
  file that an agent named, to reach your account's notes. What a public repository shows to its own
  people alone, such as an unpublished security advisory, stays out of the notes until an admin opts
  the repository in. `/pickup` files new threads from GitLab, Forgejo, and Gitea too. `/sweep`
  archives a decision that a later one supersedes once no live note cites it, and leaves a project's
  lessons and plans in place. `/wrap` leaves Claude Code's memory files whole until you pick them in
  `/pc import`, which also reads your agent's rules folders._
- 0.10.0 _The account's tools work again in the current Devin. In Goose, they now come with the
  plugin, with no sign-in of their own: it needs Goose 1.39, and you turn off a `program-clerk`
  extension that you added by hand. Grok Build runs `/sweep`, `/pc reflect`, and `/pc rules`, and in
  Copilot `/sweep` reads long notes whole. `/pc import` also takes in the notes that Claude Code,
  Codex, Goose, and Kiro keep of their own. `/pickup` lists what is ready to start. A new session in
  Claude Code, Codex, or OpenCode shows on your screen what needs you. The first `/sweep` in a
  project's checkout archives its old decisions. Antigravity asks once more whether the plugin's
  scripts may run._
- 0.9.0 _New `/pc rules` finds the rules that repeat or disagree across your projects. `/pc import`
  reads the rules file of the agent you run it in. `/pc reflect` shows a rule of your own that you
  had to repeat to you alone, no longer to your team. A session that starts while the server is down
  gets the rules that your machine kept from the last start. Copilot CLI 1.0.129 loads the plugin's
  skills again._

## License

Apache-2.0. For more information, see [LICENSE](./LICENSE).

# program-clerk — AI Agent Rules

## Project identity

The public marketplace for Program Clerk's Claude Code plugins, and the `program-clerk` plugin
itself: the MCP connection to an account (`plugins/program-clerk/.mcp.json`), the hooks every
session runs (`plugins/program-clerk/hooks/claude.json`, which the manifest names), and the skills
(`plugins/program-clerk/skills/`). The same folder is Antigravity's plugin: its manifest
`.antigravity-plugin/plugin.json`, and `hooks.json` and `mcp_config.json` at the plugin's root,
which Claude Code ignores. Grok Build's `grok` loads the plugin wherever Claude Code installed it,
and runs its hooks as they are. OpenCode loads `plugins/program-clerk/opencode.mjs`, which the
repository's `package.json` exports as `"."` and `"./server"`, from a Git spec of the repository.
Goose installs the repository whole as an Open Plugins plugin: `.goose-plugin/plugin.json` at the
root names the plugin's skills, and `hooks/hooks.json` at the root runs its hooks. Kiro installs
`agent-plugins/program-clerk/` as a Power, a package on the Agent Plugins 1.1 standard: its own
`plugin.json`, `hooks.json`, and `mcp.json`, with copies of the plugin's `scripts/` and `skills/`,
since the standard fixes those at the package's root and Antigravity's `hooks.json` holds the
plugin's. Copilot CLI installs the same package by `.github/plugin/marketplace.json`, which it reads
before `.claude-plugin/`'s, and runs the package's `com.github.copilot/hooks/hooks.json`, never its
root `hooks.json`. VS Code's Copilot harness runs Copilot CLI's runtime, which it bundles, so it
installs and runs the package the same way, the `copilot` adapter's payload and answers included,
and keeps the plugin in Copilot CLI's `installed-plugins/`. Codex installs `plugins/program-clerk/`
from the marketplace Claude Code reads, and takes its `.codex-plugin/plugin.json` before
`.claude-plugin/`'s: it names `hooks/codex.json`, and the skills and `.mcp.json` are the plugin's
own. Devin installs `devin/program-clerk/`, a package of its own, from a path in this repository:
its `.devin-plugin/plugin.json` names the bridge as its MCP server, its root `hooks.json` runs its
hooks, and its `scripts/` and `skills/` are copies, since Devin runs a plugin's `hooks.json` and
`hooks/hooks.json` both and injects the `AGENTS.md` at its root into every session, so neither the
repository's root nor another harness's folder can be its plugin. The server is a separate, private
product; nothing here is server code.

## Critical rules

- **The plugin's scripts use Node's built-in modules only.** Claude Code installs a plugin by
  copying its folder and runs no `npm install`, so `plugins/program-clerk/` has no dependencies. The
  repository's `devDependencies` serve the tests and the formatter.
- **Every Claude Code hook is exec form:** `"command": "node"` with the script in `args` under
  `${CLAUDE_PLUGIN_ROOT}`, and an explicit `timeout`. It runs the same under Git Bash, PowerShell,
  or no shell. Antigravity takes a command line, run from the plugin's folder:
  `node ./scripts/hooks/<name>.mjs --harness=antigravity` with no quotes, since `cmd.exe` skips a
  line with double quotes, and an explicit `timeout`. `after-tool.mjs` runs there on
  `PreInvocation`, whose answer reaches the model, where `PostToolUse`'s doesn't. The Agent Plugins
  package's handlers are
  `{"command": "node", "args": ["${PLUGIN_ROOT}/scripts/hooks/<name>.mjs", "--harness=agent-plugins"]}`,
  closed objects with no timeout, the client's own limit applying. Copilot CLI's are
  `{"type": "command", "exec": "node", "args": ["scripts/hooks/<name>.mjs", "--harness=copilot"], "cwd": "${COPILOT_PLUGIN_ROOT}", "timeoutSec": 5}`,
  since Copilot expands the root in `cwd`. A `preToolUse` hook that fails there refuses the call, so
  the gate matches the `copilot` adapter's edit tools alone, and it runs through a shell that exits
  0 whatever `node` did: `"bash": "node scripts/hooks/lease-gate.mjs --harness=copilot || true"` and
  `"powershell": "…; exit 0"`. A refusal still comes as an answer with exit 0, and a missing or
  failing `node` lets the call through. Codex drops a handler's `args`, so its handlers are one
  string each, run by a shell: `node "${PLUGIN_ROOT}/scripts/hooks/<name>.mjs" --harness=codex`,
  with `commandWindows` naming `%PLUGIN_ROOT%` for `cmd.exe`, and an explicit `timeout`. A handler
  that fails there lets the call through, and every answer is JSON, since a start's plain answer
  that opens with `[` fails. Devin drops a handler's `args` too, so its package's handlers are one
  string each, `node "${PLUGIN_ROOT}/scripts/hooks/<name>.mjs" --harness=devin`, with an explicit
  `timeout`; a handler that fails lets the call through, and a context reaches its model only as
  JSON whose `hookEventName` names the event.
- **The Agent Plugins package's `scripts/` and `skills/` are copies, and so are Devin's.** Change
  the plugin's, then run `npm run packages`; `tests/test-agent-plugins.mjs` and
  `tests/test-devin.mjs` fail while a byte differs. The Agent Plugins package's adapter,
  `agent-plugins`, takes an edit's targets from the standard's `file.modify` profile alone, since it
  can't know a client's tool names, and the standard says a client should send that profile, not
  that it must: before the package's root `hooks.json` serves another client, run that client's
  stage and see each of its edit tools carry the profile, as `kiro.sh` shows for Kiro's `fs_write`
  and `str_replace`. Copilot sends none, so its adapter reads the files an `apply_patch` names. The
  standard also lets a client refuse a call whose `PreToolUse` handler failed, so the same stage
  shows an edit going through when the hooks' `node` fails, as Kiro's does.
- **A hook reads its folder from the payload alone.** The adapter gives `cwd` as text, `''` for
  none, and `topOf('')` is `''`: Antigravity runs a hook in the plugin's own folder, which
  `process.cwd()` or `git -C ''` would read as the session's checkout. Devin's payload names no
  folder, so its adapter takes the one Devin sets for each hook in `DEVIN_PROJECT_DIR`.
- **grok runs Claude Code's hooks file, so its adapter is chosen by the environment.** `harnessOf`
  takes grok's adapter when a hook's environment has `GROK_HOOK_EVENT` and the hooks file passes no
  `--harness=`. It is Claude Code's, with grok's edit tools (`write`, `search_replace`), and a start
  whose lines wait for the first tool's result: of a hook's answers, only a tool result's
  `additionalContext` reaches grok's model, so the start hooks say their lines through `tellStart`
  (`lib/lease.mjs`), which keeps them as the session's notes there, and `after-tool.mjs` hands them
  over, with no key too.
- **OpenCode runs no hooks file: `opencode.mjs` runs the hooks on its events.** One default export
  and nothing else, since OpenCode 1 loads every function a module exports as a plugin: `server()`
  for OpenCode 1's hooks object, and `setup()` for OpenCode 2's domains, which does nothing where
  `ctx.tool` or `ctx.event` is missing, since OpenCode 1 calls it too. Its logic is
  `lib/opencode.mjs`, which runs each hook as `node <hook> --harness=opencode-1` under OpenCode 1,
  whose MCP tools read the key file, and `--harness=opencode` under OpenCode 2, with a payload in
  Claude Code's shape, `editTargets` included, and a child session's edits under its root's
  `session_id` with its own as `agent_id`. The edit gate is OpenCode 1's `tool.execute.before` (a
  throw refuses) and OpenCode 2's permission hook on action `edit` (whose resources are relative to
  `ctx.location.directory`); the start lines go to OpenCode 1's system transform and OpenCode 2's
  session instructions. It keeps every path in Unix form (`unixOf`), joined with `path.posix`, and
  asks the platform's `isAbsolute`, which alone sees a drive letter. Its per-session state keeps
  `SESSIONS_KEPT` sessions. OpenCode 2 runs plugins in one shared background service a user, which
  keeps the environment of the run that started it, so a hook there sees that environment. With
  `PROGRAM_CLERK_OPENCODE_LOG` naming a file, the glue records each registration, start, and gate
  there with its process id; it records nothing otherwise. OpenCode 1 takes a package's entry from
  `"./server"` or `main` only, and ignores a Git spec with a `::path:` subfolder, so the entry stays
  named by the root `package.json`. OpenCode 1 registers an OAuth client only dynamically, which the
  account system doesn't take, so its `config` hook names the MCP server as a local one,
  `scripts/mcp-bridge.mjs` (logic in `lib/mcp-bridge.mjs`): each message goes to the address
  `.mcp.json` names, asking for the server's `core` and the tools the skills name, each described in
  a line (`lib/skill-tools.mjs`'s `wholeListAddress`, the address the README gives Goose too), since
  OpenCode 1 sends every tool with each request; a harness that searches its tools asks with
  `toolsetAddress`, for the whole texts. It sends each message with the key the key file holds at
  that moment, never sent twice, and a request it cannot complete gets a JSON-RPC error. A skill
  that names a new tool adds it to `SKILL_TOOLS`, which `tests/test-skill-tools.mjs` holds to the
  skills' text. The endpoint keeps no session, so a cancellation closes the request's POST. OpenCode
  2's MCP transform names the remote server, which signs in with OAuth.
- **Every hook fails open.** An unreachable server, an answer it can't read, a git that does not
  answer, or a folder outside a checkout means no output and exit 0. A missing key means the same,
  except that `brief.mjs` says so in one line, in the harness's own steps (`noKeyLine`): `/pc pair`
  where the person can type it (Claude Code), else `node "<plugin>/scripts/key.mjs" pair`
  (`KEY_SCRIPT`) in a terminal of their own; and where the MCP tools read the key file
  (`toolsReadKeyFile`) that they have no key either, else how they sign in apart (`toolsSignIn`).
  The one block is the edit gate's refusal of a lease another holder has: exit 2 on Claude Code, and
  on Antigravity, which ignores a non-zero exit, a `deny` answer with exit 0; there the gate prints
  nothing to allow, since it reads `{}` as a refusal. A hook's calls stop by `HOOK_BUDGET_MS`, under
  its 5 s timeout, except for these: `digest-prepare.mjs` runs in the background at a fresh start,
  and `digest.mjs` runs on the prompt `/pickup`, each with a 60 s timeout, since a collection from a
  forge takes seconds: it stops at `COLLECT_CAP_MS`, and a busy repository past it is read once with
  `/pc collect`, the digest script's `--wait`, which the agent runs with no cap; `key-renew.mjs`
  runs in the background at every start with a 30 s timeout, since a renewal cut after the account
  system took it leaves the key file on the replaced secret, and on Antigravity, which has no
  background hook, under 5 s, starting the same renewal in a process of its own; and `pair.mjs` runs
  on the prompt `/pc pair` with a 60 s timeout, since a pairing's claim waits up to 30 s. Every
  other prompt leaves `digest.mjs` and `pair.mjs` before their modules load. Claude Code cuts every
  SessionEnd hook at 1.5 seconds, whatever its `timeout`, and prints the cut as a failure, so an end
  hook's calls stop by `SESSION_END_BUDGET_MS`, and it keeps what it must deliver on the machine
  before it calls (`pending-release/`, `pending-end/`), for a session start to send.
- **A hook never waits out an outage; a script does.** The hooks' `call` tries once while another
  call's outage mark stands. A script's `request` waits until the outage's first failure, which the
  mark holds for every process, plus its window: 90 s run alone, 3 s under a hook. Both send a 502,
  503, or 504 again by its error's fields: `next` `retry`, for a read or a write whose `applied` is
  `none`, and `wait` or `mend` never; an answer without them goes by `lib/http.mjs`'s lists of
  codes. A 500 is final whatever it says: a route that fails every time would hold a script for the
  whole window.
- **A bulk pass leaves the account's live reserve to live work.** Before a script starts a run of
  many reads or writes, it reads `GET /system/status`'s `allowance` (`lib/allowance.mjs`), and stops
  with what is left when a bucket's `available` is at or under `liveReserve` of its `capacity`: the
  sweep's driver at `begin` and at each `next`, ending with reason `allowance`, and `retire.mjs all`
  before its lease. The server sets the share; a script holds no copy of it. A skill that runs such
  a pass through the tools says the same with `status`.
- **A git that does not answer never reads as "none".** The folder answers first where it can: no
  `.git` above a folder means no checkout, a `.git` folder names the project, and a config with no
  origin URL and no include means no remote. `checkout.mjs`'s `git` takes an exit status as git's
  answer, except where the config names an origin, which makes any failure of `get-url` a failure; a
  failure gets one more run with twice the time, by the caller's deadline, and then a throw. A hook
  then fails open; `lease-claim.mjs` alone says so, since the session holds no lease until a later
  hook reads git, and `brief.mjs` keeps the account's lines without the project's. A script stops
  and says what git did. `drift.mjs`'s `gitIn` takes an exit status the same way, except from a
  command that always answers, and runs once within its cap; one failed git read fails the whole
  snapshot, so no report shows and no baseline is written.
- **A service outside the machine that does not answer is said, and its last record kept.** npm's
  registry, like GitHub, is down at times: `drift.mjs` then compares no npm versions, the baseline
  keeps the versions it recorded, and a line says the latest could not be read and what was
  recorded. Only a 404 means a package has no versions. The baseline's write reads the stored note
  only then, and a read that fails stops the write, so an outage never erases the record.
- **Lines a session reads start with `[pc]`.** No shipped text names the product's earlier name, a
  machine, or an internal decision; `tests/test-checkout.mjs` checks the shipped files and the
  documents.
- **A project comes from the server, through `lib/project.mjs` alone.** `identityOf`
  (`checkout.mjs`) says what a checkout is found by: the first line of `.program-clerk/project`, the
  address of its origin, or its folder's name. `findProject` asks `GET /projects/find` at a
  session's start and for a script a person runs, and keeps the answer on the machine, which a start
  begins with while it asks, and a session's end goes by. Out of reach with nothing kept, there is
  no project, and the folder's name never stands in: it could write to another one. The address is
  recorded before a first write (`recordProject`), and never while the project is undecided: another
  repository holds the shorter name, and only the person says whether this is the same project. The
  docs' page for other agents gives an agent without the plugin the same steps
  (`docs.programclerk.dev/setup/other-agents/`, from `apodictum/web`), so a change is made in both.
  Those docs also link this README's Install section
  (`https://github.com/apodictum/program-clerk#install`) and its raw copy on `main`
  (`https://raw.githubusercontent.com/apodictum/program-clerk/main/README.md`), whose agents follow
  the `### In <agent>` subsections, and no test of either repository sees the link: renaming that
  heading, the subsections' form, or the file, or moving the default branch, moves apodictum-web's
  links first, by a queue item there or a handoff to `repo:github.com/apodictum/web`.
- **An address has one form, and every side computes it alike:** `addressOf` here, the server's
  `src/records/project-identity.ts`, and claude-config's lease gate for shell commands, which keys a
  lease by it. A change is made in each, and their tests' lists of forms hold it.
- **The lease key's form follows the mode, and both sides must compute the same one.** The mode is
  `leases` in the account's `_admin/settings.md`, which only an admin writes, and no other note's
  value counts, since any member's key can write those. Repository mode: `repo:<remote>`; checkout
  mode: `repo:<remote>@<host>:<path>`; no remote: `repo:<host>:<path>`. `<remote>` is `addressOf`
  over `git remote get-url origin`, `<host>` is the short host name, `<path>` is the checkout's real
  path with forward slashes. The handoff address is `repo:<remote>` in both modes. In repository
  mode a linked worktree is outside the lease (`outsideLease`): no hook claims it, and the gate lets
  its edits through. A queue item's lease is `item:<project>/<item file>` (`itemResource`):
  `queue.mjs take` claims it for the session, which keeps it in a file beside its record;
  `after-tool.mjs` renews it with the checkout's, and `release`, `archive`, and `lease-release.mjs`
  let it go. Nothing stops an agent that takes no item, as with a checkout.
- **Every call sends `User-Agent: program-clerk-plugin/<version>`**, the version read from
  `.claude-plugin/plugin.json`, or in the Agent Plugins package from its own `plugin.json`: bump
  every manifest's version with a release (`tests/test-harness.mjs` holds them equal), and the
  server counts calls by it. A hook of another harness than Claude Code names it after the version,
  `program-clerk-plugin/<version> (antigravity)`, since the server's update notice gives Claude
  Code's command to the plain form alone.
- **A session's lease lives as long as its harness says,** by its adapter's `lease` (`harness.mjs`).
  A harness with a session-end event releases it then, so a claim takes the server's default (a
  `copilot -p` run ends its session, and releases, after each prompt); one without, such as
  Antigravity, sends `ttlSeconds: 1200` with its claims and renewals, renewed every 5 minutes. A
  renewal without `ttlSeconds` resets the lease to the default.
- **A link to the account's pages names the app `GET /system/app` answers with** (`appOf`), read
  only where a line needs the link; any other answer leaves the page named with no link, never an
  address guessed from the API's. The route takes no key, so a refused key's line still links.
- **Every folder the plugin keeps on the machine has a bound.** A folder that gains a file a
  session, a key, or a handoff is pruned by age with `pruneOlder`, where it is written or at session
  start. A session's own files (its record, the queue items it took, its claim tokens, the lease
  cache, the mode each earlier key read, and the key files an earlier version kept per session) last
  `SESSION_FILES_KEPT_MS`, cleared by `lease-claim.mjs`, since Antigravity runs no session end and a
  crash runs none; a renewal starts its token's age again, and the current key's mode stays however
  old, since it answers when the setting can't be read. Working files (marks, notices, a sweep's
  folder, fetched patches, a prepared `/pickup`) each keep their own shorter age. `pending-release/`
  is drained, not aged: each session start finishes what a session end left. `pending-end/`, the end
  lines the server has not taken, is drained by `session-mark.mjs` and aged with a session's own
  files, since a line kept under a key since replaced has no start left to send it. `renewing/`, the
  next secrets waiting to be sent, is emptied at each renewal that lands. `pairing.json`, a
  pairing's verifier, is one file that each pairing replaces and its claim removes. Never prune the
  state folder's root by age: the person's own `key` lives there, and never prune `forges/`, one
  token a host the person saved, which grows only by their `forge.mjs token set`.
- **Split text on `/\r?\n/`**, never on `'\n'`: the tests run on Windows.
- **The key lives in the person's key file, and never enters the agent's environment.** The person
  saves it once with `scripts/key.mjs set` in a terminal of their own, or pairs the machine with
  `scripts/key.mjs pair`, at the state folder's `key`, mode 600 (`saveKey`); the agent names the
  command and never runs either. `connectionOf` reads the file first and `PROGRAM_CLERK_KEY` after
  it. Claude Code's MCP tools read the same file through `.mcp.json`'s `headersHelper`,
  `scripts/mcp-headers.mjs`, which prints `{}` with no file, so the tools fall to Claude Code's own
  sign-in; OpenCode 1's, grok's, and the Agent Plugins package's read it through the bridge, at each
  message: grok runs no `headersHelper`, and the account system admits no client document of its, so
  the person adds the bridge once with `grok mcp add`, by the launcher `session-mark.mjs` keeps in
  the state folder (`lib/bridge-launcher.mjs`), a path that stays put across the plugin's updates,
  its `--toolset` asking for `core` and the skills' tools. Every place that starts the bridge passes
  `--harness=` too, so its calls name their harness to the server's count, as the hooks' do. Each
  reads the file at its next call, so a new key needs no restart: the tools take it on the refused
  call that ends the old one. The plugin has no key option, and nothing is exported, so a command
  the agent runs carries neither the key nor its path. `lease-claim.mjs` prunes, by age, the
  per-session key files an earlier version wrote under the state folder's `keys/`.
- **A private repository is collected only when an admin opts it in.** Its threads reach every
  member, so `/pickup` reads one only when `projects/<project>/_admin/settings.md` lists its address
  under `private_repositories` (`optedInOf`, `lib/digest-run.mjs`). Only an admin writes a note
  under `_admin`, and an agent proposes it whole with `propose_rule`, its summary in its
  frontmatter, since no agent can add one after the accept. A tracker entry, or a setting in any
  other note, opens nothing, since any member's key or agent can write those. A failed read of the
  note is said, and opens nothing.
- **A forge's token is the person's, and goes only to the address saved with it.** For a forge whose
  own CLI reads no API (Forgejo), the person saves a token with `scripts/forge.mjs token set <host>`
  in a terminal of their own, in the state folder's `forges/<host>.json`, mode 600, with the
  instance's address (`lib/forge-tokens.mjs`); the agent names the command and never runs `set`.
  `lib/forgejo.mjs` sends the token only to that address: it follows no redirect, and a next page's
  link elsewhere ends the walk. No line the script or the digest prints holds a token.
- **A key renews itself, and a renewal never sends two next secrets for one key.** `key-renew.mjs`
  renews a key from the key file on a harness whose tools hold no copy of the key (`renewsKey`:
  Claude Code's read the key file, Antigravity's sign in with OAuth), never one from
  `PROGRAM_CLERK_KEY`, at its first start on the machine and weekly after (`lib/renew.mjs`). The
  account system recalls a key whose replaced secret comes with another next one, so the next secret
  is saved before it is sent, in `renewing/` under the key's hash, created whole by a link, and
  every session holding that key sends the one saved; a session re-reads the key file before sending
  and sends nothing once it moved on. A dead key's renewal spends the address's tries, so only a key
  whose check passed is renewed, or a refused one whose next secret waits. `computerOf` is a
  contract with every key already renewed: never change it. Per-key files are named by the key's id
  (`connectionTag`), so a renewal strands none. No test renews a real key.
- **A pairing's claim is sent once.** Its first try uses the code up and may have made the key, so
  `lib/pair.mjs` sends it with one `fetch`, never through `call`, which sends a write again on a 503
  that says it applied nothing. The Keys page hands the code to `127.0.0.1` only with the pairing's
  `state`, and the claim proves the code with the verifier of the address's challenge. The new key
  is saved before the old one is recalled, and the old one is recalled only when this machine
  renewed it (`renewedHere`): a key never renewed here may be another machine's too.
- **`/pc pair`'s listener and Antigravity's renewal outlive their hooks.** On Antigravity, which has
  no background hook (`backgroundHooks`), `key-renew.mjs` starts itself again detached with
  `--detached`, no output kept, and ends with the renewal's 25 s budget. For the listener, Claude
  Code shows a hook's output only once it ends, so `hooks/pair.mjs` ends at once with the address,
  and leaves `scripts/pair-listener.mjs` running in a process of its own for the browser's
  hand-over. Its output goes to the hook alone, for its port, so Claude Code waits on none of it. It
  ends at the hand-over, within a second of its pairing being replaced or finished, or after
  `PAIRING_WAIT_MS`. The person's typing runs `/pc pair`, and the agent never does.
- **A script learns its session from `sessionOf` (`common.mjs`),** which reads the variable each
  harness gives the agent's shell, the one whose value its hooks see as the session's id, so a
  script and the hooks compute one holder; `opencode.mjs` sets OpenCode 1's. A harness's port adds
  its variable there. A holder names a session by `sessionTagOf`, whose comment says how an id is
  cut where its first eight characters would name two sessions alike, such as OpenCode's `ses_`
  prefix and a UUID v7's time, as Codex's ids are. Devin gives the agent's shell no session id, so a
  script there runs as a person's at a terminal: an item `queue.mjs take` claims is held in the
  person's name, and lapses where a session's would be released.
- **Goose runs `hooks/hooks.json` at the repository's root,** each command
  `node "${PLUGIN_ROOT}/plugins/program-clerk/scripts/hooks/<name>.mjs" --harness=goose` through
  `sh -c`, with an explicit `timeout`; its manifest's version is held equal to the others. No hook's
  output reaches Goose's model: the `goose` adapter answers a start as `{"banner": …}`, which the
  person sees, and prints nothing for any other event, since a `PreToolUse` hook's stdout is its
  decision. A client-opened `SessionStart` names no folder, so the lease comes with the first tool
  call. A refusal is Claude Code's, and `SessionEnd` releases the lease.
- **The rules above the project: the person's in every folder, the team's in its repositories
  alone.** The notes (`_rules/`) come from `GET /rules/me` and `GET /rules/team`, through
  `account-rules.mjs --whose=me` and `--whose=team`, a hook each, since Claude Code caps each hook's
  output. The team's go only to a checkout whose address, or its owner's, is under
  `team_repositories` in the account's `_admin/settings.md` (`teamRulesFor`, which the digest uses
  too). "A project the account has" would not do: opening a session in a repository records it. So
  the team's rules are never a file in Claude Code, whose rules folder every project loads; the
  person's are (`rulesFolder`), written only when the text changed, and then told short too, since
  Claude Code before 2.1.345 reads a file its start hook wrote only from the next session. The rest
  is the hook's answer, whole within the adapter's `contextMax` and short past it, or with none.
  Codex's handlers carry `additionalContextLimit: 0`, so the hook holds the text itself. A server
  out of reach leaves the file as it was, a note that is gone removes it, and so does
  `key.mjs remove`. A test's hook writes under the test's own `CLAUDE_CONFIG_DIR` (`hookEnv`), never
  the tester's.
- **`/pickup` gives the rules where the start's lines reached no model.** `rules.mjs`, and
  `account-rules.mjs` for the rules above the project, leaves a mark beside the session's record
  (`markRulesGiven`, `lib/lease.mjs`) when its harness's `startReachesModel` holds, every adapter
  but Goose's; the digest reads the rules into a section of their own after its title for a session
  with no mark, and for a project `/pickup` names. Codex runs no hook until the person trusts the
  plugin's hooks, and says nothing, so `session-mark.mjs` leaves a mark before anything can fail
  (`markStarted`), and the digest of a Codex session with none says that Codex ran none of the
  hooks, and how to trust them.
- **claude-config reads some of the plugin's files from the installed copy:** its scripts import
  modules of `scripts/lib/` and run `scripts/sweep/enrich.mjs`, and `tests/test-claude-config.mjs`
  pins each file, export, and command line they take. Change one of those together with
  claude-config's readers and its own test of these files, before the release that carries it.

## Code style

- Prettier, as `.prettierrc` sets it, such as the 100-character line and single quotes.
- ES modules, `.mjs`. No comments that narrate the code; a comment is a short note of why.

## Layout

- `.claude-plugin/marketplace.json`: the marketplace. `.goose-plugin/plugin.json` and
  `hooks/hooks.json`: Goose's manifest and hooks for the repository as its plugin.
- `agent-plugins/program-clerk/`: the Agent Plugins package, its `plugin.json`, `hooks.json`,
  `mcp.json` (the bridge as a stdio server), and Copilot CLI's `com.github.copilot/hooks/hooks.json`
  written by hand, and its `scripts/` and `skills/` made by `copy-packages.mjs`.
  `.github/plugin/marketplace.json`: Copilot CLI's marketplace, naming the package.
- `devin/program-clerk/`: Devin's package, its `.devin-plugin/plugin.json` and `hooks.json` written
  by hand, and its `scripts/` and `skills/` made by `copy-packages.mjs`.
- `plugins/program-clerk/`: the plugin. `skills/` holds one folder per skill; `scripts/hooks/` holds
  one file per hook; `opencode.mjs` is OpenCode's entry, its logic in `scripts/lib/opencode.mjs`;
  `scripts/digest.mjs` is `/pickup`'s script, `scripts/wrap.mjs` `/wrap`'s writes (the data model's
  marks, the log, its line, the baseline; the model itself in
  `skills/wrap/references/data-model.md`), `scripts/queue.mjs` the `queue` skill's commands,
  `scripts/handoff.mjs` the `handoff` skill's (who a session is to a checkout, and a handoff's patch
  moved to and from the server, in `lib/handoff-cli.mjs`), `scripts/key.mjs` the person's own key
  (`set`, `show`, `remove`, and `pair`, in `lib/key-cli.mjs`), `scripts/forge.mjs` the person's
  forge tokens (`token set`, `show`, and `remove`, in `lib/forge-cli.mjs`, kept by
  `lib/forge-tokens.mjs`), `scripts/pair-listener.mjs` the listener `/pc pair` leaves running,
  `scripts/mcp-bridge.mjs` the MCP server of a harness whose tools reach the account through it,
  such as grok's and the Agent Plugins package's (`lib/mcp-bridge.mjs`, its address from
  `lib/skill-tools.mjs`, grok's through the launcher `lib/bridge-launcher.mjs` writes), and
  `scripts/check.mjs` and `scripts/lint.mjs` `/pc check`'s and `/pc lint`'s (logic in
  `lib/check.mjs` and `lib/hygiene.mjs`), and `scripts/key-scan.mjs` `/pc trackers`'s scan of the
  checkout's issue keys (`lib/key-scan.mjs`, git alone); `scripts/lib/` holds what they share:
  `common.mjs` (settings, paths, the holder id, and a hook's payload and answers), `harness.mjs`
  (one adapter a harness, named by the hooks file's `--harness=`, Claude Code's by default, and
  grok's where `GROK_HOOK_EVENT` is in a hook's environment and the hooks file names none: the
  payload in the shape the hooks read, the tools that edit, the lease's life, the person's steps for
  a key and for the MCP tools' sign-in, and the context and refusal in the harness's form),
  `http.mjs` (a hook's `call` and a script's `request`, with their retries), `allowance.mjs` (the
  account's allowance, and the buckets a bulk pass leaves to live work), `renew.mjs` (the key's
  renewal), `pair.mjs` (a machine paired through the Keys page), `checkout.mjs` (a checkout's top,
  remote, keys, identity, and the mark of its state that tells the session record whether a session
  changed it), `end-line.mjs` (the session record's end line, kept on the machine until the server
  has it), `lease.mjs` (the mode, tokens, claims, releases, and the lines), `project.mjs` (the
  checkout's project: found, kept, and recorded), `brief.mjs` (the session-start lines),
  `models.mjs` (a project's models, and the review of its rules a newer one files), `notices.mjs`,
  `transcript.mjs`, and `/pickup`'s: `digest-run.mjs` (what it gathers and does), `digest.mjs` (its
  text), `style.mjs`, `queue.mjs` (the project's queue and trackers), `drift.mjs` (a checkout
  against its baseline, and the baseline's write), `github.mjs` (a repository collected from GitHub,
  and the digest's, runs', and baseline's shapes every forge shares, a baseline at
  `data/<kind>.json`), `gitlab.mjs` (a project collected from GitLab through `glab`, in GitHub's
  snapshot shape, a merge request keyed `!<n>` beside an issue's `<n>`), `forgejo.mjs` (a repository
  collected from Forgejo with `fetch` and the person's saved token, or from Gitea 28 and later
  through `gt`, in the same shape, both flavors sharing one collector and its paged reader),
  `forges/` (one module a forge, behind the interface `index.mjs` defines, each naming the hosts it
  reads, such as GitHub's github.com, GitHub Enterprise Cloud on `*.ghe.com`, and Enterprise Server;
  `remote.mjs` reads a remote's host and whole path, and `index.mjs`'s `placeRemote` finds the forge
  by the address, else by a tracker's `host`, else by the person's saved Forgejo token or `gh`,
  `glab`, or `gt` login, every CLI call naming its host), and the scripts' logic: `wrap.mjs`,
  `queue-cli.mjs`, `retire.mjs` (the data model's retirement: a project's plan and its mechanical
  steps), and `/sweep`'s `sweep.mjs` (the driver), `triage.mjs` with `triage-view.mjs` (the review
  passes' harness), `tag-distance.mjs`, `enrich.mjs` with `worksheet-view.mjs` (the summaries'
  harness), `folder-pieces.mjs` (a split note's pieces written since a time), `compact.mjs` (a
  folder's compaction), `sweep-files.mjs` (the session's working folder), and `usage.mjs` (the
  tokens a sweep cost, from Claude Code's transcripts). A script under `scripts/` or
  `scripts/sweep/` is a thin entry that imports its logic from `lib/` and calls it, with no
  `import.meta.main` guard, which Node 22 lacks before 22.18. `agents/` holds `/sweep`'s agents:
  `sweep-lead.md`, which runs the skill in a context of its own (`context: fork`) and starts the
  others, `sweep.md` for the passes a script drives, and `sweep-tools.md`, with the few MCP tools
  the reports pass and the note splits and trims call. An agent's `tools` are named one by one,
  never by a wildcard: every schema is read again at each of its calls.
- `tests/`: tape-six tests. `helpers.mjs` runs a hook as Claude Code does and serves a fake API that
  keeps leases by the server's rules. `tests/containers/` holds the container tests' images (a fresh
  Ubuntu with Node, git, and `gh`, then one per harness) and their scripts; `npm test` doesn't run
  them, and they hold no key and no host name.

## Commands

- `npm test`: every test file.
- `npm run lint` / `npm run lint:fix`: Prettier.
- `npm run packages`: the Agent Plugins package's and Devin's copies of the plugin's scripts and
  skills.
- `claude plugin validate .` and `claude plugin validate plugins/program-clerk`: the manifests.
- `tests/containers/build.sh`: the test images. `tests/containers/smoke.sh [<commit>]`: the plugin
  installed from a commit in a fresh container, and a Claude Code session with no sign-in against a
  stand-in API, which prints the requests the hooks made, then a second session with no key, which
  prints its `[pc]` line. `tests/containers/signed.sh [<commit>]`: signed-in sessions on the
  stand-in, which show the edit gate allow the session's own edit, refuse one while another holder
  has the lease, and fail open with the API unreachable; it signs in with the token in
  `~/.config/program-clerk-test/claude-token`. `tests/containers/account.sh [<commit>]`: a signed-in
  session against the real server in the throwaway project `pc-test-sandbox`, its key saved from
  `~/.config/program-clerk-test/key` through stdin with `key.mjs set` and kept out of the session's
  environment; it leaves a session record under that project, which the run's checker deletes.
  `tests/containers/wrap.sh [--stand-in] [<commit>]`: `/pickup`, a small piece of work with `/wrap`,
  and `/pickup` again, each session given only the tools its skill needs; on the real server it
  leaves the wrap's log, its line, the baseline note, and the session records under
  `pc-test-sandbox`, and `--stand-in` runs it on the stand-in API with a made-up key, the stand-in
  keeping the wrap's writes for the second `/pickup` to read (`tests/containers/stand-in.mjs`, which
  `tests/test-stand-in.mjs` runs the plugin's scripts against), and checks that commands outside the
  wrap's rules are refused. `tests/containers/tools.sh [<commit>]`: the MCP tools on a stand-in MCP
  server in the container, a session calling a tool twice while the key is renewed between the
  calls, which shows whether a key saved mid-session reaches the tools through Claude Code's retry
  after a refused call. `tests/containers/pair.sh [<commit>]`: `/pc pair` in sessions on the
  stand-in, the first with a display and a stand-in browser, whose listener takes the Keys page's
  hand-over after the session has ended, then one over SSH that shows the address and one that
  finishes the pairing with the code typed back. `tests/containers/agy.sh [<commit>]`: `signed.sh`'s
  sessions in Antigravity's CLI, the plugin installed without `mcp_config.json`, since a headless
  run can't sign in to its MCP server, then one whose made-up key renews in a process that outlives
  the session, the container given a made-up machine ID for it.
  `tests/containers/agy-account.sh [<commit>]`: an Antigravity session against the real server in
  `pc-test-sandbox`, the hooks' key saved from `~/.config/program-clerk-test/key` with
  `scripts/key.mjs set`; it releases its lease at the end. The stages on the real server stop before
  saving the key when the container has a machine ID (`refuseRenewal`), since a session there would
  renew the test key and the next secret would go with the container; the images have none.
  `tests/containers/agy-skills.sh [<commit>]`: `/pickup` and the queue skill's list in Antigravity
  on the stand-in, the skills' scripts run by `node` from the path the skill names; `node` runs any
  code, so the agent under test has a shell there, and the stage lifts Docker's seccomp filter for
  `agy`'s command sandbox: keep it on the stand-in. Antigravity's stages run as the Google sign-in
  in the Docker volume `pc-test-agy-home`, made once with an interactive `agy` in the image, read
  none of its files themselves, and take the plugin out of it when they end.
  `tests/containers/grok.sh [<commit>]`: a headless session of Grok Build's `grok` on the stand-in,
  the plugin installed by Claude Code, which `grok` loads, and a recording hook in Claude Code's
  user settings (`dump-hook.mjs`), which answers in each form a harness may read as context; the
  session creates a file and edits it, then quotes every `[pc]` line it was given, and the stage
  prints the reply, the file, the requests the plugin's hooks made, each hook's payload, and the
  requests a stand-in MCP endpoint got, which the plugin's `.mcp.json` names, with the key saved in
  the key file, which show whether `grok` runs the plugin's `headersHelper`, and deletes its
  session. It runs as the Grok sign-in in the Docker volume `pc-test-grok-home`, `grok`'s home,
  where each run installs the latest `grok`; the image `pc-test-grok` only makes that folder.
  `tests/containers/opencode.sh [<commit>]`: in `pc-test-base`, once for OpenCode 1 and once for
  OpenCode 2, the latest release of that version, fetched on the host into
  `~/.cache/program-clerk/opencode/` (one release a version) and mounted read-only, the plugin added
  from a Git spec of the commit as a person adds it from GitHub, and headless sessions on the
  stand-in with a model on OpenRouter (`MODEL`, DeepSeek's flash by default): the first creates a
  file and edits it, then quotes every `[pc]` line it was given and names the Program Clerk skills
  it can load; the second tries the edit while another holder has the lease. It prints each
  session's output, the file, the requests the plugin's hooks made, `opencode mcp list`, the
  requests a stand-in MCP endpoint got, which the plugin's `.mcp.json` names in the container, and
  the glue's record. Both sessions use one stand-in, since OpenCode 2's shared service keeps the
  first session's address. The OpenRouter key is read from `OPENROUTER_API_KEY` in `~/.env`, written
  into OpenCode's configuration in the container, kept out of the sessions' environment, and masked
  in what it prints. `tests/containers/goose.sh [<commit>]`: in `pc-test-base`, the newest Goose
  release that carries the CLI for the host, fetched on the host into
  `~/.cache/program-clerk/goose/` (resumed when stopped, one release kept) and mounted read-only,
  the plugin installed with `goose plugin install` from a Git clone of the commit, a recording
  plugin beside it whose hooks keep each payload and print a banner, and headless `goose run`
  sessions on the stand-in with DeepSeek's flash model on OpenRouter: the first writes and edits a
  file, prints `AGENT_SESSION_ID`, and quotes its `[pc]` lines and skills; the second tries the edit
  while another holder has the lease. It prints each session's output, the requests, and each
  event's first payload; the key goes into Goose's secrets file, never a session's environment.
  `tests/containers/kiro.sh [<commit>]`: the latest `kiro-cli` signed in from the Docker volume
  `pc-test-kiro-home` (made once with `kiro-cli login --use-device-flow` in the image), the Agent
  Plugins package installed as a Power from the commit, its bridge on a stand-in MCP endpoint, a
  recording Power beside it that keeps each tool call's payload, and headless V3 sessions on the
  stand-in API: the first writes a file, edits it in place, prints `KIRO_SESSION_ID`, and quotes its
  `[pc]` lines; the second tries an edit and a write while another holder has the lease; the third
  tries an edit with a `node` on its `PATH` that exits 1. It prints each session's output, the
  files, the requests, each tool call's profile, and `kiro-cli whoami` around them; it spends three
  prompts of the account's credits, and `STAGE=node-fails` runs the third session alone, for one.
  `tests/containers/copilot.sh [<commit>]`: the latest Copilot CLI from npm, its sign-in read from
  the Docker volume `pc-test-copilot-home` (made once with `copilot login --device-code` in the
  image) and copied into a fresh `COPILOT_HOME` each run, the plugin installed from the commit by
  its marketplace as a person adds it, the package's bridge on a stand-in MCP endpoint, and headless
  sessions on the Auto model and the stand-in API: the first writes a file, edits it, prints
  `COPILOT_AGENT_SESSION_ID`, and quotes its `[pc]` lines; the second tries an edit and a new file
  while another holder has the lease; the third, run from Copilot's native binary, tries an edit
  with a `node` on its `PATH` that exits 1. It prints each session's output, the files, and the
  requests; it spends three prompts of the account's Copilot allowance, and `STAGE=node-fails` runs
  the third session alone, for one. The probe that read Copilot's hooks before the port is in git's
  history. `tests/containers/codex.sh [<commit>]`: the probe for Codex's port, the latest Codex CLI
  from npm, a recording plugin whose hooks keep each payload, and a `node` on the `PATH` that notes
  each start, so a handler whose `args` Codex dropped shows as a bare start. Its routes need no
  sign-in: each install's `codex exec` runs on a made-up API key, which fails at the model and
  spends nothing, and shows the hooks and skills Codex runs for this repository added as a
  marketplace, its hooks untrusted and then past the trust check, for the Agent Plugins package as
  shipped, and for the package under the Agent Plugins schema Codex reads. Its recorder spends one
  prompt of the ChatGPT account signed in on the Docker volume `pc-test-codex-home`, made once with
  `codex login --device-auth` in the image after device code sign-in is turned on in the account's
  security settings, and turned off again after: the recorder alone, in a session that creates a
  file, edits it, and creates one the recorder's `PreToolUse` handler fails on. Its port spends
  three: the plugin from this repository past the trust check, on the stand-in API, in a session
  that creates and edits a file, one that tries an edit and a new file while another holder has the
  lease, and one whose `node` fails, each session's transcript read for the `[pc]` lines the model
  was given. `STAGE=routes` runs the routes alone, and `STAGE=port` the routes and the port.
  `tests/containers/devin.sh [<commit>]`: the probe for Devin's port, the latest Devin CLI signed in
  from the Docker volume `pc-test-devin-home`, which keeps its installs too; with no sign-in there,
  the script installs the CLI onto the volume and prints the command that signs it in with a token
  pasted from any browser. Its check spends one prompt: whether the account runs `devin -p`. Its
  recorder spends one more: recording plugins whose hooks files differ in shape and place, and this
  plugin from the commit, each installed with `devin plugins install --local`, so none reaches the
  account's own plugins, then a session on the stand-in API that creates a file, edits it, creates
  two the recorders' `PreToolUse` handlers refuse, one by a JSON answer and one by exit 2, prints
  Devin's variables, and quotes its `[pc]` lines. Its port spends three: Devin's package installed
  from the commit, its bridge on the stand-in, in a session that creates and edits a file, one that
  tries an edit and a new file while another holder has the lease, and one whose `node` fails.
  `STAGE=check`, `STAGE=recorder`, or `STAGE=port` runs that one alone.
  `tests/containers/skills.sh [<commit>]`: how well an open-weight model follows the skills,
  `opencode.sh` and `goose.sh` with `STAGE=skills`: in each harness, sessions on the stand-in that
  keeps the wrap's writes (load the pickup skill; a small piece of work, then the wrap skill; the
  pickup skill again), each step judged by what reached the stand-in, costed from the OpenRouter
  key's usage, and timed; DeepSeek's pro model by default. Each run takes a commit (HEAD by
  default), or `--tree` for the working tree as git sees it, untracked files included;
  `tests/containers/lib.sh` holds what they share.

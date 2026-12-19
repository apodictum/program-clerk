# Sending a handoff

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder,
three levels above this file's folder, before you run a command or open a path that holds it.

For a repository another session holds, or one whose tree is dirty with someone else's work.

## 1. Work in a worktree

Make a linked worktree of the repository on a branch of its own, and do the work there:

```bash
git -C <repository> worktree add <a folder outside it> -b <topic>
```

Commit there, and run the repository's checks there. The gate lets a linked worktree's edits
through.

## 2. File it

Call `handoff_create` with:

- `idempotencyKey`: one you can make again, such as `<project>-<topic>-<short sha>`. A failed create
  is ambiguous, and the same key returns the first handoff (`status: "existing"`) instead of filing
  two.
- `project` and `to`: the target's `project` and `to`, as `who` printed them for its checkout.
- `kind`: `apply-patch` for a change to apply, `review-branch` for a branch to read, `run-check` for
  a check to run, or `answer-question`.
- `ref`: `{type: "branch", value: <branch>}`, `{type: "worktree", value: <path>}`, or
  `{type: "url", value: <a pull or merge request>}`; leave it out for a question. Attaching the
  patch sets it to the server's own copy.
- `from`: `{host, session, repo}`, your host, your session prefix, and your project's `repo` from
  `who`. With `repo`, a returned handoff shows in your project's next `/pickup`.
- `body`: what to do and why, the worktree's path and branch (the attachment replaces `ref`), the
  checks you ran, and a `Ring back: <your session name>` line when you will ring (§ Ring the
  holder). Name no command that applies the work or removes your worktree or branch: the owner
  follows `references/receive.md`, and steps of your own can contradict it.
- `touches`: `[{kind, key, operation}]`, every file or symbol the work changes, `kind` one of
  `file`, `symbol`, `schema`, `config`, or `api`, and `operation` one of `add`, `extend`, `modify`,
  `replace`, `remove`, or `rename`. The owner's inbox reports an overlap with another handoff only
  from this list.

## 3. Attach the patch, and record the checks

For anything the owner applies, attach the branch's commits as one patch:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" attach <id> --from <worktree> --base <the target's main branch>
```

The script checks that the server holds the same bytes. Past the server's 10 MB cap it refuses: name
a branch in `ref` instead. When the server refuses the patch for what looks like a secret, the
script prints what it found; tell the person, and send it again only on their word, through
`handoff_put_artifact` with `allowSecret`. A binary change or a bundle goes through
`handoff_put_artifact` with `ext: "bundle"` and base64 too.

Then record each check you ran there, with its exit status:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" verify <id> --from <worktree> --base <the target's main branch> --check "<the command>" --exit <its status>
```

The script names the commit and the patch itself, from the worktree's commits, so run it before you
commit more there. With a patch you attached by `--file`, give the same `--file` beside `--from`. A
pass recorded before the patch changed reads `stale`. For a handoff with no patch, call
`handoff_verify` with `check`, `sha` (the commit the check ran on), `exit`, and `by` (your holder
id).

## 4. Ring the holder

When your harness can message another running session, send every session that works in the target's
project one line: the handoff's id, its kind, the role, and your holder id. The `Ring back:` line in
the body is how the owner answers you. With no such session, or no way to message one, say in your
report that the handoff waits for a session there; its `/pickup` lists it. Record first, then ring.

In Claude Code, `ListAgents` names the sessions and `SendMessage` reaches them. `/pickup` names a
session after its project. When none has the project's name, `claude agents --json` gives each
session's `name` beside its folder, `cwd`: message those whose `cwd` is in the target's checkout.

In Claude Code, Remote Control carries the ring to the person's sessions on their other machines:
with `/remote-control` on in both sessions, `ListAgents` lists the other machine's sessions too, and
the same line reaches them, starting a turn in an idle one. It reaches only the person's own
account, never a teammate's session, and a line to a machine that is off arrives when it reconnects.

## 5. Wait, rework, discuss

- **Wait:** `handoff_get` and `handoff_events` show the status. Don't poll unless you are blocked;
  the outcome reaches your project's next `/pickup` either way.
- **Rework:** a `returned` handoff comes back with the owner's note. Fix it in the same worktree,
  then `handoff_resubmit` with the same id, and `touches` restated whole when it changed. Attach the
  new patch with the script. Never file a second handoff for the same work.
- **Discuss:** `handoff_note` adds a line to the record, until the handoff is `done` or `rejected`.
- **Clean up:** keep the worktree and its branch until the owner has applied the work; they are the
  backup. An owner on your host removes them. One on another host can't, so remove them yourself
  once the handoff is `done`, or when you drop a `returned` or `rejected` one.

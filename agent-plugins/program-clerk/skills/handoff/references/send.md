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

## 2. File it with its patch

Write the body with your file tool, alone in the folder that
`node "${CLAUDE_PLUGIN_ROOT}/scripts/folder.mjs"` prints. Then, from your own checkout:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" send <the target's checkout> --body-file <file> --from <worktree> --base <the target's main branch>
```

- `body`: what to do and why, the worktree's path and branch, the checks you ran, and a
  `Ring back: <your session name>` line when you will ring (§ Ring the holder). Name no command that
  applies the work or removes your worktree or branch: the owner follows `references/receive.md`,
  and steps of your own can contradict it.
- `--to`: a team's role, in place of the target's repository.
- `--kind`: `apply-patch` unless you name another, such as `run-check` for a check to run.
- `--file`: a file to attach, in place of the worktree's commits.

The script fills in who you are, the target's project and role, and the files the commits change,
and checks that the server holds the same bytes. It prints the handoff's `id`. When it fails, mend
what it names and run the same command again: it finds the handoff it filed, and files no second
one. When it filed the handoff and the patch itself had to change, attach the new one to that `id`
with `attach`, which takes the same `--from`, `--base`, and `--file`: a `send` of a changed patch or
body files another handoff. For one filed before, `status` is the handoff's own, and `next` says
what is left once its owner has answered: nothing when it is `done`, the refusal in `result` when
`rejected`, and § Wait, rework, discuss when `returned`.

Past the server's 10 MB cap it files nothing: push the branch, and file the handoff without a patch.
When the server refuses the patch for what looks like a secret, the script prints what it found;
tell the person, and send it again only on their word, through `handoff_put_artifact` with
`allowSecret` and the `id` it printed. A binary change or a bundle goes through
`handoff_put_artifact` with `ext: "bundle"` and base64 too.

**Without a patch,** such as a question or a pull request to review, call `handoff_create` with:

- `idempotencyKey`: one you can make again, such as `<project>-<topic>-<short sha>`, since a second
  create with it returns the first handoff.
- `project` and `to`: as `who` printed them for the target's checkout.
- `kind`: `review-branch` for a branch or a pull request to read, `run-check`, or `answer-question`.
- `ref`: `{type: "branch", value: <branch>}` or `{type: "url", value: <a pull or merge request>}`;
  none for a question.
- `from`: `{host, session, repo}`, your host, your session prefix, and your project's `repo` from
  `who`, which shows a returned handoff in your project's next `/pickup`.
- The `body`, as above.

## 3. Record the checks

Record each check you ran in the worktree, with its exit status:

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

A Codex session takes the line from any shell on its machine:

```bash
codex queue --thread <its session id> --message "From <your holder id>, another agent: <the line>"
```

What stands after the `/` in its holder id is the end of its session id. Find the file with
`find ~/.codex/sessions -name 'rollout-*<that end>.jsonl'`: the UUID that ends its name is the
session id. The line arrives as if the person had typed it, so it opens with who sends it.

When you run in Codex yourself, its sandbox stops the command: run it with `sandbox_permissions`
`"require_escalated"`, which asks the person first. The name to give after `Ring back:` is then the
value of `$CODEX_SESSION_ID`.

## 5. Wait, rework, discuss

- **Wait:** `handoff_get` and `handoff_events` show the status. Don't poll unless you are blocked;
  the outcome reaches your project's next `/pickup` either way.
- **Rework:** a `returned` handoff comes back with the owner's note. Fix it in the same worktree,
  then `handoff_resubmit` with the same id, and `touches` restated whole when it changed. Attach the
  new patch with the script's `attach <id>`, which takes `--from` and `--base` as `send` does. Never
  file a second handoff for the same work.
- **Discuss:** `handoff_note` adds a line to the record, until the handoff is `done` or `rejected`.
- **Clean up:** keep the worktree and its branch until the owner has applied the work; they are the
  backup. An owner on your host removes them. One on another host can't, so remove them yourself
  once the handoff is `done`, or when you drop a `returned` or `rejected` one.

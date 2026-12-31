# Receiving a handoff

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder,
three levels above this file's folder, before you run a command or open a path that holds it.

For the session that holds the repository's lease. The `/pickup` digest lists the handoffs waiting
under Open; between pickups, `handoff_list` with your project and `status: "open"` is the inbox.
When a session rings you about one, take it up before the work in hand goes on.

## 1. Claim it

Call `handoff_claim` with its `id` and your holder id, and keep the `claimToken` it returns. A claim
left alone for about half an hour reopens on its own.

## 2. Read before applying

Read the item's `overlaps` (other handoffs in flight on the same files or symbols) and each
verification's `stale` (a check that ran on an earlier patch) and `mismatch` (one that ran on
another file than the patch the handoff carried). Neither kind says anything of this patch. Then
fetch the patch to a file, out of your context:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" fetch <id>
```

It prints the file's path. A handoff with a `url` or `branch` ref and no patch is read where it
points.

## 3. Apply it, checked first

Check it first, then apply it the way the project takes a change: its rules
(`projects/<project>/feedback.md`) may name one, such as `git am`, which commits the patch with its
message and author. With no such rule, apply it unstaged:

```bash
git -C <your checkout> apply --check <the patch>
git -C <your checkout> apply <the patch>
```

`git apply` leaves the change unstaged beside any other work in the tree. When the plain form
refuses a patch whose base moved, `git apply --3way` merges it, but it stages what it applies, so
unstage it again with `git restore --staged <files>`. A change that loosens a check or a permission
waits for the person's word.

Run the repository's checks on the result, then record each one with its exit status, from your
checkout:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" verify <id> --file <the patch> --check "<the command>" --exit <its status>
```

`<the patch>` is the file you applied, and the script takes its checksum. On `mismatch: true`, it
isn't the patch that the handoff carries now: fetch that one, apply it in place of yours, and run
the checks again. For a handoff with no patch, call `handoff_verify` with `check`, `sha` (the commit
the check ran on), `exit`, and `by` (your holder id).

Keep the patch file until the change is recorded the way the project records changes (its rules say
who commits): resolving deletes the server's copy, and the submitter's branch may be gone.

## 4. Resolve it once

`handoff_resolve` with the `claimToken`:

- `done`: applied; `result` is an object, such as `{summary}`, with the `commit` once one records
  the change. A pull or merge request that you reviewed, its checks recorded, is `done` too when a
  person merges it: say in `result` what you found, and that the merge is left to them. Left
  claimed, the handoff reopens, and the next session reviews the same request again.
- `rejected`: it won't be taken; `result` says why, such as the failure of `git apply --check`.
- `returned`: it comes back for rework; `note` is required, since the critique is what makes the
  rework possible.

Then, when the submitter's worktree is on your host, remove it and its branch:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" remove <worktree>
```

It refuses one with changes in it, one that is locked, and one whose submodule holds commits no
remote has: the submitter may still be working there, so leave it, and say so in a `handoff_note`.
Never pass git `--force` for it, nor run `git submodule deinit` in it, which unregisters the
submodule in your own checkout too.

## 5. Ring back

When the body has a `Ring back: <name>` line and your harness can message that session, send it one
line: the id, the resolution, and the result's summary. A name that is a UUID is a Codex session's
id, which takes the line by the command in `references/send.md` § Ring the holder. A submitter that
is gone reads it at its next `/pickup`.

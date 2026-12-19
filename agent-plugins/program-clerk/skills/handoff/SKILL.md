---
name: handoff
description:
  Hands work in a repository to the session that holds its lease, and takes in the work others hand
  to this session's own checkout, through Program Clerk's handoffs. It files a handoff with its
  patch, rings the holder, waits, and reworks a returned one; it lists, applies, verifies, and
  resolves the ones that arrive, those for a role that a team gives its agents, such as a QA worker,
  included. Use when an edit is blocked because another session holds the checkout, when a session
  is subordinate or works in a repository it doesn't hold, or when you are asked to send, take,
  check, or apply a handoff, before you call a handoff tool.
user-invocable: false
metadata: {internal: 'true'}
---

# Handoffs

Where `${CLAUDE_PLUGIN_ROOT}` still shows as written below, replace it with the plugin's folder, two
levels above this file's folder, before you run a command or open a path that holds it. When that
folder has no `scripts/key.mjs`, the plugin isn't installed and this skill can't work: say so, and
that https://github.com/apodictum/program-clerk#install has the steps.

A handoff asks the session that holds a repository's lease to take a change, a check, or a question.
It is addressed to the repository's role, `repo:<remote>`, never to a session, so it waits for
whoever holds the lease next, a session that starts tomorrow included. Nobody resolves a handoff but
the session that claimed it.

## A team's own roles

A team can give its agents roles, such as a coder and a QA worker, and have one hand its work to the
other's, `role:qa`. The steps of both references hold, with two differences:

- **To send one,** `to` is the role as you were told it, and `project` is this checkout's own. No
  lease decides it, and the branch you are on is the worktree to attach from.
- **To take one,** call `handoff_list` with `project` and `status: "open"`, and pick those whose
  `to` is your role. Claim it, then fetch its patch with the script in
  [references/receive.md](references/receive.md) and apply that file. Never write a patch out from a
  tool's answer: your checks would be of your copy, not of the patch.

A refused edit always means a real, current lease of someone else's. The hooks gate no shell
command: hand off a change you would make with one, too.

## Who you are to a checkout

Read it once a burst; both sides of a lease and a handoff compute these alike:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/handoff.mjs" who <path to the checkout>
```

It prints your holder id (`<host>/<session prefix>`), the checkout's project, `repo` (its remote,
the `from.repo` of your handoffs), `to` (the role a handoff to it is addressed to), and `lease` (the
lease key in the account's mode, which a checkout-keyed account adds the host and path to). Use the
holder id it prints for every claim, or the gate blocks your own edits.

## Which path

Before editing a repository outside your own checkout, read its lease, `lease_list` with `resource`
set to the `lease` that `who` printed, and its tree, `git -C <path> status --porcelain`:

- **Unclaimed and clean** (no modified, staged, or untracked files that git doesn't ignore): take a
  side claim, `lease_claim` with `resource`, `holder`, and `attestation: "clean at <short sha>"`.
  Keep the `claimToken` it returns, edit the tree directly, run the repository's checks, then
  `lease_release` with the token, and tell the person the change is there to review. A session that
  starts in that checkout takes a side claim over at once, and the session end does not release it,
  since the hooks never saw its token: release it yourself.
- **Held by someone else:** don't race it. Name the holder to the person, and send the change as a
  handoff: [references/send.md](references/send.md).
- **Unclaimed but dirty:** someone's work in flight is there, so don't claim it. Send the change as
  a handoff, and say the tree was dirty. The one exception is your own earlier side-claimed burst:
  the dirty paths are exactly the files it touched, `git -C <path> diff --stat` matches what you
  left, and your sentences are in the diff. Then claim again, the attestation naming that burst.
- **Program Clerk unreachable:** assume it's held, and send a handoff once it answers.

After a long gap, or any error from Program Clerk, read the lease again before the next burst of
edits: `lease_list` with the same `resource` must still name your holder id. A lease lost is the
case it falls in now: send the work as a handoff, or claim again where the tree is still clean and
unclaimed.

Where a `[pc] lease:` line or a refusal says that the holder is another session on this machine at
work now, tell the person: once its turn ends, your next edit goes through. Send a handoff only for
work that can't wait.

A session that the start line or a later `[pc] lease:` line calls subordinate is in the second case
for its own checkout: read freely, and send every edit as a handoff. Taking a lease back is a
person's act, on the account's Agents page (`https://app.programclerk.dev/ui/agents`, or for a
server `PROGRAM_CLERK_URL` names, `/ui/agents` on the app its `GET /system/app` answers with); never
ask the server to release someone else's lease.

## The target's own way

Read the target project's rules (`projects/<project>/feedback.md`, with `read_section` or
`read_file`) before sending. When they say how the project takes changes, such as a pull request on
GitHub or a merge request on GitLab, follow them: push the worktree's branch, open the request with
`gh pr create` or `glab mr create`, and file the handoff with
`ref: {type: "url", value: <its address>}` and no patch. When a step is refused (a push the session
may not make), stop at the branch and tell the person what is left. When the rules say nothing, the
handoff carries the patch.

## Checking handoffs

Asked to check handoffs, or invoked with no other request, report both directions and what each item
needs next:

- **Arrived for this project:** `handoff_list` with `project` (the `project` that `who` printed) and
  `status: "open"`, then `"claimed"`. List by the project, never by `to`: a role goes stale when a
  repository moves. Each item's `overlaps` names other handoffs on the same files. To take one in,
  read [references/receive.md](references/receive.md).
- **Filed from this project:** `handoff_list` with `status: "returned"`, then `"open"` and
  `"claimed"`, keeping the items whose `from.repo` is this checkout's `repo`. A returned one waits
  for your rework (references/send.md § Rework); an open or claimed one waits on its owner.

A resolved handoff leaves the list; its record is the data file
`projects/<project>/data/handoffs/<id>.json`, which `data_read` reads.

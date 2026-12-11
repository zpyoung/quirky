# Plan worktrees from a group folder workspace

A group folder workspace can hold several projects, but opening it does not create Git worktrees. Add a **Plan worktrees…** action to its desktop menu. The action opens a review; it does not create checkouts or run scripts until the user confirms.

## Review

- List the Git projects belonging to this group and show their owning hosts. Folder projects, unavailable hosts, and ambiguous project registrations are visible but cannot be selected.
- Start with no projects selected. For each selection, show its workspace name, base branch, and setup choice using the existing single-workspace composer controls. Resolve defaults and inspect shared setup on that project's owner. Never read a local copy for a remote project.
- Keep setup off unless the user approves the exact commands for that project. If the owner cannot honor content-bound approval, that project can be created without setup. A changed command results in a created workspace with setup skipped and an invitation to review the new content there.

## Create and recover

Capture the reviewed project, host, branch, and setup approval per row. Before dispatch, revalidate that the project still belongs to the group and that its owner has not changed. Create serially through the existing host-qualified create operation. This keeps concurrent setup prompts out of the flow and avoids a new cross-host transaction.

Report each row as **Created**, **Failed**, **Not started**, or **Needs verification**. A definite failure stops the batch and leaves successful worktrees in place. A lost reply is **Needs verification**: look up that request on its original host; do not send another create or try the paired Mac. The user can retry definite failures and resume unstarted rows after review. Closing the report does not delete checkouts. No automatic rollback.

## Compatibility

Keep `folderWorkspace.create` a registration-only operation. Old desktop hosts keep working through the existing single-workspace composer; phones still create group folder workspaces without side effects and can open any resulting worktree. The plan does not need a new server-side bulk API or a new workspace kind. It is safe to hide the menu action without changing saved workspaces.

## Acceptance

- Choosing the action and canceling makes no create requests or setup runs.
- With projects on two hosts, each create goes to the host shown for its row, and approval for one project's script cannot enable another's.
- If the second create fails or loses its reply, the first remains usable, the third was never sent, and recovery never resends the first or the uncertain request.
- Changing an owner, group membership, or setup script while the review is open cannot apply the old approval to the changed row.

# Tech spec: turn preview (part 1 of 3)

Implements the turn preview from [logic.md](logic.md): SC-13 to SC-17, SC-20, SC-22 and SC-23, the Revert halves of SC-5 to SC-7 and SC-11, and the view-only half of SC-21. Extension saving is described with the [Pi-Bolt plugin](../../../../plugins/pi-bolt/README.md), and one-click Undo in [part 3](#part-3-one-click-undo) below.

## Shape

The host owns everything that touches files. It takes the snapshots, keeps them, works out each revert and writes it. Clients show the result and send one request, `agentSession.turnRevert`. All new logic goes in new modules, because the session host and params files are near the repo's line limit.

## Shared contract

`turn-changes` items gain one optional field. The host sets it only for `pi-bolt` chats, so clients need no agent check, and older clients ignore it.

```ts
type TurnChangesReview = {
  /** Why the turn can only be viewed; absent when it can be reverted. */
  viewOnly?: 'snapshot-late' | 'agent-started' | 'not-git' | 'snapshot-failed' | 'expired'
  /** A command ran, so changes may be missing from the list when viewOnly is 'not-git'. */
  commandRan: boolean
  /** Names of others known to be active during the turn. */
  otherWriters: { kind: 'chat' | 'terminal-agent' | 'editor-save'; name: string }[]
  /** Hunk ids and created files already reverted. */
  reverted: string[]
}
```

- **Hunk id:** the first 16 hex characters of SHA-256 over the path, old start, old lines and new lines. `src/shared/unified-patch-hunks.ts` parses a patch into hunks with ids, and both the host and the tab use it. The host recomputes ids from its own snapshots and never trusts line numbers from a client.
- **Request:** `{ envelope, turnId, targets: ({ kind: 'hunks', path, hunkIds: string[] } | { kind: 'delete-created', path } | { kind: 'restore-path', path })[] }`
- **Result:** `{ ok: true, files: FileOutcome[] } | { ok: false, reason: 'gone' | 'view-only' | 'busy' | 'write-failed', differs?: string[] }`. A client reads a reason it doesn't know as `unrecognized`.
- **FileOutcome:** `{ path, state: 'reverted' | 'left-alone', reason?: 'overlap' | 'unsaved-overlap' | 'window-silent' | 'combined-diff-unsaved' | 'changed-since' | 'path-taken' | 'unsupported', current?: string }`. `current` is the present text around an overlap, capped at 16 KiB.
- **Capability:** `agent-session.turn-revert.v1`. Clients show Review and Revert only when the host has it. Mobile doesn't get the method.

## Snapshots

- The host takes the start snapshot before it dispatches the user's message and waits up to five seconds. On a timeout it dispatches anyway and marks the turn `snapshot-late`. Turns Pi starts by itself are `agent-started`. A message sent into a running turn doesn't restart the snapshot.
- Other agents keep today's timing and pay no new wait.
- Start and end trees are kept with hidden refs under a new prefix next to the checkpoint refs, using the checkpoint Git helpers. Deleting the chat deletes them. The host notes a purge before it commits, so the next start finishes one that stopped partway and keeps the snapshots of a chat that's still there. A purged chat's notes to Pi go with them. Each chat keeps its latest 50 turns. The host marks an older turn's card `expired`, so it says the changes are no longer available and `turnRevert` answers `gone`. The mark keeps the card's place and the chat's activity time. A mark that couldn't be written is written when the chat next opens or keeps the snapshots of another turn.
- A folder inside a repository counts as Git. The snapshot covers that folder only, and paths stay relative to it.

## Applying a revert

1. Take the workspace restore fence that rewind uses, so no send starts in the middle. Refuse with `busy` while this chat has a running turn. Other writers don't block a revert. The tab names them instead.
2. Read each file's current bytes and collect unsaved text for it.
3. Build the wanted "after minus selected hunks" text from the snapshots, then merge it into the current text with `git merge-file -p`, using the turn's end version as the base. A conflict count above zero means `overlap`. An error is never treated as a conflict.
4. Do the same for unsaved text. If only the unsaved side conflicts, the outcome is `unsaved-overlap`, and neither version changes.
5. Re-read every file. If any changed since step 2, start again from step 2, at most three times, then report `changed-since`.
6. Write with a precondition on the bytes read, keeping the file's mode, line endings and final newline. On a failure, put back files already written if they still hold what we wrote, and list any that don't in `differs`.
7. Record the reverted ids on the journal item and queue the note to Pi.

Binary files, symbolic links, submodules and files over 5 MB are `unsupported` for hunks. They can still be viewed as changed. Every path is resolved inside the workspace, and a path that leaves it through a link is refused.

## Unsaved text

Clients already tell the host which workspaces have unsaved files. Before a revert, the host asks each client that reported unsaved files in a workspace whose real folder is, holds or sits inside this one, or can't be found, for its text for the paths involved. It waits three seconds. An unsaved combined diff in any such folder blocks every path. A client that doesn't answer, including an older one, makes every requested path `window-silent`, because the host can't tell which file it holds. A client holds autosave for those files until the host sends the result or ten seconds pass. It applies new unsaved text only if its buffer still holds the text it sent.

```ts
type UnsavedTextGateway = {
  collect(
    input: { workspaceId: string; paths: string[] },
    signal?: AbortSignal
  ): Promise<{
    texts: { clientId: string; path: string; text: string }[]
    silentPaths: string[]
    combinedDiffPaths: string[]
    release(
      updates: { clientId: string; path: string; expected: string; text: string }[],
      writes: {
        path: string
        before: FileVersionSignature | null
        after: FileVersionSignature | null
      }[]
    ): Promise<void>
  }>
}
```

## Note to Pi

A revert adds a visible status row to the chat. The host attaches its text to the user's next message, the way consult context is attached, and marks it delivered once the send is accepted. It survives a restart, and it never starts a turn.

## Tasks

| Task | Builds                                                                                   | Depends on |
| ---- | ---------------------------------------------------------------------------------------- | ---------- |
| U1   | Shared contract, capability, hunk parser, params                                         |            |
| U2   | Snapshot timing, retention, subfolders, the review field, the note seam in the send path | U1         |
| U3   | Unsaved text gateway: host side, client side and transport                               | U1         |
| U4   | Revert engine, `turnRevert` RPC, recording, note                                         | U1, U2, U3 |
| U5   | The diff tab and its open action                                                         | U1         |
| U6   | The Changes card for turns with the review field                                         | U5         |
| U7   | Phone card, view only                                                                    | U1         |
| U8   | A `pi-bolt` stub that edits files and an e2e spec for the approved screens               | U4, U6     |

Each new behavior gets a focused test beside its module. The full suite and the e2e spec run in CI.

## Fixed by the mock

U5, U6 and U7 follow [mock/mock.html](mock/mock.html) for layout and wording, with tokens from `docs/STYLEGUIDE.md`. Parts of the mock that need Undo stay out until part 3.

# Part 3: one-click Undo

SC-1 to SC-12, SC-18, SC-19, SC-21 and SC-23. The host code is in `src/main/native-chat/turn-review/undo/`.

- **Card.** `review.undo.files` names each file Pi's edit tools changed as `proven`, `unproven`, `undone` or
  `left-alone`, with a reason. Older clients drop the field. Undone files also join `review.reverted`, which an
  older client draws as reverted. A turn in a repository that changed only files git ignores gets an `edit-tools`
  card with those files.
- **Capability:** `agent-session.turn-undo.v1`. Without it, a client shows no Undo.
- **`agentSession.turnUndoPreview`** `{ sessionId, turnId, paths? }` answers with what would happen to each file,
  who else works in the workspace and a `previewId`. It is null when nothing can be undone. While the chat's agent
  works, both methods refuse with `busy`, and the cards on both clients disable Undo and say when it will be ready.
- **`agentSession.turnUndo`** `{ envelope, turnId, previewId }` does exactly that preview, or refuses with
  `changed`, `busy`, `gone`, `unavailable`, `too-slow`, `interrupted` or `write-failed` (with `differs`).
- **Merge.** The saved versions of each of Pi's edits are taken back newest first with the same three-way merge as a
  revert, on disk and in unsaved text. Every overlap is known before the first write.
- **Phone.** It has both methods, but not `turnRevert`, so "Changed during this turn" can only be viewed there.

[Recovery guarantees](../../../reference/recovery-guarantees.md#undoing-pis-edits) has the write order and what a
restart does.

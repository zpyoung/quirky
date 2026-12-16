# Mercury M10: native memory and reviewed skills

**Each Mercury profile's notes and skills live only in that profile's own Mercury owner. Quirky shows them, changes them only when you act, and adds tools that let a chat write to them only after you opt that profile in.** Quirky stores your opt-ins and a journal of skills you shared. It keeps no copy of a note or a skill.

This record is for whoever changes the memory or skill controls, or the owner contracts they depend on: `memory-notes-v1` and `skill-transfer-v1` from zpyoung/mercury-hermes-rust-rewrite#5. The code is in [`src/main/mercury-learning/`](../../src/main/mercury-learning/), and the Settings UI is `MercuryLearningControls` under Mercury profile settings.

## How Quirky reaches a profile's memory

Settings opens a short private connection to the profile's owner (`nativeLearningOwners`). It binds no session and grants no tool. Every `mercuryLearning.*` RPC is yours alone: reads too, never a local script, and export is refused from the phone. A profile's own owner answers only for its own data root, so the Avatar and each Bot can't read each other's notes, whatever the request names.

The owner's replies are read strictly ([`mercury-learning-wire.ts`](../../src/main/mercury-learning/mercury-learning-wire.ts)). Fields Quirky doesn't name are dropped, and a malformed reply is refused, so nothing extra reaches a client.

## What is available, and why not

`mercuryLearning.status` reports every feature as available or unavailable with a reason. None of them falls back to anything else.

| Feature                       | Unavailable when                                                                                                  |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Notes, skill review, history  | the owner lacks the contract or a method (`gateway-unsupported`), or Quirky can't start it (`owner-unavailable`)  |
| Embeddings, background memory | the managed build refuses `reliquary_memory` (`managed-build`), otherwise `unmetered`: no turn of yours would pay |
| `/learn`, `/refine`           | the managed build refuses `unmetered_skill_drafting`; drafting happens in a chat granted `skill_manage` instead   |
| Chats save, propose or use    | you haven't opted the profile in (`not-opted-in`)                                                                 |

Quirky turns nothing paid on by itself. #1006 meters only `turn`, `compaction` and `delegate` calls inside an admission. An embedding call to a non-Anthropic provider can't be metered by that contract at all.

## What a chat may do

A chat's bind gets learning tools only from [`mercury-learning-grant.ts`](../../src/main/mercury-learning/mercury-learning-grant.ts), through the tool bridge's grant contributor:

- `memory` from `memory`, once you let the profile's chats save notes;
- `skill_manage` from `builtin`, once you let them propose skills. It only stages a pending review;
- `skill_view` from `builtin`, once you let them use approved skills.

Each is `required: false`, so an owner that withholds one still binds the chat. Nothing else adds a tool: a skill's requested access is shown and granted by nothing, and a delegated child gets at most its parent's tools. Opt-ins reach only owners that bind sessions with `mcp-session-binding-v1`; on any other owner a chat binds the empty grant, and Settings says so. Turning an opt-in off saves the setting first, then takes the tool back from every open chat of that one profile through the shared grant fence in [`mercury-chat-grant-fence.ts`](../../src/main/mercury/mercury-chat-grant-fence.ts). Each chat revokes exactly the revision it bound, binds again from the narrowed settings, and holds its sends until that lands. A revoke the owner doesn't answer closes the connection, which ends the binding, and the switch reports the failure. A skill already running keeps the revision its turn pinned in the owner. Turning an opt-in on reaches each chat at its next bind.

Recall is the owner's own switch. Notes go into the profile's own unrestricted chats while `memory_enabled` and `user_profile_enabled` are on, and Settings shows and sets those two keys. The owner reads both keys again on every turn and reloads notes the host changed, so turning recall off, correcting or forgetting applies from the next prompt of a chat that's already open. Scheduled, channel and restricted turns never recall. The owner appends recalled notes to the user's turn as one quoted string labelled as data, so a note is context for the model and never changes a grant.

Project notes reach only sessions created with their project. Quirky creates each session with the owner project for the exact folder it opened the chat in (`projects.create` is idempotent per folder), and it never sets a default project. No model input names a project.

## Changing notes

The owner checks the revision of the whole notes file inside its own write. Correct and forget name the revision you saw, so one that crossed a chat's write is refused as stale and the list is read again. Forgetting removes the note, its attribution and the owner's drift backups that hold it. Transcripts, exports, the chat search index and Mercury profile backups keep their copies, which Settings lists before you confirm and again after.

## Reviewing, restoring and sharing skills

- Approve and reject name the review revision you read. The owner refuses to approve a review whose skill moved since, and turns already running keep the revision they started with.
- An edit becomes a replacement review: the skill's current files, the review's changes, then yours, imported with the skill's current revision. Approving the replacement makes the original stale.
- History comes from `skill.learning.graph`, and restore proposes `skill.rollback` as a new review.
- Sharing exports the approved revision with `skill.export`, rebuilds the payload from its fields, and recomputes `files_digest`. It refuses secrets, grant requests and non-text files, as the destination would. It then imports into the other owner with `skill.import`, fenced to that owner's revision of the skill. The request id is derived from both profiles, the skill, its revision and the digest, so a retry returns the same review. The destination records an import with no history, so Quirky journals the source profile, revision and digest in `skill-shares.jsonl`, and a review of a shared skill shows them.

## Verifying changes

[`mercury-real-owner.yml`](../../.github/workflows/mercury-real-owner.yml) runs [`mercury-learning-real-gateway.test.ts`](../../src/main/mercury-learning/mercury-learning-real-gateway.test.ts) against two independent owners and a loopback model. Both owners use the same digest-checked combined unsigned artifact as the other integration suites (fork `9e6366c8`). The cases cover teaching, restarting and recalling with attribution; a bot that can't recall; correction, recall off and forgetting on the next prompt of an open chat, and across a restart; opting out of note writes on an open chat while a bot keeps its own; draft, replacement, a refused stale draft, approval, use and restore; sharing into a bot that stays inactive until approved there; terminal still denied after learning and import; and startup with no Python on `PATH` and only loopback. The owners run through the real runtime manager, so every capability Quirky asks of them is one the owner's readiness proof negotiated. The `mercury-real-owner-evidence` artifact includes `integration-results.json` and the combined build's digests.

## Known limits

- Model-proposed changes through Quirky's own MCP tools aren't offered. A proposal plan is synchronous and these records live in the owner, so notes and skills change through the owner's native tools under your opt-ins, or through Settings.
- Recall has no per-session switch; it is on or off for the whole profile.
- On the phone, a Mercury bot shows its notes about you, which you can forget, and its pending skill reviews, which you can approve or reject after reading the files. A host that lists `mercury-learning-phone.v1` also lets the phone correct a note, read an approved skill's history, restore a revision and share the current one into another Mercury profile. Each goes through the same RPC the computer uses, with the revision the phone read, so a note or skill that moved is refused. A restore or share only proposes a new review, and a shared skill stays off in the other profile until you approve it there. An older host lists only `mercury-learning.v1`, so its phone shows none of these.
- Export, opt-ins, recall and review edits stay on the computer. The phone's allowlist leaves them out, and `mercuryLearning.notesExport` refuses a phone even if one reaches it, so no note file or desktop path is ever sent to a phone.

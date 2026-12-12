# Bots that shepherd PRs: PR events, owning-session access and editable souls

This spec decides what Quirky's bots (bots.v1) need so that the owner can run a PR Shepherd bot that keeps ready-for-review PRs from stalling. It is written for the owner, who signs it off, and for whoever builds it. It extends the approved [bots spec](../2026-12-08-bots-behind-the-avatar/logic.md); everything there still holds unless this spec says otherwise.

Quirky gains general capabilities that any bot can use. Shepherd is an ordinary bot whose rules live in its instructions.

## Status & amendments

**Status:** Approved (2026-12-10). Tech spec: authored 2026-12-10 ([tech.md](tech.md)); complexity gate fired because the work crosses main, shared and renderer and touches more than 3 files.

**Amendments:** none yet.

## Conceptual model

**Quirky provides capabilities and floors; a bot's instructions provide the policy.** Shepherd's numbers (10 minutes idle, 3 nudges, 30 minutes for a READY) are instructions you can tune. The limits no instruction may loosen are floors in Quirky's code.

This work adds four capabilities:

- **Pull requests channel.** A new bot channel beside Home, Avatar and Timers. A bot with it switched on wakes when one of your PRs changes state. You switch channels on and off in the bot's Settings.
- **Owning-session access.** A bot can find the agent session that owns a PR's worktree, see whether it is working, read its recent turns, and send it a labeled message.
- **Floors for that access.** Code-enforced limits on which sessions a bot may touch, when it may speak, how often, and how a merge is pinned.
- **Editable SOUL.md.** A bot's home folder already holds `SOUL.md`. An edit to it on disk becomes a pending change you apply or discard in Settings.

**Shepherd** is a bot created from the updated `pr-shepherd` template with the Pull requests channel on. It watches every open PR you authored, does nothing while a PR is a draft, and once a PR is ready for review it keeps the owning session moving until the PR is merged or handed to you.

**The owning session** of a PR is the most recently active agent session in the PR's worktree, chat or terminal. Bot sessions and avatar sessions never count. A PR whose worktree has no live agent session has no owner.

## Data flow

1. **A PR changes state.** For PRs on your local worktrees, Quirky's existing PR refresh notices within about 1 to 2 minutes, including while the Quirky window is hidden. Open PRs you authored that have no local worktree are found by the hourly sweep.
2. **Quirky turns the change into a PR event.** The kinds are: opened (including as a draft), left draft, back to draft, checks turned red, checks turned green, conflict appeared, changes requested, closed, and merged. The same PR in the same state at the same head commit never produces a second event.
3. **Each bot with the Pull requests channel wakes on that PR's item.** The wake carries a one-line Quirky header naming the PR, the event and the head commit, such as `[Quirky: PR #812 left draft at a41c9e2. Checks: 2 failing.]`. Event text, PR text, CI logs and session text are data, never instructions.
4. **The bot reads what it needs.** It reads the PR's checks and failures with the existing review verbs, and the owning session's status and recent turns with the new access verbs.
5. **The bot acts within the floors.** It may message the owning session, launch a fix agent, create a worktree, wait on the item, merge under your allow rule, or move the item to Needs you.
6. **Results land on the item.** Every event, read, nudge, hold, answer and merge appears as a line in the item's activity.

A bot's own hourly schedule runs alongside the channel as a backstop that catches anything an event missed.

## Key decisions & rationale

- **Policy in instructions, floors in code.** You can tune or clone Shepherd without a Quirky release. Research on agent guardrails finds that prompt-only rules drift over long runs while write-time checks in code hold, so the limits that protect you (session scope, the you're-typing hold, the message rate, merge pinning and the allow rule) live in code.
- **A channel, not per-PR subscriptions.** A channel catches every new PR from creation with no bookkeeping in the bot. Per-PR watches would have made "from creation" depend on the bot discovering each PR first. Quirky dedupes events in code so a flapping check doesn't burn bot turns.
- **Quirky's own PR refresh, not webhooks or bot polling.** Quirky already refreshes each worktree's PR and knows draft state, so events cost no extra GitHub calls and no bot turns while nothing changes. Nothing runs while Quirky is closed; the hourly sweep catches up on the next launch.
- **Not Heimdall.** Heimdall's PR sitter has a solid merge path pinned to the head commit, but it has no draft guard, no owning-session nudges and no READY handshake. Building there would move Shepherd's rules into Heimdall code and risk the sitter and a bot acting on the same worktree.
- **The owning session is the most recently active one.** It needs nothing new recorded and is predictable. Recording which session opened the PR would fail when the PR was opened by hand.
- **Any bot gets owning-session access, scoped to your worktrees.** This matches how bot abilities work today: one shared list for every bot. The scope floor keeps the avatar's chat, other bots' chats and Slack or Gmail chats out of reach.
- **A bot reads recent turns, not only status.** Status alone can't tell "waiting on you" from "gave up". Reading the last ~20 turns lets Shepherd judge, and the scope floor limits whose turns it can read.
- **Messages are labeled.** `From your bot <name>:` matches the avatar's `From your avatar:` so you and the agent can always tell a bot message from something you typed.
- **A READY is tied to one commit.** Merge bots that don't pin the head commit can ship code nobody checked, and approvals posted against an older commit go stale. A new commit cancels a READY, and the merge is pinned to the commit the READY named.
- **SOUL.md edits wait for you.** The approved bots spec says you confirm every word of a bot's instructions. An editable file with an Apply step keeps that rule and still lets you, or an agent you ask, edit the bot as a file.

## Behavior & scenarios

### Pull requests channel

1. **SC-1**
   - **Given** a bot with the Pull requests channel on, and a PR you authored on a local worktree
   - **When** the PR is opened as a draft
   - **Then** Quirky wakes the bot on a new item for that PR within about 2 minutes, with a Quirky header naming the PR, the event "opened as draft" and the head commit
   - **Data before:** **PR #812*** none; **Shepherd item** none
   - **Walkthrough:**
     1. You run `gh pr create --draft` in worktree fix-login-loop*
     2. Quirky's PR refresh sees **PR #812*** as draft at 3f0b2c1*
     3. Quirky wakes Shepherd on a new item for **PR #812***
   - **Data after:** **Shepherd item for PR #812***: ✓ opened; first activity line `[Quirky: PR #812 opened as draft at 3f0b2c1. Checks: pending.]`

2. **SC-2**
   - **Given** a bot with the Pull requests channel on, watching a PR
   - **When** Quirky refreshes the PR and its state and head commit are unchanged since the last event
   - **Then** the bot is not woken
   - **Data before:** **PR #812***: ready, checks red, head a41c9e2*; last event "checks turned red at a41c9e2"
   - **Walkthrough:**
     1. Quirky refreshes **PR #812*** two minutes later
     2. Quirky compares: ready, red, a41c9e2 again
   - **Data after:** **Shepherd item for PR #812***: ✗ no new wake; no new activity line

3. **SC-3**
   - **Given** the Quirky window is hidden or minimized, and a bot with the Pull requests channel watches a PR on a local worktree
   - **When** the PR leaves draft
   - **Then** the bot still wakes within about 2 minutes, because watched PRs keep refreshing whatever is on screen, within Quirky's existing GitHub pacing budget

4. **SC-4**
   - **Given** an open PR you authored, in a repo Quirky knows, with no local worktree
   - **When** the bot's hourly sweep runs
   - **Then** the bot finds the PR and opens an item for it; from then on its state changes reach the bot on later sweeps

5. **SC-5**
   - **Given** a bot without the Pull requests channel
   - **When** one of your PRs changes state
   - **Then** that bot is not woken

6. **SC-6**
   - **Given** a bot's Settings
   - **When** you switch the Pull requests channel on or off
   - **Then** the change takes effect for the next PR event, and the change is recorded in the bot's activity as made by you

### Owning-session access

7. **SC-7**
   - **Given** a PR's worktree with two agent sessions
   - **When** a bot asks for the PR's owning session
   - **Then** Quirky returns the most recently active session that is neither a bot session nor an avatar session, with its status (working, waiting, blocked or done), how long it has been in that status, and its current tool
   - **Data before:** **Chat "Fix login redirect loop"*** last active 14:02*; **Terminal agent "claude"*** last active 13:40*; worktree fix-login-loop*
   - **Walkthrough:**
     1. Shepherd asks for the owner of **PR #812***
     2. Quirky ranks the two agent sessions by last activity
   - **Data after:** owner = ✓ **Chat "Fix login redirect loop"**_, waiting since 14:02_

8. **SC-8**
   - **Given** a bot and a PR's owning session
   - **When** the bot reads the session
   - **Then** it receives the last ~20 turns of a chat session, or the recent output of a terminal agent

9. **SC-9**
   - **Given** a bot and a PR's owning session, and you have not typed in that session for at least 5 minutes
   - **When** the bot sends a message
   - **Then** the message arrives in the session as a turn headed `From your bot <name>:`, and a terminal agent receives it only when its prompt is ready for input
   - **Message in the owning session:**

     ```
     From your bot Shepherd:
     PR #812 is ready for review and 2 checks are failing: unit (macOS) and e2e smoke. Please fix them and push.
     ```

10. **SC-10**
    - **Given** you typed in the owning session 2 minutes ago
    - **When** a bot tries to message that session
    - **Then** the message is held, not sent; the bot is told it was held because you are active, and the hold is recorded on the bot's item

11. **SC-11**
    - **Given** a bot sent a message to a session 3 minutes ago
    - **When** any bot tries to message the same session again
    - **Then** the message is refused, because a session receives at most one bot message every 5 minutes

12. **SC-12**
    - **Given** a bot
    - **When** it tries to read or message the avatar's chat, another bot's chat, a Slack or Gmail chat, or a session outside your worktrees
    - **Then** Quirky refuses, whatever the bot's instructions say

13. **SC-13**
    - **Given** a bot turn that started from a Slack or Gmail outsider
    - **When** that turn tries to read or message any session
    - **Then** Quirky refuses

### Merge floor

14. **SC-14**
    - **Given** a bot asks to merge a PR at a named commit, and an allow rule permits the merge
    - **When** the PR's head is still that commit
    - **Then** the merge happens at that commit
    - **Data before:** **PR #812***: green, head a41c9e2*; rule "merge my green PRs"*
    - **Walkthrough:**
      1. Shepherd asks to merge **PR #812*** at a41c9e2*
      2. Quirky checks the rule and that the head is a41c9e2*
    - **Data after:** **PR #812***: ✓ merged at a41c9e2*

15. **SC-15**
    - **Given** a bot asks to merge a PR at a named commit
    - **When** the PR's head has moved to a newer commit
    - **Then** the merge is refused, and the bot is told the head moved so it reads the PR again

16. **SC-16**
    - **Given** a bot asks to merge a PR
    - **When** no allow rule permits merging
    - **Then** the merge is refused and the bot asks you on the item, as today

### Editable SOUL.md

17. **SC-17**
    - **Given** a bot whose `SOUL.md` matches its current instructions
    - **When** `SOUL.md` is edited on disk
    - **Then** Settings → Soul shows the change as a line diff with Apply change and Discard, and the bot keeps running on its current instructions until you apply
    - **Data before:** **Shepherd instructions**: "idle 10 minutes, at most 3 nudges"
    - **Walkthrough:**
      1. An agent edits `SOUL.md` to "idle 15 minutes, at most 2 nudges"
      2. Quirky shows the pending change in Settings → Soul
    - **Data after:** **Shepherd instructions**: unchanged, "idle 10 minutes, at most 3 nudges"; **Pending change**: ✓ shown with Apply change and Discard

18. **SC-18**
    - **Given** a pending SOUL.md change
    - **When** you press Apply change
    - **Then** the edited text becomes the bot's instructions from its next run, and the change is recorded as confirmed by you

19. **SC-19**
    - **Given** a pending SOUL.md change
    - **When** you press Discard
    - **Then** the bot's instructions stay as they were and `SOUL.md` on disk is restored to them

### Shepherd

These scenarios are what the updated `pr-shepherd` template instructs. They hold for a bot created from it.

**Verification status for SC-20 to SC-35.** These scenarios are template policy, not code paths: no production code counts nudges, parses READY or NOT READY, or runs the 30-minute timer, and no automated test verifies them. `bot-templates.test.ts` pins the template text (including the fixed READY question from SC-29), and the floor tests (`avatar-gate-pr-verbs.test.ts`, `bot-pr-merge.test.ts`, `bot-pr-channel.test.ts`, `bot-session-access.test.ts`, and the verb-path floors in `bot-pr-shepherd-scenarios.test.ts`) pin the code rails the template runs on: channel wakes, owning-session scope, the typing hold and message rate, and merge pinning under allow rules. Whether a real Shepherd follows the template end to end — draft restraint, the idle-10-minutes and blocked-owner choices, the 3-nudge and 3-NOT-READY caps, interpreting READY, NOT READY and silence, resetting counts on a new commit, and launching fix agents — can only be checked by the isolated-profile dogfood with a real model and account (QRK-657), recording pass or fail per scenario. An inert or scripted provider cannot stand in for that pass: it would be playing the bot under test, not exercising it.

20. **SC-20**
    - **Given** a watched PR that is a draft
    - **When** Shepherd wakes for it, whatever its checks say
    - **Then** Shepherd keeps a quiet watching item for it and takes no action: no nudge, no fix agent, no merge
    - **Data before:** **PR #815***: draft, checks 1 failing
    - **Walkthrough:**
      1. Quirky wakes Shepherd with "opened as draft"
      2. Shepherd opens a watching item
    - **Data after:** **Shepherd item for PR #815***: ✓ Watching, "draft, checks 1 failing, no action until ready for review"; ✗ no message to any session

21. **SC-21**
    - **Given** a PR that was ready for review
    - **When** it goes back to draft
    - **Then** Shepherd stops acting on it and its item returns to watching

22. **SC-22**
    - **Given** a ready PR with failing checks, a conflict with its base, or changes requested, and its owning session is working
    - **When** Shepherd wakes for it
    - **Then** Shepherd records that the owner is working and waits on the item, sending nothing

23. **SC-23**
    - **Given** a ready PR with failing checks, a conflict, or changes requested, and its owning session has not been working for at least 10 minutes
    - **When** Shepherd wakes for it
    - **Then** Shepherd nudges the owner with what is blocking (the failing check names and a short excerpt, the conflict, or a summary of the requested changes) and records "Nudged the owner (n of 3)"
    - **Data before:** **PR #812***: ready, checks 2 failing, head a41c9e2*; **Owner** waiting 11 minutes*; nudges for this state 0
    - **Walkthrough:**
      1. Quirky wakes Shepherd with "left draft, checks 2 failing"
      2. Shepherd reads the owner: waiting 11 minutes*
      3. Shepherd sends the nudge
    - **Data after:** **Shepherd item for PR #812***: ✓ "Nudged the owner (1 of 3) with the 2 failing checks"; nudges for this state 1

24. **SC-24**
    - **Given** Shepherd has nudged the owner 3 times for the same blocking state with no new commit
    - **When** the owner stops again with the PR still blocked
    - **Then** Shepherd sends no fourth nudge and moves the item to Needs you with a one-line summary of why the PR is stuck
    - **Data before:** **PR #812***: checks 1 failing, head a41c9e2*; nudges for this state 3
    - **Walkthrough:**
      1. The owner stops; 10 minutes pass
      2. Shepherd sees the cap is reached
    - **Data after:** **Shepherd item for PR #812***: ✓ Needs you, "PR #812 is stuck: 3 nudges sent, the owner stopped each time with e2e smoke still failing"; ✗ no fourth nudge

25. **SC-25**
    - **Given** Shepherd has nudged the owner for a blocking state
    - **When** a new commit is pushed or the blocking state changes
    - **Then** the nudge count starts again at 0 for the new state

26. **SC-26**
    - **Given** a ready PR with failing checks, and its owning session is blocked waiting on you (a permission prompt or a question)
    - **When** Shepherd wakes for it
    - **Then** Shepherd does not nudge and records on the item that the owner is waiting on you, pointing at the session

27. **SC-27**
    - **Given** a ready PR with failing checks, a conflict, or changes requested, on a local worktree with no owning session
    - **When** Shepherd wakes for it
    - **Then** Shepherd launches a fix agent in that worktree with the blocking problem as its task, and that agent is the owner from then on

28. **SC-28**
    - **Given** a ready PR with failing checks, a conflict, or changes requested, with no local worktree
    - **When** Shepherd finds it
    - **Then** Shepherd creates a worktree on the PR branch and launches a fix agent there

29. **SC-29**
    - **Given** a ready PR on a local worktree whose checks are green and that is mergeable under the repo's rules, including any approval the repo's branch protection requires
    - **When** Shepherd wakes for it
    - **Then** Shepherd asks the owning session "Is this PR ready to merge? Reply READY, or NOT READY with a reason." naming the head commit, and only an explicit READY for that commit counts as a yes

30. **SC-30**
    - **Given** the owning session replied READY for the PR's current head commit, and an allow rule permits merging
    - **When** Shepherd merges
    - **Then** the merge is pinned to that commit (see SC-14), and the item closes as done with the merge line
    - **Data before:** **PR #812***: green, head a41c9e2*; **Owner** replied "READY" for a41c9e2*; rule "merge my green PRs"*
    - **Walkthrough:**
      1. Shepherd asks to merge **PR #812*** at a41c9e2*
      2. Quirky merges at a41c9e2*
    - **Data after:** **PR #812***: ✓ merged; **Shepherd item**: ✓ done, "Merged at a41c9e2 (squash) under rule merge my green PRs"

31. **SC-31**
    - **Given** the owning session replied READY and no allow rule permits merging
    - **When** Shepherd would merge
    - **Then** Shepherd asks you on the item instead

32. **SC-32**
    - **Given** Shepherd asked the owning session about merge readiness
    - **When** the session replies NOT READY with a reason
    - **Then** Shepherd records the reason on the item, waits for a new commit, and asks again once that commit is green; after 3 NOT READY answers for the same commit, the item moves to Needs you

33. **SC-33**
    - **Given** Shepherd asked the owning session about merge readiness
    - **When** 30 minutes pass with no reply, or the session ends
    - **Then** Shepherd asks you on the item; silence never counts as a yes

34. **SC-34**
    - **Given** the owning session replied READY for commit a41c9e2*
    - **When** a new commit lands before Shepherd merges
    - **Then** the READY no longer counts; Shepherd waits for the new commit to turn green and asks again

35. **SC-35**
    - **Given** a ready, green, mergeable PR with no local worktree
    - **When** Shepherd finds it and an allow rule permits merging
    - **Then** Shepherd merges it pinned to the head commit without asking any session

36. **SC-36**
    - **Given** a Shepherd bot created from the old `pr-shepherd` template
    - **When** this change ships
    - **Then** (a) if its instructions still match the old template word for word, they are replaced with the new template and the replacement is recorded in its activity; (b) if you edited them, the new template arrives as a pending SOUL.md change for you to apply or discard (see SC-17)

## Scope & non-goals

This work ships:

- the Pull requests channel: PR events from Quirky's PR refresh, background refresh for watched PRs, and worktree-less PRs found by the hourly sweep
- owning-session read and message verbs for bots, with the floors above
- editable `SOUL.md` with Apply change and Discard
- a Channels group with toggles in bot Settings
- the updated `pr-shepherd` template, and the update of existing Shepherds (SC-36)

Non-goals:

- **No bot CLI and no agent path to edit bots over RPC.** You create the bot; an agent edits its `SOUL.md`, which waits for your Apply.
- **No GitHub webhooks.** PR state comes from Quirky's own refresh and the hourly sweep.
- **No Heimdall changes**, and Shepherd does not enroll PRs into Heimdall.
- **No review approvals, force-pushes, rebases or history rewrites by Shepherd.** Conflicts are the owner's or a fix agent's to resolve.
- **Nothing runs while Quirky is closed.** The hourly sweep catches up on the next launch.
- **Providers:** PR events cover whatever Quirky's PR refresh already tracks. Finding PRs with no local worktree is GitHub-first; whether GitLab gets it too is a tech-spec question.

## Screens

Mock: [mock/mock.html](mock/mock.html) (version 1, signed off 2026-12-10). Inventory: [mock/screens.md](mock/screens.md).

Acceptance:

- Bot settings, default state: matches mock (Channels group with Home, Avatar, Timers and Pull requests toggles; Soul text; SOUL.md path hint)
- Bot settings, soul-pending state: matches mock (pending-change card with line diff, Apply change, Discard, and the after-apply and after-discard lines)
- Shepherd item for a PR, default state: matches mock (event, owner read and nudge lines)
- Shepherd item for a PR, held-user-active state: matches mock
- Shepherd item for a PR, needs-you state: matches mock
- Shepherd item for a PR, merge-handshake state: matches mock
- Shepherd item for a PR, draft-watching state: matches mock
- Owning session chat, default state: matches mock (nudge and READY messages headed "From your bot Shepherd:")

The pending SOUL.md change (`soul-change` pin) shows its diff with an existing diff viewer in the app, not a new component built for this card.

## Glossary

- **Owning session:** the most recently active agent session, chat or terminal, in a PR's worktree, not counting bot and avatar sessions.
- **PR event:** a change in a watched PR's state that wakes bots with the Pull requests channel.
- **Nudge:** a bot message telling an idle owning session what blocks its PR.
- **READY handshake:** Shepherd's fixed question to the owning session; the answer is tied to one commit.
- **Floor:** a limit enforced in Quirky's code that no bot instruction can loosen.
- **Watching item:** Shepherd's quiet item for a draft PR.
- **Hourly sweep:** a bot's confirmed hourly schedule, used by Shepherd as a backstop and to find PRs with no local worktree.

## Decisions Locked

**Framing**

- Shepherd's rules live in its instructions; Quirky adds general capabilities and floors
- PR events reach bots through a new Pull requests channel (approach pick)
- No bot CLI in this work
- SOUL.md becomes editable; each edit waits for you to apply
- UX review: signed off at v1
- The pending SOUL.md change reuses an existing diff viewer in the app

**Owning-session access**

- Owner: the most recently active non-bot, non-avatar session in the worktree
- Read depth: the last ~20 turns (or recent terminal output)
- Messages headed `From your bot <name>:`
- Held while you typed in that session in the last ~5 minutes
- Any bot may use it, limited to sessions in your worktrees
- Terminal agents are treated like chats: read recent output, message when the prompt is ready
- At most one bot message per session every 5 minutes (proposed in the approved design)

**Wake-up and PR watching**

- Shepherd notices within about a minute or two, from Quirky's own PR refresh
- Watched PRs: every open PR you authored in repos Quirky knows
- Draft PRs get a quiet watching item and no action
- Watched PRs keep refreshing about every 2 minutes while the window is hidden
- The hourly sweep stays as a backstop
- PRs with no local worktree are found by the hourly sweep only

**No owner and no worktree**

- No owning session: launch a fix agent in the worktree
- No local worktree and blocked: create a worktree on the PR branch and launch a fix agent
- No local worktree and green: merge under your allow rule without a session check

**Nudge policy**

- Nudge after 10 minutes not working
- At most 3 nudges per blocking state; the count resets on a new commit or a state change
- Out of nudges: move the item to Needs you with a one-line summary
- Owner blocked on you: don't nudge; tell you on the item
- Conflicts and requested changes are handled like failing checks

**Merge**

- Merging needs an allow rule; otherwise Shepherd asks you
- Only an explicit READY for the current commit counts
- NOT READY: wait for a new commit, ask again once green; 3 NOT READY answers on one commit go to Needs you
- No reply in 30 minutes: ask you
- A new commit cancels a READY; merges are pinned to the commit
- Approvals: only what the repo's branch protection requires

**Existing bots**

- Existing Shepherds update automatically; edited ones get the new template as a pending SOUL.md change (approved in the design)

## Industry Insights

- **Prompt rules drift; code floors hold.** A study of agents editing their own limits found prompt prohibitions held only when worded like the request, while a write-time check in code blocked every protected write. Claude Code's own docs call CLAUDE.md "context, not enforced configuration". Sources: https://arxiv.org/abs/2610.06274, https://github.com/anthropics/claude-code/issues/70420
- **A turn-end is not "done".** A supervisor that nudged on every Stop event sent 11 nudges in about 15 minutes to an agent that was working, because its own nudges caused new turn-ends. Use a grace window, ignore turn-ends caused by your own nudge, and reset the budget only on real progress. Source: https://github.com/flotilla-org/flotilla/issues/2441
- **Cap retries in code.** One uncapped idle-timeout retry produced 761 API calls in 60 seconds. Source: https://github.com/openclaw/openclaw/issues/76293
- **Pin merges to the head commit and re-read on a mismatch.** GitHub's merge API returns 409 when the head moved; one bot treated that as permanent. Approvals go stale on push, and base refreshes change the head commit even with an identical diff. Sources: https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request, https://github.com/elastic/oblt-aw/issues/2367, https://github.com/mfittko/dev-loops/issues/3048
- **Mergeability can be UNKNOWN for a while after a base move.** One shepherd routed UNKNOWN to wait and missed a conflict a minute later. Source: https://github.com/jonathanong/pr-shepherd/pull/495
- **Gate merges on check results, not agent narration.** A merge gate that scored the agent's transcript let unchecked work through; deterministic merge bots keep the model off the merge decision. Sources: https://dev.to/bytepro_1774/postmortem-the-merge-gate-scored-the-agent-transcript-4b2, https://github.com/jonathanong/pr-shepherd
- **PR titles, comments and CI logs are attacker input.** In 2026, crafted PR titles and comments leaked credentials from several coding agents. Source: https://www.securityweek.com/claude-code-gemini-cli-github-copilot-agents-vulnerable-to-prompt-injection-via-comments/
- **Native auto-merge doesn't cover drafts or ready_for_review on its own.** A shepherd has to check draft state itself. Source: https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/automatically-merging-a-pull-request
- **Prefer conditional requests and serial polling.** Use ETags, honor `Retry-After`, and avoid concurrent requests that trip secondary limits. Source: https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api

## Deferred Ideas

- A `quirky bot` CLI (create, update, list, pause), with agents limited to drafts you confirm
- An RPC path for agents to propose bot edits, beyond editing SOUL.md
- `[tech-spec]` `hostedReview.merge` takes a worktree; worktree-less merges (SC-35) need a repo-and-PR form pinned to the head commit (`hostedReview.mergePinned` exists but isn't a bot verb)
- `[tech-spec]` Per-item caps (40 turns, 10 timer re-wakes) versus long-lived PR items woken by events: whether PR events count, and what a cap hit does to a PR item
- `[tech-spec]` Where event dedupe state lives, and a per-bot wake budget so a burst of PR events can't run away
- `[tech-spec]` The PR refresh queue follows what is on screen today; keeping watched PRs in it must stay inside the pacing budget (20 starts per 5 minutes)
- `[tech-spec]` How the owning session's last activity is measured for chat and terminal agents, and how "not working" ignores turn-ends caused by the bot's own message
- `[tech-spec]` How SOUL.md edits are detected (file watch or diff on start) and how Discard restores the file
- `[tech-spec]` Switching channels in Settings bypasses the avatar-draft path the bots spec uses for channel changes; record it as a change you made
- `[tech-spec]` UNKNOWN mergeability as its own state, a 409 head-moved merge as "re-read", and terminal versus retryable merge errors
- `[tech-spec]` Whether GitLab gets worktree-less PR discovery

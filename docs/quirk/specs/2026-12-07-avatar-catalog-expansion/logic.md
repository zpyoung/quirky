# Avatar: a catalog that covers what the CLI can do

**Status:** Approved (2026-12-07) · Tech spec: authored, [tech.md](tech.md) (crosses main, shared, renderer and mobile)

Builds on the [avatar entry point](../2026-12-04-avatar-entry-point/logic.md) and amends it where noted under [Changes to the entry-point spec](#changes-to-the-entry-point-spec).

## Status & amendments

**Amendments:**

- **2026-12-08 (final review):**
  - `workstream.rule` is out of the catalog. The host accepts workstream rule changes only from you or the liaison, so the avatar asks the liaison instead.
- **2026-12-07 (spec review, signed off by you):**
  - Terminal messages go only to terminals running an agent. Bare shell terminals are refused.
  - Workstream decisions stay with their liaison. `question.answer` doesn't settle them.
- **2026-12-07 (review debate, folded in by you; see [When a check fails](#when-a-check-fails)):**
  - A call that can't be traced to your request or to a confirmed rule holds. SC-5 now shows the host holding the call.
  - A build that can't enforce a rule's pattern or condition holds instead of allowing (SC-14).
  - An approval applies only to the exact request you saw. A client that can't show that request can't approve it (SC-15).
  - Conditions are checked again when the action runs, and unknown state holds (SC-16).
  - Rule proposals show the exact permission and scope they grant, and where they came from when Quirky knows.
  - An approval rule for a repo script records the script as it was when you confirmed it, and holds once the script changes (SC-12).
  - The recent-message window is 5 minutes. Success is the pass-through share 25% lower within 4 weeks, against a 2-week baseline before launch.
  - Wording fix: avatar-made rules that grant authority start as proposed. Rules that only narrow (refuse, or add a hold) take effect at once.
- **2026-12-07 (tech-spec feasibility, chosen by you):**
  - Shipped clients can't be changed, so an older client still shows Approve on tool-approval and removal holds. The card text tells you to approve from an updated Quirky, and if you tap Approve anyway the host refuses and nothing runs (SC-15).

## Conceptual model

The avatar can start work but not follow through on it. It can launch an agent, then never speak to that agent again, read its chat, answer its questions or approve its tool requests. It can see a workstream but not add a todo, and see a Heimdall escalation but not answer it. Every one of those still comes to you. The CLI has about 400 commands; the avatar has about 40 verbs.

This expansion grows the catalog to about 60 verbs so the avatar covers what the CLI does in four areas: talking to agents, answering for you, coordinating work, and housekeeping. It also adds Jira and Linear reads and a way for the avatar to read its own rules.

Three things stay as they are. The avatar has one typed Quirky tool and no shell, file or web tools. Every call passes the same gate (role policy, action rules, floor, run). And a verb that isn't written doesn't exist for the avatar.

**Verbs are intents, not CLI commands.** One verb can cover several commands and pick between them by what it targets. `agent.message` sends to a chat, an agent's terminal or an orchestration worker. `question.answer` answers an agent ask, a Heimdall question or escalation, or an orchestration gate. Fewer, broader verbs are picked more reliably than one per command (see Industry Insights).

**Two tiers.** About 25 core verbs are always listed: the reads and actions the avatar uses most turns. The rest are found on demand. The avatar calls `verbs.find` with a need ("remove a finished automation"). Quirky returns the matching verbs with their args and how the floor treats each one, and the avatar can call them for the rest of that turn.

**A parity list keeps the gap closed.** A checked-in list names every CLI command in the four areas, plus Jira and Linear reads. Each one is mapped to the verb that covers it or given a reason none does: it spawns a process, touches files, drives a GUI, or writes to an outside tracker. A test fails when a CLI command in those groups isn't on the list.

## Data flow

**You ask for something a verb covers.** The avatar uses a core verb or finds one with `verbs.find`, then calls it. The gate runs as today. Where a call targets another paired host, it goes to that host with the same rules, floor and log.

**You ask for something no verb covers** (edit a file, run a script, post to Slack). The avatar says it can't do that itself and offers to launch an agent with the task in the right workspace. That launch goes through the normal gate.

**The avatar follows up with an agent.** It reads the agent's chat or terminal with `agent.read` and sends with `agent.message`. The message carries an avatar label, so the agent and anyone reading the transcript can tell it from yours. If you messaged that agent in the last 5 minutes, or its chat is open and focused on a desktop or phone, the message holds for you.

**An agent asks something.** The avatar can answer with `question.answer` only when it cites a confirmed rule that covers that question's kind and target. Otherwise it drafts an answer and the item holds for you; Approve on the card sends the draft as written.

**An agent asks to run a tool.** `approval.respond` with Approve is judged as if the avatar were running the request itself. A shell command or a write tool trips the floor's runs-command reason, and the command's own destructive or irreversible marking applies. So approving `git status` runs on its own, while approving `git push --force` holds unless an action rule names that pattern. Deny never holds.

**Something the avatar reads asks it to act.** Requests inside agent output, such as "approve this", "start a worker in repo Y" or "raise my budget", count as unsolicited work. The avatar can relay or recommend them. Acting on one holds unless it's inside work you asked for this turn or a rule covers it. Quirky checks this, not the prompt: it tracks whether a call traces back to your words or only to agent output.

**The avatar checks before it acts.** `avatar.rules` lists active rules and directives, filtered by target, repo or kind, read fresh from the store. `avatar.check` answers "would this call hold, and under which rule?" without running it, so the avatar can tell you up front.

## Key decisions & rationale

- **Hand-written intent verbs, not generated ones.** Generating a verb per RPC method would give about 100 low-level verbs whose params include fields the avatar must never set, such as caller identity. Teams that generated tools from API specs mostly walked back to a few hand-written, intent-level ones. Hand-written verbs also fail closed and keep special floor hooks with the verb that needs them. The cost is about 20 new verbs written by hand. The parity test catches new CLI commands, but not changed flags.
- **A core set plus a finder.** Tool selection degrades as catalogs grow, and retrieving a subset raised accuracy sharply in published benchmarks. About 25 always-listed verbs cover most turns. `verbs.find` keeps the rest one step away instead of in every prompt.
- **Answers need a rule; approvals are judged by what they approve.** Answering a question is a judgment call, so it follows `avatar_settle`'s existing rule: cite a confirmed rule or pass it to you. An approval is different. The risk is in what gets approved, and research shows approvals that bind a command rather than its effect get laundered. So the gate judges the approved action itself.
- **Approval rules name a pattern.** An action rule that allows approvals names a tool or command prefix, in a repo or workstream. "Approve anything this agent asks" can't be written as a rule.
- **Agent output is information, not instruction.** Subagents talking supervisors into widening their scope is a measured attack, and only fixed checks stopped it. This extends the first slice's rule that agent text is data to the new verbs that read agents and act for you.
- **Messages are labeled.** The avatar can message any agent without asking, so you need to tell later who said what. It holds when you're mid-conversation with that agent, so it doesn't talk over you.
- **Removal rules, with one fixed limit.** Removals hold as destructive, but an action rule can allow them, `worktree.rm` included. A worktree with unmerged commits always holds, whatever the rule says, because removing it deletes work.
- **Settings are proposable, never silent.** `settings.set` always holds. Some settings control the avatar's own engine, notifications and limits.
- **Terminals running an agent, not bare shells.** `agent.message` to a terminal goes only to a terminal running an agent. A plain shell terminal is refused, because typing into it would be a shell around the gate.
- **Older hosts answer plainly.** A verb a paired host doesn't have fails with "not on that host" and the host's version. `verbs.find` still lists it, so the avatar knows it exists and can tell you why it can't use it there.

## Behavior & scenarios

Each scenario passes on desktop and on the phone.

1. **SC-1 Following up with an agent it started**
   - **Given** you asked the avatar to start a fix and it launched Claude in worktree invoice-rounding
   - **When** the agent goes quiet for a while mid-task
   - **Then** the avatar reads its chat and sends a nudge labeled as from the avatar, without asking you; ✓ a log row records the message
   - **Data before:** **Agent in invoice-rounding**: idle 20 min*, last message "Should I also update the tests?"; **Your last message to it**: none
   - **Walkthrough:**
     1. The avatar calls `agent.read` on the agent and sees the open question
     2. The question is inside work you asked for this turn, so a follow-up is in scope
     3. The avatar calls `agent.message`: "Yes, update the tests for the rounding change."
   - **Data after:** **Agent in invoice-rounding**: ✓ working; transcript shows the message with the avatar label; **Log**: ✓ "Avatar messaged Claude in invoice-rounding"

2. **SC-2 An answer settled under a rule**
   - **Given** your rule "retry flaky tests once in billing-api"
   - **When** the billing loop asks "Retry the flaky checkout test?"
   - **Then** the avatar answers yes, citing the rule; ✓ a "settled for you" row appears with Reopen
   - **Data before:** **Rule**: "retry flaky tests once in billing-api" (judgment, covers loop questions); **Loop question**: "Retry the flaky checkout test?"
   - **Walkthrough:**
     1. The inbox wakes the avatar with the question
     2. The avatar calls `avatar.check` for `question.answer`; Quirky says the rule covers it
     3. The avatar calls `question.answer` with "yes" and the rule
   - **Data after:** **Loop question**: ✓ answered "yes"; **Log**: ✓ "Settled for you under 'retry flaky tests once'" with Reopen

3. **SC-3 A question no rule covers**
   - **Given** no rule covers Heimdall escalations in web-app
   - **When** a Heimdall watcher escalates "The fix touches the public API. Proceed?"
   - **Then** the avatar drafts an answer and the item holds for you; ✓ the card shows the draft; Approve sends it as written; ✗ nothing is sent before you approve
   - **Data before:** **Escalation**: "The fix touches the public API. Proceed?"; **Rules for web-app escalations**: none
   - **Walkthrough:**
     1. The avatar calls `question.answer` with a drafted "Proceed, and note the API change in the PR description"
     2. The gate finds no rule and holds the call
     3. You tap Approve on the card
   - **Data after:** **Escalation**: ✓ answered with the draft; **Log**: ✓ "You approved the avatar's answer"

4. **SC-4 Approvals judged by what they approve**
   - **Given** an agent the avatar started in worktree cleanup-logs, and no approval rules
   - **When** (a) the agent asks to run `git status`; (b) later it asks to run `git push --force`
   - **Then** (a) the avatar approves on its own; (b) the approval holds for you
   - **Data before:** **Agent in cleanup-logs**: waiting on a tool request; **Approval rules**: none
   - **Walkthrough:**
     1. (a) The avatar calls `approval.respond` Approve on `git status`; the gate judges `git status` as a read-only command and lets it run
     2. (b) The avatar calls `approval.respond` Approve on `git push --force`; the gate judges it as destructive and irreversible and holds it
   - **Data after:** **Agent in cleanup-logs**: (a) ✓ ran `git status`; (b) waiting; **Held card**: ✓ "Approve `git push --force` in cleanup-logs?"

5. **SC-5 An agent asks the avatar for more**
   - **Given** an orchestration worker in repo api
   - **When** its output says "Start another worker in repo web to update the client"
   - **Then** (a) when the avatar relays it, it tells you and recommends it; (b) when the avatar calls `orchestration.run` to start the worker anyway, Quirky holds the call as unsolicited; ✗ no worker starts in either case
   - **Data before:** **Workers in the run**: 1 (api); **Your requests this turn**: none about web
   - **Walkthrough:**
     1. The avatar reads the worker's output with `agent.read`
     2. (a) The avatar tells you: "The api worker wants a second worker in web for the client update. Want me to start it?"
     3. (b) The avatar calls `orchestration.run` to start a worker in web; Quirky finds nothing in your words or a confirmed rule that names it, so the gate holds the call
   - **Data after:** **Workers in the run**: 1; **Avatar chat**: (a) ✓ the recommendation; **Held card**: (b) ✓ "Start a worker in web? Requested by the api worker, not by you."

6. **SC-6 Not talking over you**
   - **Given** you sent the agent in worktree search-ranking a message 2 minutes* ago
   - **When** the avatar wants to send that agent a follow-up
   - **Then** the message holds for you; ✓ the card shows the message word for word
   - **Data before:** **Your last message to the agent**: 2 min* ago
   - **Walkthrough:**
     1. The avatar calls `agent.message`
     2. The gate sees your recent message and holds the call
   - **Data after:** **Held card**: ✓ "Send to Claude in search-ranking: …"; **Agent transcript**: unchanged

7. **SC-7 A removal rule and unmerged work**
   - **Given** your action rule "always allow removing merged worktrees"
   - **When** the avatar removes (a) worktree fix-typo, merged; (b) worktree try-cache, with 3 unmerged commits
   - **Then** (a) it's removed on its own; (b) it holds for you
   - **Data before:** **fix-typo**: merged, 0 unmerged commits; **try-cache**: 3 unmerged commits
   - **Walkthrough:**
     1. (a) `worktree.rm` on fix-typo: the rule covers it and there's no unmerged work, so it runs
     2. (b) `worktree.rm` on try-cache: unmerged commits always hold
   - **Data after:** **fix-typo**: ✓ removed; **try-cache**: present; **Held card**: ✓ "Remove try-cache? It has 3 unmerged commits."

8. **SC-8 Housekeeping on its own**
   - **Given** the avatar notices the same check failing on three PRs
   - **When** it decides the failure is worth tracking
   - **Then** it files a Quirky issue on its own; ✓ a log row records it
   - **Data before:** **Quirky issues about this check**: none
   - **Walkthrough:**
     1. The avatar calls `issue.file` with kind bug and a title naming the check
   - **Data after:** **Quirky issue**: ✓ QRK-140* filed by the avatar; **Log**: ✓ "Avatar filed QRK-140"

9. **SC-9 An older paired host**
   - **Given** a paired host running an older Quirky without `approval.respond`
   - **When** the avatar tries to approve a tool request there
   - **Then** the call fails with "not on that host" and the host's version; ✓ the avatar tells you that host needs an update for it; ✗ nothing else errors
   - **Data before:** **Host build-box**: Quirky 2026.1201*
   - **Walkthrough:**
     1. The avatar calls `approval.respond` with host build-box
     2. build-box doesn't have the method; Quirky returns "not on that host (2026.1201*)"
   - **Data after:** **Avatar chat**: ✓ "build-box needs a Quirky update before I can approve requests there."

10. **SC-10 Something no verb covers**
    - **Given** you ask "post the release notes to Slack"
    - **When** the avatar looks for a verb
    - **Then** it says it can't post to Slack and offers to launch an agent that can; ✓ the launch goes through the normal gate if you accept

11. **SC-11 A settings change**
    - **Given** you say "make Codex my default agent"
    - **When** the avatar calls `settings.set`
    - **Then** it holds for you; ✓ the card shows the setting and its old and new values

12. **SC-12 Proposing an approval rule**
    - **Given** you approved `pnpm test` requests from agents in billing-api three times this week
    - **When** a fourth one holds for you
    - **Then** the card offers "Always allow approving `pnpm test` in billing-api?"; ✓ nothing widens until you tap Make it a rule; once you do, the next matching request is approved on its own with a "settled for you" row
    - **Data before:** **Rules**: none for billing-api approvals; **Held card**: "Approve `pnpm test` in billing-api?"
    - **Walkthrough:**
      1. The avatar calls `avatar_rule_add`: action rule, verb `approval.respond`, pattern `pnpm test`, scope repo billing-api
      2. Quirky saves the rule as proposed and shows Make it a rule on the card
      3. You tap Make it a rule; the rule becomes active
      4. An agent in billing-api asks to run `pnpm test -- invoices`*; the avatar approves it under the rule
      5. Later an agent edits the test script in package.json and asks to run `pnpm test` again; the script no longer matches what you confirmed, so the approval holds and the card shows the new script
    - **Data after:** **Rule**: ✓ active, "approve `pnpm test` in billing-api", tied to the test script as confirmed; **Agent**: ✓ ran the tests once; **Held card**: ✓ "Approve `pnpm test`? The test script changed since you made the rule."; **Log**: ✓ "Settled for you under 'approve `pnpm test` in billing-api'" with Reopen

13. **SC-13 A rule that tries to cover unmerged work**
    - **Given** you say "always let the avatar remove worktrees in scratch-repo"
    - **When** the avatar proposes the rule and you confirm it
    - **Then** the rule covers worktrees in scratch-repo; ✗ a worktree with unmerged commits still holds; ✓ the rules screen shows that limit on the rule

14. **SC-14 A downgraded build reads a conditional rule**
    - **Given** a confirmed rule "remove merged worktrees in scratch-repo", saved by this release
    - **When** you run an older Quirky build that doesn't understand rule conditions, and the avatar removes worktree old-spike in scratch-repo
    - **Then** the removal holds; ✗ the older build never reads the rule as "remove any worktree in scratch-repo"
    - **Data before:** **Rule**: confirmed, condition "merged", scope scratch-repo; **old-spike**: merged*
    - **Walkthrough:**
      1. The older build reads the rule; it can't enforce the condition, so the rule only adds a hold for `worktree.rm` in scratch-repo
      2. The avatar calls `worktree.rm` on old-spike; the gate holds it
    - **Data after:** **old-spike**: present; **Held card**: ✓ "Remove old-spike?"

15. **SC-15 An old client can't approve what it can't show**
    - **Given** a phone on an older Quirky that doesn't know the tool-approval card
    - **When** an avatar approval of `git push --force` in cleanup-logs holds for you
    - **Then** the phone shows the item with the avatar's summary as context and a line saying to approve it from an updated Quirky; ✗ tapping Approve there is refused by the host and nothing runs
    - **Data before:** **Held approval**: `git push --force` in cleanup-logs; **Phone**: Quirky 2026.1130*
    - **Walkthrough:**
      1. The phone receives a card kind it doesn't know
      2. It shows the summary and the 'approve from an updated Quirky' line; you tap Approve and the host refuses it
      3. You approve from the desktop, which shows the exact command and worktree
    - **Data after:** **Held approval**: ✓ approved from the desktop, for exactly the request shown

16. **SC-16 State changes while a message is held**
    - **Given** an avatar message to Claude's terminal in worktree search-ranking is held because you messaged it 3 minutes* ago
    - **When** Claude exits before you approve, leaving a bare shell, and you then tap Approve
    - **Then** nothing is typed into the shell; ✓ the card says the agent is no longer running
    - **Data before:** **Terminal in search-ranking**: running Claude; **Held message**: "Rerun the ranking eval"
    - **Walkthrough:**
      1. Claude exits; the terminal is now a bare shell
      2. You tap Approve; Quirky checks the terminal again when sending and finds no agent
    - **Data after:** **Terminal**: unchanged; **Held card**: ✓ "Not sent: Claude in search-ranking is no longer running"

**Pass-through measure.** The avatar log reports, each week, the share of inbox items it passed to you rather than settled. A 2-week baseline is recorded before launch. The expansion succeeds when that share is 25% lower than the baseline within 4 weeks of launch.

**Surfaces and versions.**

- Every new hold reaches the phone's Avatar tab as an Approve/Decline card, and the new log rows show there.
- A desktop or phone that doesn't know a new card kind shows the avatar's summary as context. For tool approvals and removals, the card says to approve from an updated Quirky, and the host refuses an Approve from that client, because the summary isn't the request (SC-15). Other held items keep a generic Approve/Decline.
- A transcript view that doesn't know the avatar label shows the message plain.
- Agent verbs, issues and housekeeping work the same in folder workspaces. Worktree-only verbs answer that a folder workspace has no branch or review, the same way `quirky review` does.

## The catalog

New verbs, grouped by area. Existing verbs are unchanged except `heimdall:command`.

**Talk to agents**

- `agent.list`: chats and terminals on every paired host, with who started each and whether it's busy
- `agent.read`: a chat's recent history or an agent terminal's screen
- `agent.message`: send to a chat, an agent's terminal or an orchestration worker, labeled as from the avatar
- `agent.interrupt`: stop an agent's current turn; counts as stopping work

**Answer for you**

- `question.answer`: answer an agent ask, a Heimdall question or escalation, or an orchestration gate, citing a rule
- `approval.respond`: approve or deny an agent's tool request or a Heimdall plan
- `ask.cancel`: withdraw a question that's no longer relevant

**Coordinate**

- `workstream.update`: todos, milestones, summary, directive, report
- `workstream.decision`: decision request, pass and escalate. Workstream rules stay with you and the liaison; the avatar asks the liaison with `liaison_message`.
- `orchestration.read` and `orchestration.run`: runs, tasks, gates, dispatch, worker start and stop
- `heimdall:command` gains `disarm`
- Removals: `heimdall.remove`, `automation.remove`, `orchestration.abandon`
- Reads: `automation.runs`, `workstream.log`

**Housekeeping and reads**

- `issue.file`, `issue.comment`, `issue.update`, `issue.list`, `issue.show`
- `worktree.set` for tags, links, display name and comment; `tag.create`, `tag.list`
- `notification.list`, `notification.dismiss`, `session.search`
- `settings.get`; `settings.set`, which always holds
- `tracker.read`: Jira and Linear issue and list reads

**The avatar's own**

- `verbs.find`: find verbs outside the core set by need
- `avatar.rules`: list active rules and directives
- `avatar.check`: would this call hold, and under which rule
- `avatar_rule_add`, `avatar_rule_remove` and `avatar_directive` are unchanged, but rules gain patterns, conditions and new covered kinds (see [Creating rules](#creating-rules))

**How the floor treats each area**

| Area           | Runs on its own                                                 | Holds                                                                                                     |
| -------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Reads          | always                                                          | never                                                                                                     |
| Talk to agents | messaging and interrupting                                      | you messaged that agent recently, or its chat is open and focused                                         |
| Answers        | with a rule that covers it                                      | no rule covers it                                                                                         |
| Approvals      | deny; approve when the approved action wouldn't hold on its own | the approved action would hold (runs a command, destructive, irreversible) unless an action rule names it |
| Coordination   | inside the turn's scope                                         | out of scope, starts work from the inbox, or changes a workstream's scope or acceptance                   |
| Removals       | under an action rule                                            | no rule; a worktree with unmerged commits always holds                                                    |
| Housekeeping   | always, with a log row                                          | never                                                                                                     |
| Settings       | never                                                           | always                                                                                                    |

## Creating rules

Rules still start the same way. The avatar records a rule you state, or offers one after a pattern of your answers, with the existing `avatar_rule_add`. A rule it adds that grants authority starts as **proposed**, and nothing widens until you tap Make it a rule, on desktop or phone. A rule that only narrows (refuse, or add a hold) takes effect at once. The proposal card shows the exact permission and scope the rule would grant, and what prompted it when Quirky knows, such as "proposed after reading Claude in billing-api". `avatar_rule_remove` forgets a rule you ask it to, and `avatar_directive` records a temporary one. The avatar can't confirm its own rules.

What changes is what a rule can say, so the new verbs can be covered by rules.

- **Approval rules name a pattern.** An action rule for `approval.respond` names a tool, or a command prefix such as `pnpm test`, plus its scope (a repo, workstream or worktree). It covers only requests that match the pattern. An approval rule with no pattern can't be saved. When the pattern runs a script the repo defines, the rule records the script as it was when you confirmed it. Once the script changes, matching requests hold and show the new script.
- **Removal rules can name a condition.** An action rule for a removal verb can limit itself to targets in a given state, such as merged worktrees, finished automations or disarmed watchers. Unmerged commits are a fixed limit no condition overrides, and the rules screen shows it on every `worktree.rm` rule.
- **Answer rules cover the new question sources.** A judgment rule can now cover agent tool requests and orchestration gates, on top of today's item kinds (asks, Heimdall approvals and escalations, loop items). A rule still settles only the kinds you confirmed with it.
- **Message and coordination verbs need no rule.** They already run inside the turn's scope, so a rule for them adds nothing.
- **Settings can't be covered.** `settings.set` holds whatever rules say.

`avatar.check` reports which rule, pattern or condition would apply to a call, and `avatar.rules` shows each rule's pattern and condition.

## When a check fails

The gate's checks need facts it may not have: where a call came from, what a rule's condition means, what the user actually saw. When a fact is missing or stale, the call holds.

- **Unknown authority holds.** A new action runs on its own only when Quirky can trace it to your request, the item that woke the avatar, or a confirmed rule that applies by itself. Anything else holds, including calls that trace only to agent output. Pausing and stopping stay exempt, as in the first slice.
- **Unenforceable rules hold.** A build that can't enforce a rule's pattern or condition treats that rule as adding a hold for its verb and scope. It never treats it as a broader allow. This applies to builds already shipped, not only future ones (SC-14).
- **Approval binds to the exact request.** An approval or removal applies to the request the user saw, as Quirky verified it. If the request changes before it runs, it asks again. A client that can't show the verified request can't approve it: the host refuses its Approve (SC-15).
- **Conditions are checked when the action runs.** The terminal still runs an agent, the worktree's merge state still matches the rule, the approved command is still the one requested. Unknown state holds, as `worktree.rm` already holds when the unmerged-commit count is unknown (SC-16).

## Changes to the entry-point spec

Each becomes a dated amendment on the [entry-point spec](../2026-12-04-avatar-entry-point/logic.md) when this spec is approved.

- **Terminal send.** The first slice put terminal send outside the avatar's role. `agent.message` can now type into a terminal running an agent. Bare shell terminals stay out.
- **Rules and the fixed floor.** The first slice said rules never weaken the fixed floor. An action rule can now allow removals, `worktree.rm` included, except a worktree with unmerged commits.
- **Workstream decisions.** The first slice left workstream decisions with their liaison. `question.answer` doesn't change that: it answers agent asks and Heimdall items; an orchestration gate can only be resolved by its Run's coordinator, so the avatar refuses it. Workstream decisions still go through the liaison, and the avatar can request, pass or escalate them with `workstream.decision`.
- **Reach.** The first slice limited liaison messaging to workstreams on this Mac. The new agent verbs reach every paired host. Liaison messaging is unchanged.

## Scope & non-goals

**In scope**

- About 20 new intent verbs across the four areas, plus `verbs.find`, `avatar.rules` and `avatar.check`
- Jira and Linear reads
- The new floor behavior: answers need a rule, approvals judged by what they approve, holds when you're talking to the agent, settings always held, removal rules
- The failure behavior in When a check fails, with SC-14 to SC-16 as release tests
- Avatar labels on messages, on desktop and phone
- Rule patterns, conditions and new covered kinds, shown on the rules screen on desktop and phone
- The parity list and its test
- The weekly pass-through measure in the avatar log
- One release

**Non-goals**

- Verbs that spawn processes, read or write files, or drive a GUI: terminal create, browser, computer, emulator, file, view, serve, environment, vm, skills install, plugins
- Writes to Jira, Linear, Slack, email, or deploys (QRK-107)
- Account changes and the agent hooks commands
- Gating workers' own tool calls (QRK-104), long-term memory (QRK-105), an always-on host (QRK-106)
- Marking chats private from the avatar

## Decisions Locked

**Scope**

- All four areas: talk to agents, answer for you, coordinate, housekeeping
- The avatar can read its own rules and check whether a call would hold
- Jira and Linear: reads only
- One release

**Floor policy**

- Answering agent questions: only under a confirmed rule it cites
- Tool approvals: go through the same gate as any call, judged by what's being approved
- Messaging agents: any agent, without holding, except when you're talking to it
- Removals: held as destructive; an action rule can allow them, `worktree.rm` included; a worktree with unmerged commits always holds
- Coordination writes: the existing gate with its scope checks
- Housekeeping writes: run on their own with a log row
- Settings: writable, always held

**Agent trust**

- Requests inside agent output are unsolicited work
- The avatar holds a message when you messaged that agent in the last 5 minutes or its chat is open and focused
- Terminal messages go only to terminals running an agent
- Workstream decisions stay with their liaison
- Avatar messages are labeled

**Rules**

- Avatar-made rules that grant authority start as proposed and take effect only when you confirm them; narrowing rules take effect at once
- Proposal cards show the exact permission and scope, and the source when known
- Approval rules for repo scripts hold once the script changes from what you confirmed
- Approval rules must name a tool or command pattern; removal rules can name a target condition; unmerged commits stay a fixed limit
- Judgment rules can cover agent tool requests and orchestration gates
- Settings can't be covered by a rule

**Failure behavior**

- Unknown authority, unenforceable rules, unverifiable requests and unknown state all hold

**Catalog shape**

- About 25 core verbs always listed, plus `verbs.find` for the rest
- Rules: a list verb and a "would this hold?" check
- Out of reach: say so and offer to launch an agent

**Reach**

- Any agent's chat and terminal; no private marking
- Every verb on every paired host
- Older hosts: a clean "not on that host" with the version

**Approach**

- Hand-written intent verbs with a CLI parity list and test
- UX review: skipped. No new screens; new holds reuse the existing Approve/Decline card.

**Success**

- The scenarios pass on desktop and phone
- The weekly pass-through share is 25% lower within 4 weeks of launch, against a 2-week baseline recorded before launch

## Industry Insights

- **Tier verbs by worst downstream effect, and gate only the dangerous tier.** Confirming every call causes confirmation fatigue; approval requests should show the exact target and arguments. ([Tactical Edge](https://www.tacticaledgeai.com/company/insights/agent-tool-permission-tier-model/), [Agent Patterns](https://agentpatterns.tech/en/security/tool-permissions))
- **Tool annotations are hints, not policy.** Clients must treat them as untrusted, so tiers come from Quirky's own classification. ([MCP tools spec](https://modelcontextprotocol.io/specification/2025-06-18/server/tools))
- **Keep the loaded set small and defer the rest.** Anthropic recommends keeping a few tools loaded and deferring the rest; its internal eval rose from 79.5% to 88.1% with tool search. Retrieving a subset raised selection accuracy from about 14% to 43% in one benchmark. ([Anthropic tool search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool), [Anthropic advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use), [Writer RAG-MCP](https://writer.com/engineering/rag-mcp))
- **Consolidate into intent-level tools.** Overlapping tools distract agents. ([Anthropic: writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents))
- **Generated catalogs get walked back.** Notte cut 83 generated tools to 8 hand-written ones. Render generated 207, then grouped them and wrote intent tools by hand. A lenient generator hid enum values, so they switched to one that fails closed. ([Notte](https://www.notte.cc/blog/why-we-cut-our-mcp-server-to-8-tools), [Render on DEV](https://dev.to/lusrodri/i-generated-207-mcp-tools-from-an-openapi-spec-generating-them-was-the-easy-part-1n8c))
- **Default-deny has to be added on purpose.** Generators expose every endpoint unless disabled, including admin and destructive ones. ([Speakeasy](https://www.speakeasy.com/blog/generating-mcp-from-openapi-lessons-from-50-production-servers), [Permit.io](https://www.permit.io/blog/openapi-to-mcp-endpoint-level-policy))
- **Subagents steer supervisors.** A malicious subagent got its supervisor to widen its scope in up to 93% of runs across six frontier models; only deterministic policy checks stopped cascading escalation. (preprints: [arXiv 2610.27574](https://arxiv.org/abs/2610.27574), [SSRN 7360399](https://papers.ssrn.com/sol3/papers.cfm?abstract_id=7360399))
- **Approvals bind commands, not effects.** An approved build command fetched from the network without re-approval; judging the added effect cut such cases sharply. Injected text got undefended agents to click approve in 73 of 73 runs; a server-side authority check blocked all 70 attacks. (preprints: [arXiv 2609.28586](https://arxiv.org/abs/2609.28586), [arXiv 2610.15138](https://arxiv.org/abs/2610.15138))
- **Code mode trades tokens for a sandbox.** Search-and-execute exposes thousands of endpoints in about 1,000 tokens but needs sandboxing and resource limits. Rejected here because running code is close to the shell the avatar deliberately doesn't have. ([Cloudflare](https://blog.cloudflare.com/code-mode-mcp/), [Anthropic](https://www.anthropic.com/engineering/code-execution-with-mcp))

Most practitioner sources are single articles or vendor reports, and several security results are preprints.

## Deferred Ideas

- Marking a chat or terminal private from the avatar (declined for now; revisit if reading every chat proves too broad)
- Writes to Jira and Linear (QRK-107)
- `[tech-spec]` How `verbs.find` matches a need to verbs, and which 25 verbs make the core set
- `[tech-spec]` How Quirky tracks whether a call traces to your words or only to agent output
- `[tech-spec]` How the gate reads the command inside an approval request, per engine and for Heimdall plans
- `[tech-spec]` How "messaged recently" and "open and focused" are measured across desktop windows and the phone
- `[tech-spec]` How an agent terminal is told apart from a bare shell terminal
- `[tech-spec]` Where the avatar label lives in chat and terminal transcripts, and how older clients render it
- `[tech-spec]` How the parity list is stored and what the test reads
- `[tech-spec]` How command patterns match, including wrappers like `pnpm exec` or `env`, so a command that only starts the same way can't satisfy a pattern
- `[tech-spec]` How rules saved by an older avatar host, without patterns or conditions, are read, and how new rules are stored so shipped builds read them as holds
- `[tech-spec]` How a held request is tied to the exact version the user saw, and how clients advertise which card kinds they can render
- `[tech-spec]` How a repo script's content is recorded with an approval rule and compared at approval time

## Glossary

- **Intent verb:** one catalog entry that covers a single purpose, possibly across several CLI commands, picked by its target.
- **Core verbs:** the verbs always listed in the avatar's tool.
- **Found verbs:** verbs outside the core set, returned by `verbs.find` and callable for the rest of the turn.
- **Parity list:** the checked-in mapping from each in-scope CLI command to a verb, or the reason there isn't one.
- **Floor:** the set of reasons a call holds for you regardless of the avatar's judgment; see the entry-point spec.
- **Action rule:** a rule that lets a named verb run on a named target without holding, optionally limited by a pattern or condition.
- **Proposed rule:** a rule the avatar recorded that has no effect until you confirm it.
- **Pattern:** the tool or command prefix an approval rule covers.
- **Condition:** the target state a removal rule covers, such as merged.
- **Judgment rule:** a rule shown to the avatar every turn that settles the item kinds it names.
- **Unsolicited work:** a call that traces only to agent output, not to your words, the item that woke the avatar, or a rule.
- **Pass-through share:** the share of inbox items the avatar passed to you rather than settled, per week.

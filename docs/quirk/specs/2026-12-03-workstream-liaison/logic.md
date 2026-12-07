# Workstream liaison: one voice between you and the orchestrator

**Status:** Approved (2026-12-03) · Tech spec: authored (crosses main, renderer, shared, CLI and mobile)

## Status & amendments

**Amendments:**

- **2026-12-04 (avatar entry point, [spec](../2026-12-04-avatar-entry-point/logic.md)):** While an avatar is running, the liaison forwards each decision it passes to the avatar's inbox at once. It doesn't hold it in its own batch window, and doesn't send its own notification. The avatar's inbox batches across supervisors instead. Quirky holds the liaison's own notification only until the item's delivery deadline, then sends it to you directly. When the avatar is down or switched off, the liaison goes back to its own batch window and notifications, and anything held for the avatar goes to you at once. Settling, precedent, the floor and Reopen are unchanged. The avatar never settles a workstream decision on the liaison's behalf.

## Conceptual model

Workstreams ([#768](../2026-12-01-workstreams/logic.md)) put one agent, the orchestrator, between you and the work, and every worker question it can't settle reaches you as its own card and notification. A workstream now gains a **liaison**: a second agent session in the workstream folder that becomes your entry point. The orchestrator still runs the work (workers, branches, merges, draft PRs), but it talks to you only through the liaison, unless you step in.

The liaison does three things for you:

- It carries what you say to the orchestrator as directives, and summarizes the orchestrator's reports back to you.
- It settles a decision on its own only when you've already answered it in this workstream, or one of your standing rules covers it, and it shows you each one it settled.
- It gathers the decisions that do need you into batches, so you get one notification per batch instead of one per question.

Three pieces make that work:

- **The decision ledger**, a section of the workstream record. It holds every decision the orchestrator asks for: the question, options, the todos and workers it concerns, how it was settled (by you, or by the liaison from a precedent), the precedent used, and whether it was reopened. It also holds your standing rules.
- **The liaison protocol.** The liaison and orchestrator exchange typed messages on the workstream's existing mailbox. Each message has a kind (directive, report, decision request, decision answer, correction), a thread, the ids of what it concerns, and a few sentences of plain text. The ledger is the source of truth, and messages point at it.
- **The dashboard**, which replaces the workstream home. It puts the liaison chat beside four views: Decisions, Progress, Team and Delivery.

Quirky enforces the liaison's limits, not its prompt. Precedent comes only from this workstream's answers and your rules, the fixed floor always reaches you, a reopened precedent is never reused, the batch window holds, and only batches and milestones notify you. The worker link is unchanged from #768. Workers still ask the orchestrator, which now files a decision request instead of asking you directly.

## Data flow

**Starting.** Creating a workstream starts the orchestrator and the liaison together. The liaison greets you in the dashboard and confirms it has handed the brief to the orchestrator.

**You talk.** What you tell the liaison becomes a directive to the orchestrator, referencing the todos it touches. A "from now on…" statement becomes a standing rule, which you can also add or remove on the Standing rules screen.

**The orchestrator reports.** Progress and milestones arrive as reports. The liaison summarizes them in the chat, and milestones notify you as they do today.

**A decision is needed.** The orchestrator files a decision request and keeps working on anything it doesn't block. Quirky records it in the ledger, checks it against the floor, and wakes the liaison. The liaison then does one of two things:

- It settles the request by citing a precedent. Quirky accepts that only when the precedent is in this workstream's ledger, hasn't been retired, and the request isn't on the floor.
- It passes the request to you, rewritten as a decision with options.

Decisions passed to you wait in a short batch window, so related ones go out together. A decision goes out at once when no work in the workstream can move until you answer. Each batch sends one notification. Your answers go back on each decision's thread and wake the orchestrator.

**Reopening.** From Decision detail you pick a new answer. A correction goes to the orchestrator on the same thread, and the precedent the liaison relied on is retired. The orchestrator decides how to unwind work done on the old answer.

**Stepping in.** You can open the orchestrator like any member session and message it directly. Quirky copies what you said to the liaison, so its picture stays whole.

**Failure and restart.** If the liaison isn't running, decision requests reach you one at a time as escalation cards, as in #768, under a banner on the dashboard. A restarted liaison reads the ledger and the workstream docs before acting, so precedent and rules survive.

**Turning it off.** Each workstream has a liaison switch. It's on for new workstreams. Existing workstreams keep their #768 home until you turn it on. Turning it off restores the orchestrator chat as the home, and any pending decisions become escalation cards.

## Key decisions & rationale

- **The liaison is an agent session, and Quirky holds its authority.** Rewriting questions and matching precedent take judgment. Checking that a settlement is allowed doesn't, so Quirky does it on the ledger. A rule in a prompt is only a preference, and auto-approving classifiers miss real overreach (see Industry Insights).
- **Every settlement cites a precedent id.** The liaison can't settle a decision without naming a ledger entry Quirky can check. This blocks it from settling something new, or an old question in a new form, which is the "approved A, ran A′" failure the approval-laundering research describes.
- **Precedent stays inside one workstream.** A decision made in one ticket's context isn't silently reused in another. Reuse across workstreams only happens through a rule you state.
- **The ledger is the source of truth, and messages point at it.** The dashboard renders structured state instead of reconstructing chat, restarts lose nothing, and the message stream can't disagree with the record.
- **Typed envelope, plain body.** Quirky routes, batches and matches on the envelope while agents keep writing naturally. Evidence that strict schemas beat free text is mixed, so the body stays prose.
- **Only the liaison ↔ orchestrator link changes.** The worker side of #768 is untouched, which keeps this to one role, end to end. The ledger and protocol leave room for later roles.
- **The orchestrator never addresses you directly.** Its standing instructions route every decision and report through the liaison. You can still step in, and the liaison is told.
- **Fail open to today's behavior.** A broken liaison never leaves a blocked worker waiting. Decisions fall back to #768's escalation cards.
- **Older clients and remote hosts.** A client that doesn't know the liaison shows the orchestrator chat as the workstream home and pending decisions as escalations, and nothing errors. The ledger lives with the workstream record on the workstream's host, so remote clients read it the same way they read the record. Folder-workspace members behave as they do today.

## Behavior & scenarios

Examples use the ACME-412 "checkout tax" workstream from #768. Repo, ticket, worker and branch names are made up.

1. **SC-1 A batch of decisions reaches you**
   - **Given** the ACME-412 workstream with the liaison on, the rule "no new dependencies without asking", and tax-ui and tax-e2e working
   - **When** tax-ui asks to add decimal.js, and two minutes later the orchestrator asks whether to rename TaxLine to TaxRow across api and web
   - **Then** both reach you together in one batch with one notification; tax-ui's todo shows waiting on you; each answer goes back on its own thread and wakes the orchestrator; tax-ui unblocks
   - **Data before:** **Decision ledger**: 0 waiting on you; **Rule** "No new dependencies without asking"; **tax-ui**: working
   - **Walkthrough:**
     1. The orchestrator files decision request #8 "Add decimal.js to web?" (refs tax-ui)
     2. The liaison passes #8 to you, citing your rule; the batch window opens
     3. The orchestrator files #9 "Rename TaxLine → TaxRow?"; the liaison passes it to the same batch
     4. The window closes; you get one notification "2 decisions need you"
     5. You answer #8 "Write a local half-even helper" and #9 "Rename in both"
   - **Data after:** **Decision ledger**: ✓ #8 settled by you; ✓ #9 settled by you; 0 waiting; **tax-ui**: ✓ working, told to write the helper; **Notifications sent**: ✓ 1

2. **SC-2 Blocked work skips the batch window**
   - **Given** every worker is waiting on decision #8
   - **When** the liaison passes #8 to you
   - **Then** it goes out at once, without waiting for the window to close

3. **SC-3 The liaison settles a repeat from your answer**
   - **Given** on Tuesday you answered decision #3 "Skip the flaky e2e retry in CI?" with "Skip"
   - **When** the orchestrator files #7 asking the same thing for tax-e2e
   - **Then** the liaison settles #7 citing #3; a quiet "settled for you" line appears in the chat and in Decisions with Reopen; ✗ no notification is sent
   - **Data before:** **Decision #3**: settled by you, "Skip", Tue 11:02*
   - **Walkthrough:**
     1. The orchestrator files #7 "Skip the flaky e2e retry in CI?" (refs tax-e2e)
     2. The liaison settles #7 with "Skip", citing #3
     3. Quirky checks #3 is in this workstream, not retired, and #7 isn't on the floor
   - **Data after:** **Decision #7**: ✓ settled by the liaison, "Skip", precedent #3; **Notifications sent**: 0

4. **SC-4 The floor holds**
   - **Given** you once answered a similar scope question
   - **When** the orchestrator files #10 "Drop tax on gift cards from scope?"
   - **Then** #10 goes to you marked as a scope change, which always comes to you; ✗ if the liaison tries to settle it, Quirky refuses and it still goes to you
   - **Screen states:**

     | Element       | Shown                                               |
     | ------------- | --------------------------------------------------- |
     | Floor badge   | ✓ "Always comes to you · changes scope in brief.md" |
     | Settle option | ✗ no "settled for you" line for this decision       |

5. **SC-5 You reopen a settled decision**
   - **Given** decision #7 was settled by the liaison from precedent #3
   - **When** you reopen #7 and choose "Keep retrying"
   - **Then** a correction goes to the orchestrator on #7's thread; #3 is retired and never cited again; the orchestrator decides how to unwind the skipped retry
   - **Data before:** **Decision #7**: settled by the liaison, "Skip", precedent #3; **Decision #3**: active precedent
   - **Walkthrough:**
     1. You open #7 from Decisions and choose Reopen
     2. You pick "Keep retrying"
     3. The liaison sends a correction on #7's thread
     4. The orchestrator restores the retry step on web's `-2` branch*
   - **Data after:** **Decision #7**: ✓ settled by you, "Keep retrying", replaces the liaison's answer; **Decision #3**: ✓ retired; **Activity**: ✓ "Reopened #7"

6. **SC-6 A rule from chat**
   - **Given** the liaison is on
   - **When** you tell it "from now on, api work before web"
   - **Then** it records a standing rule, which appears on Standing rules and can be removed there; the orchestrator gets a directive to reorder its todos

7. **SC-7 The liaison goes down and comes back**
   - **Given** the liaison's session ends and can't be resumed
   - **When** the orchestrator files decision #11
   - **Then** #11 reaches you as a #768 escalation card under a "liaison isn't running" banner; when the liaison restarts it reads the ledger first, and your rules and precedent are unchanged
   - **Data before:** **Rules**: 3; **Precedents**: #3 active; **Liaison**: stopped
   - **Data after:** **Decision #11**: ✓ reached you as an escalation card; **Liaison**: ✓ running after restart; **Rules**: ✓ 3; **Precedents**: ✓ #3 active

8. **SC-8 You step into the orchestrator**
   - **Given** the liaison is on
   - **When** you open the orchestrator and tell it to pause tax-e2e
   - **Then** it pauses tax-e2e; Quirky copies your message to the liaison, whose next summary mentions it
   - **Screen states:**

     | Element       | Shown                                                                       |
     | ------------- | --------------------------------------------------------------------------- |
     | Breadcrumb    | ✓ "ACME-412 checkout tax / Orchestrator" links back to the dashboard        |
     | Composer hint | ✓ "Message the orchestrator directly… (the liaison sees what you say here)" |
     | Transcript    | ✓ protocol messages shown as compact rows (directive, decision request)     |

9. **SC-9 You answer a batch from your phone**
   - **Given** a batch of two decisions is waiting
   - **When** you open the notification on Quirky Mobile
   - **Then** the condensed dashboard shows the batch one card at a time; you answer both; the batch clears on every device

10. **SC-10 You turn the liaison off**
    - **Given** the liaison is on and decision #12 is waiting on you
    - **When** you switch it off for this workstream
    - **Then** the workstream home becomes the #768 orchestrator chat; #12 becomes an escalation card; the ledger and rules are kept for if you turn it back on

11. **SC-11 An older client sees the #768 workstream**
    - **Given** a desktop or mobile build that predates the liaison, connected to a workstream with the liaison on
    - **When** you open the workstream
    - **Then** the home is the orchestrator chat, decisions waiting on you appear as escalations, and nothing errors

## Screens

The signed-off mock (v1) is [`mock/mock.html`](mock/mock.html), with the inventory in [`mock/screens.md`](mock/screens.md) and the review history in [`mock/review.json`](mock/review.json). It shows layout and flow in a neutral style. The build uses the app's own components and tokens and never lifts mock code.

Acceptance:

- [ ] Workstream dashboard, default: matches mock (header with ticket, branch and liaison switch; status strip; liaison chat; Decisions, Progress, Team and Delivery)
- [ ] Workstream dashboard, needs you: matches mock (decision batch in the chat with answers; amber status; waiting decisions listed)
- [ ] Workstream dashboard, liaison down: matches mock (banner; decisions as escalation cards)
- [ ] Workstream dashboard, empty: matches mock (liaison greeting)
- [ ] Decision detail, settled by liaison: matches mock (request, settlement with precedent, Reopen, thread)
- [ ] Decision detail, reopened: matches mock (your answer, replaced answer, retired precedent)
- [ ] Decision detail, floor: matches mock (always-comes-to-you badge)
- [ ] Standing rules, default: matches mock (your rules, add, fixed floor)
- [ ] Standing rules, empty: matches mock
- [ ] Orchestrator (stepped in), default: matches mock (breadcrumb, composer hint, protocol rows)
- [ ] Quirky Mobile dashboard, default: matches mock (status summary, liaison chat)
- [ ] Quirky Mobile dashboard, needs you: matches mock (one decision card at a time)

Open questions from the inventory's gaps (mocked elements with no existing component):

- Dashboard header with liaison switch: extend the #768 workstream header, or a new header?
- Status strip: a new component, or the #768 roll-up rendered larger?
- Decision batch in the chat: a new transcript row kind, or an extension of the ask card that #768 escalations use?
- Settled-for-you list and its quiet chat line: new rows, or activity rows with a decision glyph?
- Team card: reuse the panel's Sessions list with AgentStateDot, or a new card?
- Delivery card: new; no existing component shows per-repo branch, PR and check state together.
- Liaison-down banner: reuse the #768 orchestrator-restarting notice?
- Decision detail (request, settlement, thread): a new sheet.
- Standing rules list and floor list: new.
- Orchestrator composer hint and protocol rows: extend the member composer hint and activity rows from #768?
- Mobile status summary, decision cards and liaison chat: new mobile surfaces.

## Scope & non-goals

**In scope:**

- The liaison session: start, resume, restart and standing instructions
- The decision ledger and standing rules
- The liaison ↔ orchestrator protocol: directive, report, decision request, decision answer, correction
- The fixed floor, precedent checks, Reopen and retirement
- The batch window and one notification per batch
- The dashboard replacing the workstream home, plus Decision detail, Standing rules and the stepped-in orchestrator
- The condensed mobile dashboard
- The per-workstream liaison switch
- Fail-open fallback and older-client degradation

**Non-goals:**

- Changing the orchestrator ↔ worker protocol
- Precedent across workstreams, beyond rules you state
- A configurable floor
- Other team roles (product-owner gate, engineering-manager signals, ceremonies, rosters)
- Liaison handling of questions outside workstreams
- Posting to Jira or Slack on your behalf
- Token budgets for the liaison
- Creating or closing workstreams on mobile (unchanged from #768)

## Decisions Locked

**Purpose and scope**

- The problem being solved is too many interruptions from a workstream
- v1 is one role, end to end, built so later roles can slot in
- The role is a liaison that batches and rewrites decisions, and settles only questions you've already answered or a rule covers
- The liaison handles workstream decisions only
- New workstreams get a liaison, each workstream has an off switch, and existing workstreams keep their #768 home until you turn it on
- Success means fewer interruptions per workstream, no unwelcome surprises, the dashboard being enough to run a workstream, and quick unblocking from your phone

**The liaison**

- It is its own agent session, and your entry point into the workstream; it talks to the orchestrator for you
- If it can't run, decisions reach you as #768 escalation cards
- You can step into the orchestrator like a worker, and what you say there is copied to the liaison

**Authority**

- Precedent is your answers in this workstream plus standing rules you give it
- A fixed floor always reaches you: actions outside the workstream that Quirky asks you to approve, changes to scope or acceptance criteria, and anything marked irreversible
- Reopening sends a correction on the decision's thread and retires the precedent used

**Timing**

- Decisions for you wait in a short batch window, and go out at once when nothing can move without you
- One notification per batch plus milestones; settled-for-you decisions never notify

**Protocol**

- The protocol covers the liaison ↔ orchestrator link only
- Messages are a typed envelope (kind, thread, references) with a short plain-language body
- Decisions travel as threaded requests, and the orchestrator keeps working on anything they don't block

**Surface**

- A single, visual dashboard with the liaison chat embedded replaces the workstream home
- It shows Decisions, Progress, Team and Delivery
- Mobile gets a condensed dashboard, with decisions and the liaison chat first
- Settled-for-you decisions show in the dashboard with their precedent and Reopen

**Approach**

- A decision ledger in the workstream record, plus typed envelope messages on the orchestration mailbox
- UX review: signed off at mock v1

## Industry Insights

- **Role definitions and an independent checker move results, and role names don't.** Tightening role specs raised ChatDev's success 9.4%, and a verifier added 15.6%. ([MAST](https://arxiv.org/html/2503.13657v3))
- **Oversight has a capacity.** Past it, reviewer reliability drops, and flooding a reviewer with routine escalations is itself an attack. That result comes from a simulation with an assumed fatigue curve. ([arXiv 2606.08919](https://arxiv.org/html/2606.08919))
- **Repeat reviewers drift toward approving.** Across 11,429 reviews of agent PRs, approvals rose and change requests halved. The authors can't tell habituation from earned trust. ([arXiv 2606.22721](https://arxiv.org/html/2606.22721v1))
- **Notify, question, review.** Ambient agents separate flagging an event, asking instead of guessing, and reviewing a proposed action. Chat notifications got lost, which pushed LangChain to an inbox. ([LangChain](https://www.langchain.com/blog/introducing-ambient-agents))
- **Auto-approvers miss real overreach.** Claude Code's auto-mode classifier had 0.4% false positives but missed 17% of real overeager actions. ([Anthropic](https://www.anthropic.com/engineering/claude-code-auto-mode))
- **Approval laundering.** A harness can execute an action other than the approved one. A keyed approval token stopped delegation laundering but not argument laundering. ([arXiv 2609.38983](https://arxiv.org/abs/2609.38983))
- **Task list plus mailboxes.** Claude Code agent teams pair a shared task list with per-agent JSON mailboxes. Malformed entries are dropped while valid ones still deliver. ([Claude Code agent teams](https://code.claude.com/docs/en/agent-teams))
- **Typed vs free-text messages is a mixed result.** In one benchmark, free text helped 7 of 11 models, and strict typing produced heavy duplication for one model. ([CypherMAS](https://arxiv.org/html/2611.33242))
- **Well-formed isn't the same as understood.** A revived FIPA performative registry notes that typed messages don't guarantee shared meaning. ([arXiv 2511.19699](https://arxiv.org/pdf/2511.19699))
- **Shared state fails through stale reads and lost writes.** Locks stall long inference, and optimistic concurrency discards work. ([CoAgent](https://arxiv.org/abs/2606.15376)) A version check on each write is usually enough, though that claim is from a blog and unverified. ([123ofai](https://123ofai.com/articles/blocks/shared-memory))
- **Context is lost across agents.** Agents that can't see each other's decisions act on conflicting assumptions. Every handoff should carry the decisions that matter. ([Cognition](https://cognition.com/blog/dont-build-multi-agents))
- **Multi-agent runs cost about 15x chat tokens.** ([Anthropic, multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system))

No study tested a human-facing liaison agent directly.

## Deferred Ideas

- Other roles from the exploration: a product-owner gate before draft PRs, engineering-manager signals from the supervisor, review and retro ceremonies, and role rosters
- Precedent shared across workstreams of the same project
- A per-workstream configurable floor
- A liaison that faces the real team (Jira status, Slack updates, questions to the real product owner)
- Extending the protocol to the orchestrator ↔ worker link
- `[tech-spec]` Where the ledger lives in the workstream record, and how it reaches mobile and remote clients across mixed versions
- `[tech-spec]` How the new message kinds join the orchestration mailbox's message types, and their compatibility with older runtimes
- `[tech-spec]` How the liaison session starts, resumes and restarts, reusing the orchestrator's restart path
- `[tech-spec]` The CLI verbs the liaison and orchestrator use (decision request, settle, answer, rule)
- `[tech-spec]` The batch window's length, and how "nothing can move without you" is detected
- `[tech-spec]` How a decision gets marked irreversible when the worker's question says so, given the worker link is unchanged
- `[tech-spec]` How "from now on" statements are recognized as rules

## Glossary

- **Liaison:** the workstream's human-facing agent session and your entry point. It talks to the orchestrator for you.
- **Decision ledger:** the workstream record's list of decision requests, their settlements, and your standing rules.
- **Decision request:** the orchestrator asking for a choice, with options and the todos and workers it concerns.
- **Settlement:** how a decision was answered, by you or by the liaison citing a precedent.
- **Precedent:** an earlier settlement by you, or one of your standing rules, in this workstream.
- **Standing rule:** an instruction you gave the liaison that applies to future decisions in this workstream.
- **Floor:** the fixed kinds of decision that always reach you: actions outside the workstream that Quirky asks you to approve, scope or acceptance changes, and anything marked irreversible.
- **Batch window:** the short wait during which decisions bound for you are gathered into one batch.
- **Reopen:** replacing a settlement with your own answer, which retires the precedent it used.
- **Directive:** the liaison's instruction to the orchestrator, on your behalf.
- **Report:** the orchestrator's progress or milestone update to the liaison.
- **Correction:** the message that replaces a reopened decision's answer.
- **Dashboard:** the workstream's home screen, with the liaison chat plus Decisions, Progress, Team and Delivery.

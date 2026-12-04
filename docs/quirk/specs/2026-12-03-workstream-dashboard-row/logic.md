# Workstream dashboard row: one row, three tabs, the liaison in front

**Status:** Approved (2026-12-03) · Tech spec: authored (crosses main, renderer, shared, CLI and mobile)

## Status & amendments

**Amendments:** none yet.

## Conceptual model

The liaison spec ([#789](../2026-12-03-workstream-liaison/logic.md)) made the liaison your entry point into a workstream. The sidebar still says otherwise, though. Each workstream's child row is labeled **orchestrator** and opens the orchestrator's chat. The dashboard sits behind the workstream's header row, and the liaison has no row or tab of its own. This change makes the sidebar match the model.

- **The dashboard row.** Each workstream's orchestrator row becomes a **dashboard** row. Clicking it, or the workstream's header row, opens the dashboard view on its Dashboard tab.
- **The switcher.** The dashboard view has three fixed tabs: **Dashboard**, **Liaison**, and a muted **Orchestrator** at the far end. You can't close, reorder or split them. The orchestrator and liaison sessions live only here. They leave the home workspace's tab bar.
- **The summary.** The liaison keeps a three-part summary at the top of the Dashboard: Where things stand, Next, and Risks. The summary is the only thing on the dashboard that an agent writes. The status strip and the Decisions, Progress, Team and Delivery cards stay derived from the workstream record, as in #789.
- **The docked composer.** The Dashboard has an "Ask the liaison" composer at its bottom, with the liaison's latest message above it. You can steer the workstream without leaving the page.

The orchestrator stays one click away for stepping in. Nothing nudges you toward it.

## Data flow

**Opening a workstream.** The dashboard row, the header row, a decision-batch notification, and "home" navigation from a member workspace all open the dashboard view on the Dashboard tab. Links that opened the orchestrator chat in #789 (the Team card, the header's orchestrator button) now open the Orchestrator tab in the switcher.

**Talking.** What you type in the docked composer or the Liaison tab goes to the liaison session. What you type in the Orchestrator tab goes to the orchestrator and is copied to the liaison, as in #789.

**The summary is written.** After each orchestrator report or milestone, and whenever you ask, the liaison rewrites the summary through a dedicated command that takes all three parts. Quirky stores each rewrite as a new version on the workstream record, beside the decision ledger. Each version records its time and its reason: first report, report, milestone, or you asked. A rewrite identical to the current version isn't stored.

**The summary is read.** Every client reads the summary from the workstream record on the host that owns the workstream: local desktop, remote desktop, and Quirky Mobile. Each client compares the newest summary version with the newest orchestrator report and with the liaison's state to pick the stamp:

- **Fresh** shows the summary's age.
- **Behind** means a report arrived after the summary was written.
- **Stale** means the liaison isn't running.

**Seeing changes.** The workstream stores a seen marker, the summary version you last marked seen. Parts that changed since that version are highlighted until you choose Mark seen. The marker is synced, so clearing it on one device clears it on all of them.

**The row's status.** The dashboard row shows one signal, chosen in this order:

1. An amber count of decisions waiting on you, escalations included.
2. A red mark when the liaison is on but not running.
3. A spinner while any session in the workstream is working.
4. Nothing.

## Key decisions & rationale

- **A fixed switcher, not tabs in the tab bar.** The row always means the same three things. Pinned tabs would sit beside every terminal and file opened in the home workspace, and they can still be closed or unpinned.
- **The orchestrator recedes but stays visible.** It's the last tab, with a muted label, and it opens straight in with #789's "the liaison sees what you say here" hint. Hiding a supervising agent costs trust when the front agent misbehaves (see Industry Insights), so the way in stays one click away.
- **One place per session.** The orchestrator and liaison leave the home tab bar. Two ways into the orchestrator would undercut the liaison as the front door.
- **The liaison writes one bounded section.** Everything else on the Dashboard is derived from records, so the agent can't misreport todos, sessions or PRs. Research on agent-written status shows drift and invented data.
- **The summary is a versioned record, not a file or a chat message.** It has one writer, a shape Quirky enforces, history for free, and phones and remote hosts read it the same way they read the ledger. A `status.md` file invites other writers, and agents tend to trust stale files. A summary held in chat messages would be lost with the transcript.
- **The age stamp carries the trust.** Typed fields don't make content true. The behind and stale states tell you when to discount the summary.
- **You change the summary by telling the liaison.** One author keeps the liaison's picture and the page in step.
- **Same shape whether the liaison is on, off or down.** Every workstream has the same row and tabs, so you never have to work out which kind of workstream you're looking at. Only a host that predates the liaison keeps the old orchestrator row, because it has no dashboard to show.
- **Nothing you type is rerouted.** While the liaison is down, the composer becomes Restart liaison. Messages never silently reach a different agent.
- **Mixed versions degrade quietly.** The row and switcher are client-side. A host with the liaison but without the summary shows everything except the summary card. A client that predates this change shows its #789 dashboard and ignores the summary record.

## Behavior & scenarios

These examples use the QRK-47 "Group chat" workstream. It has the workers group-chat-api and group-chat-ui. Decision numbers, PRs and times are illustrative.

1. **SC-1 Opening a workstream lands on the Dashboard**
   - **Given** QRK-47 with the liaison on
   - **When** you click its dashboard row
   - **Then** the dashboard view opens on the Dashboard tab, with the switcher showing Dashboard, Liaison and a muted Orchestrator. ✗ The right panel doesn't change. ✗ No orchestrator or liaison tab appears in the home workspace's tab bar.
   - **Screen states:**

     | Element              | Shown                                                    |
     | -------------------- | -------------------------------------------------------- |
     | Sidebar row          | ✓ "dashboard", selected                                  |
     | Switcher             | ✓ Dashboard active; Liaison; Orchestrator muted, far end |
     | Summary              | ✓ three parts with "liaison · updated 12m ago"*          |
     | Docked composer      | ✓ "Ask the liaison…" with the liaison's latest message   |
     | Workstream docs card | ✓ brief.md, plan.md, log.md                              |

2. **SC-2 The row tells you whether to look**
   - **Given** QRK-47 in each of four situations
   - **When** you look at the sidebar
   - **Then** the dashboard row shows one signal, in priority order:
     - (a) two decisions waiting on you: ✓ an amber "2";
     - (b) the liaison on but not running, nothing waiting: ✓ a red mark;
     - (c) nothing waiting, group-chat-ui working: ✓ a spinner;
     - (d) all idle: ✓ nothing.

3. **SC-3 The summary updates after a report**
   - **Given** the summary was last written at 10:15 and you marked it seen then
   - **When** the orchestrator reports at 11:47 that group-chat-api merged
   - **Then** the liaison rewrites the summary as a new version. The Where things stand and Next parts are highlighted as changed, with "2 changes since you looked" and Mark seen. The stamp reads fresh.
   - **Data before:** **Summary v2** (10:15*, you asked): Where things stand "API endpoints in review"; Next "Merge the API PR"; Risks "Ordering after a reconnect isn't tested yet"; **Seen marker**: v2
   - **Walkthrough:**
     1. The orchestrator files a report: group-chat-api merged, PR #801*
     2. Quirky wakes the liaison, and the stamp shows behind until it rewrites
     3. The liaison writes all three parts with the summary command
     4. Quirky stores v3 with reason "report" and time 11:48*
   - **Data after:** **Summary v3** (11:48*, report): ✓ Where things stand "Message model and API merged (PR #801)"; ✓ Next "Open the UI PR once you answer #5"; Risks unchanged; **Seen marker**: v2, ✓ 2 parts highlighted

4. **SC-4 Marking seen clears every device**
   - **Given** summary v3 with two highlighted parts on desktop and on your phone
   - **When** you choose Mark seen on your phone
   - **Then** the highlights clear on the phone and on desktop, and both show "Up to date"
   - **Data before:** **Seen marker**: v2; **Summary**: v3
   - **Data after:** **Seen marker**: ✓ v3; desktop ✓ no highlights; phone ✓ no highlights

5. **SC-5 A stamp you can trust**
   - **Given** summary v3 written at 11:48*
   - **When** you open the Dashboard
   - **Then** the stamp shows:
     - (a) no newer report and the liaison running: ✓ "liaison · updated 12m ago";
     - (b) an orchestrator report at 12:20* not yet summarized: ✓ amber "behind a newer orchestrator report";
     - (c) the liaison stopped: ✓ red "liaison isn't running · last updated 2h ago".

6. **SC-6 You correct the summary through the liaison**
   - **Given** the Risks part reads "Ordering after a reconnect isn't tested yet"
   - **When** you type "the reconnect test landed, drop that risk" in the docked composer
   - **Then** the message goes to the liaison, which writes a new version with Risks empty and reason "you asked". ✗ The summary has no inline edit control.

7. **SC-7 Summary history**
   - **Given** summary versions v1, v2 and v3
   - **When** you choose History on the summary
   - **Then** a sheet lists v3, v2 and v1, newest first, each with its time and reason, and shows what changed in it inline. Closing the sheet returns you to the Dashboard. History doesn't appear until a second version exists.

8. **SC-8 A new workstream**
   - **Given** QRK-47 was just created, and the orchestrator hasn't reported yet
   - **When** you open the Dashboard
   - **Then** the summary reads "The liaison writes a summary after the orchestrator's first report". The docked composer shows the liaison's greeting.

9. **SC-9 Stepping into the orchestrator**
   - **Given** the liaison is on
   - **When** you choose the Orchestrator tab and tell it to pause group-chat-ui
   - **Then** the tab opens straight in, with the hint "Message the orchestrator directly… (the liaison sees what you say here)". Your message reaches the orchestrator and is copied to the liaison, as in #789. Clicking the dashboard row afterwards still opens the Dashboard tab.

10. **SC-10 The liaison is off**
    - **Given** QRK-47 with the liaison switched off, and two decisions waiting
    - **When** you open the dashboard row
    - **Then** the row still reads dashboard, with an amber "2". The Liaison tab reads "Liaison · off". The Dashboard shows the two decisions as escalation cards and no summary. The docked composer and the Liaison tab say the liaison is off and offer Turn on. Your rules, decisions and summary versions are kept.

11. **SC-11 The liaison goes down**
    - **Given** the liaison is on and its session has stopped
    - **When** you open the Dashboard
    - **Then** #789's banner and escalation cards show, and the summary stamp is red. The composer is replaced by Restart liaison and a link to the Orchestrator tab. ✗ Nothing you type is sent to another agent.

12. **SC-12 Hosts and clients on other versions**
    - **Given** QRK-47 on a host in one of three version situations
    - **When** you open it
    - **Then**:
      - (a) the host predates the liaison: ✓ the row reads orchestrator and opens the orchestrator chat, as today;
      - (b) the host has the liaison but predates the summary: ✓ the row, switcher and tabs all work, ✓ there's no summary card, ✗ no error or placeholder appears;
      - (c) your client predates this change: ✓ it shows its #789 dashboard, ✓ it ignores the summary.

13. **SC-13 Running it from your phone**
    - **Given** a batch of two decisions is waiting
    - **When** you open the batch notification on Quirky Mobile
    - **Then** the workstream screen opens on the Dashboard segment of a Dashboard / Liaison / Orchestrator control. It shows the summary with its stamp, the status line, the first decision card, and an Ask the liaison composer. ✗ The member strip has no orchestrator chip.

14. **SC-14 Reaching the workstream folder**
    - **Given** you opened a terminal in QRK-47's home workspace earlier
    - **When** you choose Open folder in the dashboard header
    - **Then** the home workspace comes forward with its terminal. The orchestrator and liaison aren't in its tab bar.

## Screens

The signed-off mock (v1) is [`mock/mock.html`](mock/mock.html), with the inventory in [`mock/screens.md`](mock/screens.md) and the review history in [`mock/review.json`](mock/review.json). The mock shows layout and flow in a neutral style. The build uses the app's own components and tokens, and never copies mock code. The Open folder action (SC-14) was added in design and isn't in the mock.

Acceptance:

- [ ] Dashboard tab, default: matches mock (dashboard row selected; switcher; summary with change highlights and Mark seen; status strip; Decisions, Progress, Team, Delivery, Workstream docs; docked composer with latest reply)
- [ ] Dashboard tab, needs you: matches mock (amber count on row; behind stamp; decisions waiting)
- [ ] Dashboard tab, empty: matches mock (no-summary-yet line; liaison greeting above composer)
- [ ] Dashboard tab, liaison off: matches mock (Liaison · off; escalation cards; no summary; Turn on in the composer)
- [ ] Dashboard tab, liaison down: matches mock (banner; red stamp; escalation cards; Restart liaison in the composer)
- [ ] Liaison tab, default: matches mock (transcript; decision batch in chat; composer)
- [ ] Liaison tab, liaison off: matches mock (off notice with Turn on)
- [ ] Liaison tab, liaison down: matches mock (dimmed transcript; Restart liaison)
- [ ] Orchestrator tab, default: matches mock (muted tab; protocol rows; composer hint)
- [ ] Orchestrator tab, restarting: matches mock (status dot on the tab; restarting notice)
- [ ] Summary history, default: matches mock (versions newest first with time, reason and inline changes)
- [ ] Host without liaison support, default: matches mock (orchestrator row and chat)
- [ ] Quirky Mobile workstream, default: matches mock (segmented control; summary; status; composer)
- [ ] Quirky Mobile workstream, needs you: matches mock (one decision card at a time)

Open questions from the inventory's gaps (mocked elements with no existing component):

- Summary card, stamp and change highlights: a new card, or the #789 Card with new header slots?
- History diff: new, inside the existing Sheet?
- Workstream docs card: lift the file links out of WorkstreamPanel, or a new card?
- Docked composer and latest-reply line: reuse the ChatSession composer outside its transcript, or a new compact composer?
- Liaison-off notice: extend the #789 liaison-disabled notice, or a new one?
- Mobile summary, composer and orchestrator hint: new mobile surfaces, or extensions of WorkstreamDashboardScreen?

## Scope & non-goals

**In scope:**

- The dashboard row and its status signal
- The fixed three-tab switcher, and the orchestrator and liaison leaving the home tab bar
- The docked composer and latest-reply line
- The Workstream docs card and the Open folder action
- The summary record: the liaison's summary command, versions and history, the stamp states, and the synced seen marker
- Behavior when the liaison is off or down, and on mixed versions
- The Quirky Mobile segmented control

**Non-goals:**

- Changing the decision ledger, batching, floor or rules behavior; only where they render moves
- Changing worker rows or worker sessions
- A cross-workstream overview
- Liaison authority beyond writing the summary; it still can't add todos, start workers or attach members
- Inline editing of the summary

## Decisions Locked

**Sidebar and tabs**

- The workstream's orchestrator row is renamed dashboard and holds Dashboard, Liaison and Orchestrator tabs
- The liaison is the primary way into a workstream; the Orchestrator tab is rarely used
- The tabs are a fixed switcher inside the dashboard view: no close, reorder or splits
- The Dashboard keeps a docked "Ask the liaison" composer with the latest reply; the full transcript lives in the Liaison tab
- Clicking the row always opens the Dashboard tab
- Row status: needs-you count first, then working, then idle

**What the liaison writes**

- One summary section above the derived cards, stamped with its age
- Three fixed parts: Where things stand, Next, Risks
- Rewritten after orchestrator reports and milestones, and when you ask
- Changes since you last looked are highlighted, and past versions are kept
- You change it only by telling the liaison

**The orchestrator**

- The Orchestrator tab is last and muted, always visible, with a status dot only when restarting or stopped
- It opens straight in with #789's composer hint
- Orchestrator and liaison sessions live only in the switcher, not the home tab bar
- The row leaves the right panel alone; the brief, plan and log links move onto the Dashboard

**Fallbacks and mobile**

- Liaison off: same row and tabs, Turn on in the Liaison tab and composer, escalation cards, no summary
- Liaison down: banner, stale-marked summary, Restart liaison in place of the composer, nothing rerouted
- A host without liaison support keeps today's orchestrator row
- Mobile gets the same three tabs as a segmented control

**Purpose and scope**

- Success: status readable at a glance, a workstream finishes without opening the Orchestrator tab, one obvious place to click, runnable from the phone
- Out of scope: a cross-workstream overview, new liaison authority, ledger behavior, worker rows

**Approach**

- The summary is a versioned record on the workstream, written by a liaison command and read like the ledger
- UX review: signed off at mock v1

## Industry Insights

- **Agent-built dashboards can show invented data.** One builder's first agent-made dashboard showed hallucinated data because the agent couldn't reach the real APIs. Read state from system records, not agent prose. ([r/AI_Agents](https://www.reddit.com/r/AI_Agents/comments/1rtybk7/i_spent_40_minutes_every_morning_figuring_out/), from a search snippet)
- **Every status needs an age, and missing isn't the same as stale.** One design marks status stale after 24h on the server clock and shows a missing file as unknown. ([ulric.studio](https://ulric.studio/insights/a-status-file-per-bot))
- **Green means the process ran, not that the output is right.** Liveness checks say nothing about correctness. ([AgentCenter](https://www.agentcenter.cloud/blogs/the-false-comfort-of-green-status-lights))
- **Keep the sessions people talk to separate from background workers.** Mixed lists lose the few sessions a person actually talks to, and an orchestrator works better as a coordination layer than as another worker tab. ([herdr-web-ui #1369](https://github.com/devswha/herdr-web-ui/issues/1369), [agent-orchestrator #4513](https://github.com/OrchestratorInc/agent-orchestrator/issues/4513))
- **Tab sprawl pushes users off the intended path.** "Which tab was Claude?" Users bypass tools that add friction. ([DEV](https://dev.to/asheshgoplani/how-to-manage-multiple-claude-code-gemini-and-codex-sessions-in-one-terminal-1dci), [DEV](https://dev.to/demivalerith/parallel-coding-agents-need-handoffs-not-more-terminals-71d))
- **Use a small status set, with needs-input as its own state.** Linear asks agents to show thinking, waiting for input, executing or finished. ParallelPilot cards use running, needs attention, and pending review. ([Linear](https://linear.app/developers/aig), [arXiv 2609.33113](https://arxiv.org/pdf/2609.33113))
- **Awareness rose; control didn't.** In a 16-person study, status cards raised awareness of agents needing input from 3.63 to 6.19 out of 7, but perceived control barely moved. Cards need a path from the summary to the evidence. ([arXiv 2609.33113](https://arxiv.org/pdf/2609.33113))
- **Typed fields help validation, not truth.** A closed schema catches malformed status, but `status: "pass"` without evidence is "just a shorter guess." ([DEV](https://dev.to/ruixuan_jiang_663eb75f3fa/your-agents-free-text-output-is-an-api-you-never-designed-3mb9))
- **Agents trust stale files.** Claude Code followed a stale instruction file over the code in 86.4% of 320 runs, and Codex CLI in 93.9%. Shared progress files break when two writers touch them. ([arXiv 2610.30571](https://arxiv.org/html/2610.30571v1), [STATUS.md for multi-agent work](https://igortkanov.com/status-md-for-multi-agent-work/))
- **State derived from a message stream is noisy and hard to catch up on.** Linear derives session state from the latest activity, so tool-call noise can become the "latest". Rebuilding a read model from events can fail to converge. ([Linear](https://linear.app/developers/agent-interaction), [Event-Driven.io](https://event-driven.io/en/rebuilding_read_models_skipping_events/))
- **A status written only by one function, plus a ledger, is the common compromise.** ([DEV](https://dev.to/parallaxis_innovatio/audit-ready-state-machines-replacing-mutable-status-columns-with-append-only-event-ledgers-1b30))

Most sources are practitioner posts and preprints. No study tested an agent-written workstream summary directly.

## Deferred Ideas

- `[tech-spec]` Where the summary versions and the seen marker live in the workstream record, how many versions are kept, and how they reach mobile and remote clients
- `[tech-spec]` The capability flag a host advertises for summary support, and how clients without it hide the card
- `[tech-spec]` The liaison's summary command and the preamble change that tells it when to rewrite
- `[tech-spec]` How the switcher renders the existing liaison and orchestrator sessions outside the home tab bar, and how existing workstreams' tabs migrate
- `[tech-spec]` How "behind" is detected (newest report time against newest summary time)

## Glossary

- **Dashboard row:** the workstream's child row in the sidebar, formerly the orchestrator row.
- **Switcher:** the fixed Dashboard, Liaison and Orchestrator tabs in the dashboard view.
- **Summary:** the liaison's three-part brief at the top of the Dashboard: Where things stand, Next, Risks.
- **Summary version:** one stored rewrite of the summary, with its time and reason.
- **Stamp:** the summary's age and trust state: fresh, behind or stale.
- **Seen marker:** the summary version you last marked seen, synced across devices.
- **Docked composer:** the "Ask the liaison" input at the bottom of the Dashboard tab.
- **Escalation card:** a #768 card for a decision that reaches you directly because the liaison is off or down.

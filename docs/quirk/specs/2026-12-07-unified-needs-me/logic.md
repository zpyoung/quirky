# Needs you: one place for everything waiting on you

**Status:** Approved (2026-12-07) · Tech spec: authored, [tech.md](tech.md) (gate fired: crosses main, renderer, shared, mobile and remote RPC)

## Status & amendments

**Amendments:**

- **2026-12-07 (tech-spec feasibility, accepted by you):**
  - Permission prompts answer in the row only where Quirky has an answer channel: native chat approvals and Quirky's own approval asks. A permission prompt from an agent running in a terminal (Claude Code, Codex in a PTY) still counts and alerts, shows the command, and offers Go to terminal instead of Allow and Deny.
  - Updates never alert, including today's agent-finished and terminal-bell notifications. Those two notifications stop on desktop and phone, and their settings toggles are removed.

## Why this exists

Today what needs you is spread over at least six places. The avatar's inbox covers asks, workstream decisions and escalations, Heimdall approvals, loop caps and failures, but it exists only while the avatar runs, and the avatar is off by default. The Needs-you sidebar view filters worktrees (waiting, unread, checks failing) but holds no item text or answers. The titlebar asks badge and Questions panel cover asks only. The Activity feed covers agent state changes. The workstream rollups from #802 count orchestrator and liaison questions. OS and phone notifications follow their own per-source settings. Permission prompts, brainstorm gates and CI failures never reach the avatar's inbox at all.

The result is three counts that disagree and a habit of scanning the sidebar, tabs and titlebar to find what's stuck. This spec replaces that with one list that's always on, on desktop and phone, and that the avatar reads from instead of owning.

## Conceptual model

**Needs you** is one list per person of everything Quirky's work is waiting on you for, plus the updates worth a look. It is backed by an **attention ledger** that lives on each Quirky host and runs whether or not the avatar is on.

Every entry is an **item**. An item has:

- **A kind**, which makes it either _blocking_ (work waits until you act) or an _update_ (something happened).
- **An origin**: host, project, worktree or folder, workstream or loop, and agent. The panel row prints this path.
- **A wait start**, which orders blocking items oldest first and drives the wait-time column.
- **An answer shape**: options (asks, decisions), allow or deny (permission prompts), approve or reject (approvals), or none (items that need their source, like a brainstorm step or a red PR).
- **A floor flag** for irreversible or scope-changing items, which puts the trust surface in front of the controls.
- **A resolution** once it leaves: the answer, and who gave it (you on desktop, phone or terminal; the avatar; one of your rules; or the source withdrawing it).

**Blocking kinds:** asks, workstream decisions and escalations, a blocked orchestrator or liaison chat, Heimdall approvals and escalations, loop caps and pauses, agent permission prompts, and a native chat or brainstorm step waiting on you.

**Update kinds:** an agent or chat finished and you haven't looked, CI failing on a PR from one of your worktrees, a loop, workstream, watcher or automation reaching an end state (whoever started it), and a PR ready to merge or merged.

**The count** in the titlebar and on the phone tab is the number of blocking items the avatar isn't holding, across every host Quirky has contact with. Nothing else counts.

**The avatar is a reader, not the owner.** When it runs, it sees the same items, can hold blocking ones for its batch window (shown as _Avatar is on it_, not counted), and can settle the kinds your rules already let it settle. Its pane shows the same items in the same states.

## Data flow

Each source writes an item to its host's ledger when it starts waiting on you, and resolves it when the wait ends for any reason: you answered, the agent was stopped, the ask timed out, the worktree was deleted, checks went green. A source that raises the same thing again (CI still red after a new push, a permission prompt asked again) updates its existing item instead of adding a second one.

Everything that shows or acts on items subscribes to the ledger: the desktop panel in every window, the phone tab, paired desktops viewing a remote host, the avatar, and notification delivery. Because they all read one item by one ID, an answer from any of them resolves it everywhere. Notification delivery sends at most one alert per blocking item, when it first becomes counted: straight away with the avatar off, or when the avatar passes it on or its deadline passes with the avatar on. Updates never alert, including the agent-finished and terminal-bell notifications that exist today. Per-source mutes in notification settings still apply to blocking items.

Opening an update's source clears it with the same signal that clears a worktree's unread dot today. Resolved and cleared items move to **Recent** for 7 days, then drop.

**Mixed versions.** A paired host on an older Quirky has no ledger. The panel shows only its pending asks, through today's ask stream, under a banner naming the host and its version. An older phone app keeps today's screens and pushes. A newer phone app talking to an older host shows the same banner. A host Quirky has lost contact with shows a warning banner with the last contact time; its items return when it reconnects, and the banner says work on it may still be running.

**Folder workspaces** produce the same items with a folder as the origin. PR and CI update kinds don't arise for them.

**What it replaces.** The titlebar asks badge, the Activity badge and page, and the Questions panel are retired. Sidebar status glyphs, tab dots and the Needs-you worktree filter stay, and the filter's "waiting" reason always agrees with the panel.

## Key decisions & rationale

- **One ledger on the host, always on.** The four success criteria (the count is true, nothing blocking lives elsewhere, one place on desktop and phone, never asked or alerted twice) only hold by construction when every surface reads the same item by the same ID. A derived view can't keep history or agree across devices. A split model, stored for blocking and derived for updates, is where stale and double items came from in the systems researched.
- **The avatar reads, it doesn't own.** The avatar is off by default, so the place you look can't depend on it. When it runs, holding and settling become states on the item instead of a second list.
- **Blocking items and updates share a place but not a count.** People stop reading prompts closely as volume climbs, so only blocking items count and alert.
- **Blocking items can't be snoozed or dismissed.** If work waits on it, it stays. You clear it by answering, or by cancelling at the source from the row menu, so the count always means real blocked work.
- **Inline for choices, a trust surface for the irreversible.** Asks, decisions, approvals and permission prompts answer in the row because they're small and frequent, wherever Quirky can deliver the answer; a terminal agent's permission prompt goes to its terminal. Irreversible and scope-changing items put the reason, evidence, consequence and recovery in front of a destructive button that names the action.
- **Oldest first, flat, wait time as the spine.** The item blocking work longest is costing you most, so it leads. Origins label rows instead of grouping them, so nothing hides in a collapsed group.
- **Fold the global surfaces, keep the pointers.** Three counts that disagree is the problem being solved, so the titlebar asks badge, Activity and the Questions panel go. Sidebar glyphs, tab dots and the Needs-you worktree filter stay because they say where, not what.
- **Items from a host without contact are hidden, not shown stale.** The banner names the host and when contact was lost. Showing last-known items would invite answers that can't be delivered.

## Behavior & scenarios

Screens are named as in the signed-off mock. Project, worktree, PR and agent names are made up.

1. **SC-1 Answer in the panel**
   - **Given** three blocking items wait and the avatar is off
   - **When** you click a decision's option in its row
   - **Then** the row confirms in place; the count drops by one in every window and on the phone; the item moves to Recent with you on desktop as the answerer; the source receives the answer and resumes
   - **Data before:** **Count**: 3; **Decision "Add decimal.js to web?"**: waiting 14m*, billing workstream liaison
   - **Walkthrough:**
     1. You click "Add decimal.js" on the decision's row
     2. The row shows "Sent. The liaison resumes worker 2."
     3. The ledger resolves the decision; every window and the phone drop it
   - **Data after:** **Count**: ✓ 2; **Recent**: ✓ "Add decimal.js to web?" answered "Add decimal.js" by You · desktop; **Alerts sent**: 0

2. **SC-2 Answer somewhere else**
   - **Given** a permission prompt for `rm -rf dist && pnpm build` is in the panel
   - **When** you allow it in the terminal
   - **Then** the row leaves the panel in every window and on the phone; the count drops; Recent shows you · terminal; no alert is sent for it afterwards
   - **Data before:** **Count**: 2; **Permission prompt**: waiting 6m*, invoice-rounding · Claude
   - **Data after:** **Count**: ✓ 1; **Recent**: ✓ "Run rm -rf dist && pnpm build" allowed once by You · terminal; ✗ no alert

3. **SC-3 The source withdraws**
   - **Given** a permission prompt is waiting
   - **When** you stop the agent, or an ask times out, a worktree is deleted, or a loop is cancelled
   - **Then** the item leaves the list and appears in Recent as withdrawn, with the reason
   - **Data before:** **Count**: 1; **Permission prompt**: waiting, invoice-rounding · Claude
   - **Data after:** **Count**: ✓ 0; **Recent**: ✓ "Withdrawn: agent stopped"

4. **SC-4 Expand to decide**
   - **Given** a decision and a permission prompt are waiting
   - **When** you click a row's title
   - **Then** the row expands in the panel with its context and full answer controls, and a Go to link to the source in the row's top-right corner; Collapse returns it to a strip; the main area doesn't change
   - **Screen states:**

     | Item              | Expanded shows                                                                                                                                                                                                    |
     | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
     | Decision          | ✓ the liaison's context; options with the liaison's pick marked; a note box; Send answer; Go to workstream                                                                                                        |
     | Permission prompt | (a) native chat: ✓ the full command; the agent's last message; Allow once, Always allow in this worktree, Deny; (b) terminal agent: ✓ the command; the agent's last message; ✓ Go to terminal; ✗ no Allow or Deny |
     | CI failing update | ✓ each failing check with its first error line; Ask an agent to fix; Done; Go to PR                                                                                                                               |

5. **SC-5 An item that needs its source**
   - **Given** a brainstorm step, or a native chat that asked you something in prose, is waiting on you
   - **When** it appears in the panel
   - **Then** it counts as blocking; its row has no inline answer controls, only Open chat; answering in the chat resolves the item

6. **SC-6 Irreversible items**
   - **Given** a Heimdall watcher asks to force-push squashed review fixes to PR #418
   - **When** you look at the row
   - **Then** the row is marked Irreversible and offers only Review before deciding; the detail view shows why it's asking, evidence, what changes and recovery; its affirmative button names the action and is styled destructive; Reject asks for a reason the watcher reads; the phone opens the same view
   - **Screen states:**

     | Element            | Shown                                                               |
     | ------------------ | ------------------------------------------------------------------- |
     | Row controls       | ✓ Irreversible badge; ✓ Review before deciding; ✗ no inline approve |
     | Detail affirmative | ✓ "Force-push to PR #418"                                           |
     | Detail reject      | ✓ "Reject…" opens a required reason box                             |

7. **SC-7 Avatar on: held, settled, passed**
   - **Given** the avatar is running and a loop reaches its 20-iteration cap
   - **When** the item arrives
   - **Then** it shows under Avatar is looking at, not counted, with no alert; (a) if the avatar settles it under one of your rules, it moves to Recent with the avatar and the rule as the answerer and no alert; (b) if the avatar passes it on or its deadline passes, it moves to Waiting on you, the count rises and one alert goes out; (c) if you answer it first, it resolves and the avatar doesn't act on it
   - **Data before:** **Count**: 1; **Avatar**: running
   - **Walkthrough:**
     1. The docs-sweep loop hits its cap; the item appears held, shown as Avatar is on it
     2. (a) The avatar raises the cap under rule "raise caps once"*
   - **Data after:** **Count**: ✓ 1; **Recent**: ✓ "Raise the docs-sweep cap to 30?" raised to 30 by Avatar · rule "raise caps once"; **Alerts sent**: 0

8. **SC-8 Updates**
   - **Given** PR #812 from the native-picker worktree has checks go red
   - **When** the update arrives
   - **Then** an Updates row appears with a failed glyph; the count doesn't change; nothing alerts; opening the PR, pressing Done, Clear all, or the checks going green clears it to Recent
   - **Data before:** **Count**: 2; **Updates**: 2
   - **Data after:** **Count**: ✓ 2; **Updates**: ✓ 3; ✗ no alert

9. **SC-9 Remote hosts**
   - **Given** you're paired with build-box and ovh-1
   - **When** (a) Quirky loses contact with build-box; (b) ovh-1 runs an older Quirky without a ledger
   - **Then** (a) a warning banner names build-box with the last contact time and says work on it may still be running; its items are hidden and not counted until contact returns; (b) a banner names ovh-1 and its version; only its pending asks show, and they count
   - **Screen states:**

     | Host                  | Banner                                                           | Items shown                |
     | --------------------- | ---------------------------------------------------------------- | -------------------------- |
     | build-box, no contact | ✓ "No contact with build-box. Last contact 12m ago."             | ✗ none until it reconnects |
     | ovh-1, older Quirky   | ✓ "ovh-1 runs Quirky 2026.11*. Only its pending asks show here." | ✓ pending asks only        |

10. **SC-10 Nothing waiting**
    - **Given** no blocking items and no updates
    - **When** you open the panel
    - **Then** the titlebar reads Nothing needs you; the panel says how many agents are working and when you last answered, with a link to Recent

11. **SC-11 Phone**
    - **Given** the phone is paired with a host that has a ledger
    - **When** you open the Needs you tab, or tap a push for a blocking item
    - **Then** the tab shows the same sections and inline answers as desktop, with larger targets; the tab badge shows the count; a push opens the tab scrolled to that item; irreversible items open the detail view

12. **SC-12 A late answer is never applied**
    - **Given** a decision is open in the panel on desktop and on the phone
    - **When** you answer on the phone, then click an option on desktop before the row has left
    - **Then** the desktop answer is not delivered; the row says who answered and what; nothing is sent to the source twice
    - **Data before:** **Decision "Deploy now or wait?"**: waiting
    - **Walkthrough:**
      1. You tap "Wait for migration" on the phone; the ledger resolves the decision
      2. You click "Deploy now" on desktop
    - **Data after:** **Decision**: ✓ answered "Wait for migration" by You · phone; ✗ "Deploy now" not delivered; **Desktop row**: ✓ "Answered on your phone: Wait for migration"

**Edges.** Long titles wrap. Origins truncate from the middle. An answer that fails to send because the host is unreachable shows inline on the row with what happened, and the item stays.

## Screens

The signed-off mock (v2, Quirky design system) is [`mock/mock.html`](mock/mock.html), with the inventory in [`mock/screens.md`](mock/screens.md) and the review history in [`mock/review.json`](mock/review.json). The build uses the app's own components and tokens and never lifts mock code.

This spec overrides two details of the mock:

- The phone's tab bar. The mock shows four tabs. Quirky Mobile's navigation is host-first with an Avatar tab, so Needs you joins that bar as its first tab rather than adding Worktrees and More.
- The terminal-agent permission row (Claude in invoice-rounding) shows the command and Go to terminal, not Allow once and Deny, per the 2026-12-07 amendment.

Acceptance:

- [ ] Needs you panel, default: matches mock (titlebar count, Needs you and Recent tabs, Waiting on you with wait-time column, decision and permission rows with inline answers, irreversible row with Review before deciding, row menu, Updates with glyphs, Done and Clear all)
- [ ] Needs you panel, avatar-on: matches mock (Avatar is looking at section, Avatar is on it tag, not counted)
- [ ] Needs you panel, empty: matches mock (Nothing needs you in titlebar and panel, agents working, last answered, link to Recent)
- [ ] Needs you panel, host-unreachable: matches mock (no-contact banner, older-version banner, host chip on origin)
- [ ] Expanded item, ask: matches mock
- [ ] Expanded item, permission: matches mock
- [ ] Expanded item, ci-failing: matches mock
- [ ] Irreversible item detail, default: matches mock (why, evidence, what changes, recovery, destructive named action, reject with reason)
- [ ] Recent, default: matches mock (grouped by day, answer and answerer chip)
- [ ] Recent, empty: matches mock
- [ ] Phone tab, default: matches mock, with the tab bar override above
- [ ] Phone tab, empty: matches mock

Open questions from the inventory's gaps (mocked elements with no existing repo component):

- Origin path (`row-origin`): which existing chip or breadcrumb, if any, to extend.
- Update row (`row-fyi`), held row (`held-row`) and Recent row (`recent-row`): new list-row components or variants of an existing row.
- Host banner (`host-banner`): whether `AvatarDownBanner` or another warning banner generalizes.
- Phone updates section (`phone-updates`): which mobile list component it extends.

## Scope & non-goals

**In:** the ledger on every host and its sync to paired desktops and the phone; every blocking and update kind listed above; the desktop panel and titlebar count; the phone tab; Recent; alerts for blocking items only; the avatar reading and marking items; retiring the titlebar asks badge, the Activity badge and page, and the Questions panel; mixed-version banners.

**Out:**

- GitHub and GitLab review requests, MR comments, Quirky issue triage and other outside feeds. They can arrive later as new kinds on the same model.
- Snooze or dismiss for blocking items.
- Changing what the avatar may settle. Its rules, floors and unsettleable kinds stay as they are.
- Changing the per-worktree indicators (sidebar glyphs, tab dots, Needs-you filter) beyond keeping them in agreement with the panel.
- Keyboard-driven triage and bulk actions on blocking items.
- History beyond 7 days.

## Decisions Locked

**Framing**

- The unified place is an always-on base layer; the avatar reads, batches and settles from the same items.
- Gray areas came from the standard set (no adhd pass).

**What counts**

- Blocking items and updates share one place in two sections; only blocking items count.
- Updates include agent or chat finished, CI failing, loop, workstream, watcher or automation end states, and PR ready or merged.
- Agent permission prompts are blocking items.
- Only items Quirky's own work raises are in; outside feeds come later on the same model.

**Where it lives**

- Desktop: a titlebar count opens a docked right-side panel; the avatar pane shows the same items.
- The titlebar asks badge, Activity badge and Questions panel fold in; sidebar glyphs, tab dots and the Needs-you worktree filter stay.
- The Activity page is retired.
- Blocking items are flat, longest-waiting first, each labeled with its origin.
- The phone gets its own Needs you tab with the same two sections.

**Answer in place**

- Asks, decisions, approvals and permission prompts answer in the row; other items open their source. Amended 2026-12-07: terminal-agent permission prompts offer Go to terminal instead.
- Irreversible and scope-changing items open a detail view (reason, evidence, consequence) before their controls.
- Clicking a row expands it in the panel with context and a Go to link.

**Clearing and sync**

- Blocking items leave only when answered or resolved at the source; the row offers cancel at source.
- Updates clear when you open the source, press Done, or Clear all.
- Recent keeps 7 days with the answer and the answerer.
- Outside alerts are for blocking items only; updates are silent; per-source mutes stay. Amended 2026-12-07: the agent-finished and terminal-bell notifications are silenced too.
- Resolved anywhere clears everywhere — assumed (stated as given, no objection).
- Items from paired remote hosts are included and labeled with the host — assumed (stated as given, no objection).

**Avatar**

- Avatar-held items show at once, marked Avatar is on it, not counted or alerted until passed on or past their deadline; settled ones go to Recent.

**Success**

- The count is always true; nothing blocking lives elsewhere; one place on desktop and phone; never asked or alerted twice.

**Approach and UX**

- Approach: one attention ledger on each host.
- UX review: signed off at mock v2, rebuilt in Quirky's design system; no pins.

## Industry Insights

- Inboxes that hold up keep decisions apart from informational items and keep read state separate from done ([GitHub notifications API](https://docs.github.com/en/rest/activity/notifications), [Slack Activity](https://slack.com/help/articles/46751260742035-Introducing-the-new-Activity-view-in-Slack)).
- Review quality falls as prompt volume rises: in Anthropic's study, testers caught about 17% of planted dangerous commands early in a session and about 5% after 50+ prompts ([Anthropic](https://claude.com/resources/articles/auto-mode-default-in-claude-code)). Gate by blast radius rather than uniformly ([Tianpan](https://tianpan.co/blog/2026-06-25-approval-fatigue-how-human-in-the-loop-gates-decay-into-rubber-stamps), [Gartner](https://gartner.com/en/newsroom/press-releases/2026-05-26-gartner-says-applying-uniform-governance-across-ai-agents-will-lead-to-enterprise-ai-agent-failure)).
- Approval cards work best with the decision, reason, evidence, consequence and recovery visible, a required reason on reject, and stale answers rejected with an explanation ([DEV, Haley](https://dev.to/haaaaaley/design-the-moment-an-ai-agent-needs-human-input-4mni), [Cloudflare human-in-the-loop](https://developers.cloudflare.com/agents/concepts/agentic-patterns/human-in-the-loop/)).
- Badges that count everything get tuned out; reserve them for high-importance items ([Braze](https://www.braze.com/resources/articles/beware-red-dot-badging)). Expire or archive stale informational items ([Courier](https://www.courier.com/guides/how-to-build-a-notification-center/chapter-3-best-practices-for-notification-centers)).
- Clearing across devices lags when it relies on each device; server-held state fanned out to devices is the common fix ([Pushover](https://support.pushover.net/i159-clearing-deleting-notifications-across-devices)).
- One stored item per notification with one ID makes dedupe straightforward; the list must be correct even if every live event is missed ([Lochana](https://www.lochana.co/blog/in-app-notification-center), [SuprSend](https://www.suprsend.com/post/in-app-notification-system-design)).
- Derived views lose the moment something happened and diverge per device; projects that started derived moved alerts into stored rows ([Disscount #222](https://github.com/OffCrazyFreak/Disscount/issues/222), [Pollyanna #86](https://github.com/MacheteBang/pollyanna/issues/86)).
- Split stored-plus-derived models showed answered items still listed and stale resumes ([langgraphjs #3068](https://github.com/langchain-ai/langgraphjs/issues/3068)); approval systems without their own pending table can't list a queue across workflows ([workflowbuilder.io](https://www.workflowbuilder.io/blog/human-approval-on-temporal)).
- Adding notification types to a central system took days of cross-team work at GitHub, so the per-source write and resolve contract should be small ([Cadavid](https://acadavid.substack.com/p/github-notifications-challenges)).

## Deferred Ideas

None raised by you during the discussion. Build-only questions carried to the tech spec:

- [tech-spec] How the avatar's existing inbox store, its hold and the `avatarInbox.*` remote mirror become the ledger, and how existing `offerToAvatar` callers move to it.
- [tech-spec] How permission prompts are detected per agent (Claude, Codex and others) so they become items and resolve when answered in the terminal.
- [tech-spec] How a client tells whether a host has a ledger, for the mixed-version banner.
- [tech-spec] Where Recent is stored and how the 7-day drop runs.
- [tech-spec] How the Needs-you worktree filter's "waiting" reason is derived so it always agrees with the panel.
- [tech-spec] How notification delivery replaces the per-source paths (ask escalation, workstream decisions, avatar) without double alerts during the switch.

## Glossary

- **Needs you**: the panel, the phone tab, and the list they show.
- **Item**: one thing in the list, with an ID every surface shares.
- **Blocking item**: work waits on it until you act. Only these count and alert.
- **Update**: something happened that's worth a look. Never counted, never alerts.
- **Attention ledger**: where a host keeps its items and their history.
- **Origin**: the host, project, worktree or folder, workstream or loop, and agent an item came from.
- **Wait time**: how long a blocking item has been waiting on you.
- **Held**: the avatar is looking at an item during its batch window. Shown as Avatar is on it, not counted.
- **Settled**: the avatar answered an item under one of your rules.
- **Withdrawn**: the source stopped waiting without an answer (agent stopped, ask timed out, worktree deleted).
- **Floor item**: an irreversible or scope-changing item that opens the trust surface before its controls.
- **Recent**: answered, settled, withdrawn and cleared items from the last 7 days.

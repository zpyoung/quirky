# Worktree enhancements

**Status:** Approved 2026-12-02 on the companion. Tech spec: authored (crosses subsystems, more than 3 files), see [tech.md](tech.md).

This spec brings the worktree enhancements from Quirky v1 (tag `quirky-v1-final`, mostly its 2026-11-05 Worktrees redesign) into today's sidebar. It's written for the owner, who uses the sidebar all day, and for the agents that build and review the branch. Everything under Behavior and Screens is something the finished PR is checked against.

Today's cards stay. The work adds what the old app had and this one lacks:

- tags and saved views
- an attention layer (Needs you, state shapes, tinted folded counts, a badge on the sidebar toggle)
- split Display and Filter menus, a filter line and a bulk bar
- an Auto card layout
- Archive with a cleanup footer
- a persistent port block per worktree

The parts the old app had that this one already has (project groups with per-worktree membership, pin, inline rename, details, multi-select, the status board, nested children, cleanup, kept branches, setup and archive hooks) are not touched.

## The model

The sidebar should answer two questions at a glance: which worktree needs me, and where is the one I want. Every new piece answers one of them.

- **Place.** A worktree sits in exactly one place: under its project, or in a project group if you moved it there. This is today's behavior, unchanged, and Pinned keeps today's display policy.
- **Tags.** A worktree can carry any number of tags. Tags change how you look at the list, never where a worktree sits. Each host owns its tag list and the tags on its own worktrees. The desktop merges tags from every host by name, so one `urgent` spans local and remote worktrees.
- **Views.** A view is a saved filter, grouping and sort. All always comes first and can't be removed or overwritten. On All, grouping, sort and card layout keep persisting as they do today; only filters count as unsaved changes, and All's saved state is every worktree, unfiltered. Needs you is built in, read-only and can be hidden. Views you save can be starred onto the tab strip.
- **Attention.** A worktree needs you when an agent is waiting on you (blocked or asking permission), it's unread, or its linked PR has failing checks. That one set feeds the Needs you tab and its count, the tinted folded counts, and the badge on the titlebar toggle.
- **Card layout** stays one setting for the whole panel: Detailed, Compact or Auto. Views never change it.

### How the data moves

A tag is created and assigned on the desktop, on the phone or through the CLI, and the write goes to the host that owns the worktree. Each host reports its tags with its worktree rows, the desktop merges them by name, and the phone reads them from the host it's connected to. A rename or recolor made on the desktop goes to every connected host, and a host that was offline picks it up when it reconnects. Views that filter on a renamed tag follow it to the new name.

Saved views travel with today's synced Workspace options, so every window, paired desktop and phone sees the same list. Which view is showing is remembered separately for each window and phone.

Attention is computed from signals the sidebar already has: the agent phase that drives today's needs-you sort tier, the unread flag, and the cached PR check status shown on cards. It adds no new polling.

Port blocks are allocated by the host that owns the worktree and handed to setup scripts, terminals and agents through environment variables.

## Behavior and scenarios

### Tags and views

1. **SC-1: Tag two worktrees and filter to the tag**
   - **Given** retry-queue (quirky, local) and fix-e2e-tests-2 (harbor-api, on an SSH host) have no tags
   - **When** you open Tags… on retry-queue, type "urgent" and pick Create "urgent", then check "urgent" on fix-e2e-tests-2, then check "urgent" under Filter › Tags
   - **Then** ✓ the list shows only those two worktrees; ✓ the filter line reads "Filtered: tag: urgent × · N hidden"; ✓ the list narrows at once with no Apply button; ✓ the Filter button shows an active-filter count of 1
   - **Data before:** **Tag list**: empty; **retry-queue**: no tags; **fix-e2e-tests-2**: no tags
   - **Walkthrough:**
     1. You create "urgent" from retry-queue's Tags popover. It's created grey and checked.
     2. You check "urgent" on fix-e2e-tests-2. The write goes to the SSH host that owns it.
     3. You check "urgent" under Filter › Tags.
   - **Data after:** **Tag list**: ✓ urgent (grey); **retry-queue**: ✓ urgent; **fix-e2e-tests-2**: ✓ urgent; **List**: ✓ 2 cards plus the filter line

2. **SC-2: Group by tag**
   - **Given** retry-queue has urgent and release-2.4, export-csv has release-2.4, and docs-refresh has no tags
   - **When** you choose Display › Group by › Tag
   - **Then** ✓ retry-queue shows under both urgent and release-2.4; ✓ docs-refresh shows under Untagged, which comes last; ✓ the grouping persists as it does today, with no changed dot, because on All only filters count as unsaved changes
   - **Grouped list:**

     | Group       | Cards                   |
     | ----------- | ----------------------- |
     | release-2.4 | retry-queue, export-csv |
     | urgent      | retry-queue             |
     | Untagged    | docs-refresh            |

3. **SC-3: Tag names and colors**
   - **Given** a tag "urgent" exists
   - **When** you type "Urgent" in a Tags popover
   - **Then** ✓ the existing tag is offered and no second one is created; ✓ names are at most 40 characters; ✓ a tag stays grey until you pick one of 8 theme colors from its swatch row; ✓ deleting a tag removes it from every worktree on every connected host

4. **SC-4: Save a view, change it, revert**
   - **Given** All is showing with Filter › Tags › release-2.4 and Group by Project
   - **When** you pick Save as new, name it "Release 2.4" and keep Show as a tab on, then add Filter › Status › In review, then pick Revert
   - **Then** ✓ a starred Release 2.4 tab appears and becomes active, and All returns to its saved state; ✓ adding the status filter puts a dot on the tab and the filter line offers Save, Save as new and Revert; ✓ Revert restores the saved filter, grouping and sort and clears the dot
   - **Data before:** **Views**: All, Needs you; **This window**: showing All with unsaved changes; **Other window**: showing Needs you; **Phone**: showing All
   - **Walkthrough:**
     1. You save "Release 2.4". It joins the shared view list.
     2. You add the status filter. The tab gets a dot.
     3. You pick Revert.
   - **Data after:** **Views**: ✓ All, Needs you, Release 2.4 (starred); **This window**: ✓ showing Release 2.4, no dot; **Other window**: ✓ still on Needs you, with Release 2.4 in its strip; **Phone**: ✓ still on All, with Release 2.4 in Workspace options

5. **SC-5: Leave a filter with Esc**
   - **Given** a saved view is showing with two cards selected and a tag filter added
   - **When** you press Esc three times with focus in the sidebar
   - **Then** ✓ the first Esc clears the selection; ✓ the second clears the filters; ✓ the third switches to All

6. **SC-6: A view whose tag was deleted**
   - **Given** the view "Release 2.4" filters on the tag release-2.4
   - **When** release-2.4 is deleted, then you switch to Release 2.4
   - **Then** ✓ the view opens without that filter; ✓ the filter line says the tag release-2.4 no longer exists; ✓ while a paired host is away the filter stays, as that host may still list the tag; ✓ nothing errors

7. **SC-7: Built-in tabs**
   - **Given** the tab strip shows All, Needs you and two starred views
   - **When** you open the chevron menu
   - **Then** ✓ All can't be removed, renamed or overwritten; ✓ Needs you can be hidden from the strip but not edited, and hiding it leaves the toggle badge working; ✓ unstarred views are listed in the chevron menu

### Attention

8. **SC-8: Each state has its own shape**
   - **Given** cards in every state today's status slot knows
   - **When** the list renders, in any card layout
   - **Then** ✓ each state has a distinct shape and an aria-label naming it; ✓ the spinner and pulse stop under reduced motion
   - **Shapes:**

     | State            | Shape              |
     | ---------------- | ------------------ |
     | Working          | spinning ring      |
     | Needs permission | filled amber dot   |
     | Failed           | broken red ring    |
     | Interrupted      | ring with a gap    |
     | Done             | ring with a check  |
     | Inactive         | hollow ring        |
     | Sleeping         | dashed ring        |
     | Monitoring       | small pulsing ring |
     | Unread           | today's bell       |

9. **SC-9: Needs you view**
   - **Given** master is asking permission, retry-queue is waiting on you, docs-refresh is unread, and fix-e2e-tests-2 has failing checks and a failed agent
   - **When** you click the Needs you tab
   - **Then** ✓ all four cards show, across projects and hosts, each with a reason badge (Waiting on you, Unread, Checks failing); ✓ the tab count reads 4 in red because one agent failed; ✓ with nothing left, the view shows "Nothing needs you" with Show all worktrees

10. **SC-10: What doesn't raise Needs you**
    - **Given** a terminal in sidebar-tags rings its bell, and docs-refresh's agent finishes a turn
    - **When** the Needs you count updates
    - **Then** ✓ the bell still marks sidebar-tags unread as it does today, but sidebar-tags doesn't count toward Needs you; ✓ docs-refresh counts only if today's rules mark that finished turn unread; ✓ unread counts toward Needs you only when agent news set it or you picked Mark unread

11. **SC-11: Folding never hides attention**
    - **Given** export-csv has two folded children, one of them waiting on you, and the project group Release 2.4 is collapsed with one worktree inside asking permission
    - **When** the list renders
    - **Then** ✓ export-csv's "2 children" chip is amber; ✓ the Release 2.4 header shows an amber count of 1; ✓ either one turns red if a hidden worktree's agent failed; ✓ both are neutral when nothing hidden needs you

12. **SC-12: Badge on the sidebar toggle**
    - **Given** the sidebar is collapsed
    - **When** Needs you changes
    - **Then** ✓ the toggle shows the count; ✓ its tooltip names what waits; ✓ clicking the toggle opens the sidebar on this window's last view; ✓ no toast or sound is added
    - **Screen states:**

      | Situation                | Badge      | Tooltip                         |
      | ------------------------ | ---------- | ------------------------------- |
      | 4 need you, 1 errored    | "4", red   | 4 worktrees need you, 1 errored |
      | 2 need you, none errored | "2", amber | 2 worktrees need you            |
      | none need you            | none       | none                            |

### Cards and panel

13. **SC-13: Display and Filter replace the options menu**
    - **Given** today's Workspace options menu
    - **When** the new header renders
    - **Then** ✓ the header reads Projects, then bell, Display, Filter, new group and +; ✓ every option from today's menu is in Display or Filter; ✓ Group by gains Tag; ✓ Filter gains Tags and Hide › Archived; ✓ Filter carries a count of active filters, hidden at zero
    - **Menus:**

      | Menu    | Holds                                                                                                                                                                                                       |
      | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
      | Display | Group by, Sort by, Project order, Card layout (Detailed, Compact, Auto), Properties, Show (Hosts, Projects), Save as view…                                                                                  |
      | Filter  | Tags, Groups, Projects, Status, Activity window, Hide (sleeping, default branch, automation-created, CLI-created, other clients, detached HEAD, archived, completed reviews, passing checks), Clear filters |

14. **SC-14: Tag chips fold before the name is cut off**
    - **Given** retry-queue has urgent, release-2.4, flaky-ci and needs-design, in a compact card about 260px wide
    - **When** the card renders
    - **Then** ✓ the name shows in full; ✓ chips fill the rest of the title line and the rest fold into +N before one would wrap or push the name to an ellipsis; ✓ hovering +N lists the folded tags; ✓ the Tags card property hides all chips
    - **Data before:** **retry-queue**: tags urgent, release-2.4, flaky-ci, needs-design; card width 260px*
    - **Data after:** **retry-queue card**: ✓ "retry-queue urgent +3"

15. **SC-15: Auto card layout fills by priority**
    - **Given** Display › Card layout is Auto, with ten worktrees: master, retry-queue and fix-e2e-tests-2 need you, sidebar-tags is working, and retry-queue is selected
    - **When** the sidebar is about 1000px*, then 700px*, then 480px* tall
    - **Then** ✓ cards start compact and expand one by one in priority order (selected, then Needs you, then working, then top to bottom) while the whole list still fits without scrolling, with a 24px margin; ✓ card order never changes; ✓ the phone ignores the desktop's Auto and keeps its own setting (see [the phone evaluation](./phone-auto-card-layout.md))
    - **Data before:** **Card layout**: Auto; **Selected**: retry-queue
    - **Walkthrough:**
      1. At 1000px*, every card fits expanded.
      2. At 700px*, retry-queue, master and fix-e2e-tests-2 expand, and the rest stay compact.
      3. At 480px*, even the compact list scrolls, so every card stays compact.
    - **Data after:** **1000px***: ✓ 10 expanded; **700px***: ✓ 3 expanded; **480px***: ✓ 0 expanded

16. **SC-16: Auto doesn't jump around**
    - **Given** Card layout is Auto and two cards are expanded
    - **When** an agent starts working in a compact card, your pointer is over the list as a new worktree is created, and later the pointer leaves the list
    - **Then** ✓ agent activity alone never re-fits the list; ✓ the re-fit for the new worktree waits until the pointer leaves; ✓ re-fits happen only when the list changes (a worktree is added or removed, a view or filter switch, a group fold, a finished window resize); ✓ a new worktree collapses only the lowest-priority expanded card

17. **SC-17: Hover details**
    - **Given** retry-queue is asking permission, with tags, a linked PR and a port block
    - **When** you hover its card
    - **Then** ✓ after a short delay the details show branch, project, host, status in words ("Needs permission: Claude is asking to run pnpm test"), every tag, the PR with its checks, last activity and the port block; ✓ today's review, issue, automation and CLI sections stay

18. **SC-18: Bulk bar**
    - **Given** three cards are selected with Cmd-click, and only one of them has the tag urgent
    - **When** you open Tag in the bulk bar
    - **Then** ✓ the bar at the panel bottom reads "3 selected" with Tag, Group, Status, Sleep, Archive and ×; ✓ urgent shows a mixed checkbox, and checking it tags all three; ✓ Esc or × clears the selection; ✓ right-clicking the selection still offers today's menu

### Lifecycle

19. **SC-19: Archive and unarchive**
    - **Given** old-experiment is idle with two terminals open
    - **When** you pick Archive from its card menu, then later Filter › Hide › Archived off, then Unarchive
    - **Then** ✓ Archive hides the card and puts the worktree to sleep; ✓ the filter line shows "1 hidden: archived · Show"; ✓ Unarchive brings the card back, and terminals resume on wake as Sleep does today; ✓ Archive is also in the bulk bar, the CLI and the phone's long-press sheet
    - **Data before:** **old-experiment**: visible, 2 terminals running
    - **Walkthrough:**
      1. You archive old-experiment. The card disappears and its terminals close.
      2. You turn off Hide › Archived. The card shows as archived.
      3. You pick Unarchive.
    - **Data after:** **old-experiment**: ✓ visible again; ✓ asleep until you open it

20. **SC-20: Cleanup footer**
    - **Given** old-experiment was archived 9 days ago with nothing unpushed, spike-auth has been idle 34 days and is clean, and release-notes was archived 10 days ago with 2 unpushed commits
    - **When** the sidebar renders
    - **Then** ✓ the footer reads "2 worktrees can be deleted · Review"; ✓ Review opens today's Clean up workspaces dialog; ✓ reasons read as sentences ("Archived 9 days ago, nothing unpushed", "Idle 34 days, clean", "Has 2 unpushed commits"); ✓ release-notes is listed but can't be selected; ✓ with nothing to clean, the footer is hidden

21. **SC-21: Port blocks**
    - **Given** a new worktree payments-v2 is created on the local Mac, and an existing worktree docs-refresh predates the update
    - **When** payments-v2's setup script runs and you open a terminal in it, and later you open docs-refresh
    - **Then** ✓ payments-v2 has a block of 10 consecutive ports for life, and setup, terminals and agents see `PORT`, `QUIRKY_PORT` and `CONDUCTOR_PORT` set to its first port; ✓ docs-refresh gets a block the first time it's opened; ✓ the block shows in hover details and `quirky worktree show`; ✓ deleting a worktree frees its block
    - **Data before:** **payments-v2**: new; **docs-refresh**: no block
    - **Walkthrough:**
      1. The host that owns payments-v2 allocates 41020–41029* at creation.
      2. The setup script and a new terminal see `PORT=41020`*.
      3. You open docs-refresh, and it gets 41030–41039*.
    - **Data after:** **payments-v2**: ✓ ports 41020–41029*; **docs-refresh**: ✓ ports 41030–41039*

22. **SC-22: Port range runs out**
    - **Given** every block in the host's port range is taken
    - **When** you create a worktree
    - **Then** ✓ the worktree is still created; ✓ it has no block and no port variables; ✓ a warning says the port range is full

### Hosts, phone and CLI

23. **SC-23: Folder workspaces**
    - **Given** a folder workspace notes-site
    - **When** you tag it, archive it, and open a terminal in it
    - **Then** ✓ tags, archive and the port block work as they do for git worktrees, even though folder workspaces still can't join project groups

24. **SC-24: An older host**
    - **Given** an SSH host runs a Quirky build from before this change, with two worktrees
    - **When** you filter by tag "urgent", open a card menu on one of its rows, and archive it
    - **Then** ✓ its rows show no chips and offer no Tags…; ✓ the tag filter skips them, and the filter line says some hosts don't support tags; ✓ Archive hides the row on every client, because older hosts already store the archived flag, but the older host doesn't put it to sleep; ✓ nothing errors; ✓ no port variables are set on that host

25. **SC-25: Phone**
    - **Given** the phone is connected to a host with tagged worktrees and a saved view Release 2.4
    - **When** you open the workspace list and Workspace options
    - **Then** ✓ cards show tag chips and state shapes; ✓ Workspace options lists All, Needs you with its count, and Release 2.4 to switch between, plus a tag filter; ✓ the long-press sheet offers Archive; ✓ the long-press sheet offers Tags to create, color, assign and remove, and edits made while disconnected go out on reconnect; ✓ Workspace options saves what shows as a new view, or the open view's changes, without changing the view another device shows; ✓ on a host that takes no colors from a phone, assigning still works; ✓ the phone keeps its own Detailed or Compact setting

26. **SC-26: CLI**
    - **Given** an agent in worktree retry-queue
    - **When** it runs the commands below
    - **Then** ✓ each works against the host that owns the worktree, local or remote, and its effects show in the sidebar
    - **Data before:** **retry-queue**: no tags, not archived
    - **Walkthrough:**
      1. `quirky worktree set --tag urgent`
      2. `quirky tag color urgent red`
      3. `quirky worktree list --tag urgent`
      4. `quirky worktree show` lists the port block
      5. `quirky worktree set --archive`
    - **Data after:** **retry-queue**: ✓ tagged urgent (red); ✓ listed by the tag filter; ✓ archived and hidden in the sidebar

27. **SC-27: Sections that fill from a saved view**
    - **Given** the views "Urgent work" (tag urgent) and "Release 2.4" (tag release-2.4) are both shown as sections on All, and retry-queue has both tags
    - **When** All is showing, under any Group by
    - **Then** ✓ each section lists its view's matches below Pinned and above the groups, in the order the sections were added; ✓ retry-queue is listed in both sections and still sits in its own group, in its own order; ✓ a section row can't be dragged and nothing can be dropped on a section, so no filter ever places a worktree
    - **Then, as things change** ✓ adding or removing a tag, or a host reconnecting with edits made while it was away, refills the sections at once and moves no worktree; ✓ a section uses the view as saved, not a window's unsaved changes, and only lists rows All itself shows
    - **Then, with nothing to show** ✓ a section with no matches keeps its header and says No matches; ✓ if one of the view's tags was deleted, the section says which and matches only by the tags that remain, where the opened view drops the filter (SC-6); ✓ while a paired host is away no tag is called deleted, as that host may still list it; ✓ if the view was deleted, its header stays under the last name, says View deleted, and offers only Remove section
    - **Reach** ✓ which views are sections is saved with the views, so other windows and paired clients show the same ones without switching view; ✓ a paired client whose host predates sections has no menu item for them; ✓ the phone lists the same sections, read-only

## Screens

The signed-off mock is [mock/mock.html](mock/mock.html) (v3, Looks right, all 8 screens visited, no pins), with its inventory in [mock/screens.md](mock/screens.md). Each item passes when the built screen matches the mock in that state, in dark and light.

1. **Workspaces sidebar, All**
   - Default: matches the mock in Compact, Detailed and Auto.
   - Filtered: matches the mock.
   - Selected: matches the mock.
   - Skipped states (empty, loading, error) keep today's behavior.
2. **Needs you view**
   - Default: matches the mock.
   - Empty: matches the mock.
3. **Saved view with unsaved changes**
   - Default: matches the mock.
   - Changed, including the Save view dialog: matches the mock.
4. **Display and Filter menus**
   - Display: matches the mock, including Card layout › Auto.
   - Filter: matches the mock.
5. **Card menu, Tags popover and hover details**
   - Menu: matches the mock.
   - Tags: matches the mock.
   - Hover: matches the mock.
6. **Sidebar collapsed**
   - Errored, Waiting and Quiet: each matches the mock.
7. **Clean up workspaces**
   - Default: matches the mock.
8. **Phone: workspace list and options**
   - List: matches the mock.
   - Options: matches the mock.

### Open questions from the mock's gaps

These mocked elements have no matching component in the repo. My proposed answer follows each arrow, and approving this spec approves it.

- **Tag chip and +N** → a new chip in `components/ui`: 10.5px text, 4px radius, the tag's color at about 18% alpha, grey when uncolored. +N uses the same chip in grey.
- **Tag color swatches** → a radio row of 9 swatches (grey plus 8) built from the existing color picker's swatch styling, using theme color tokens only.
- **Folded children count and group header count** → the existing children chip and group count, given amber and red attention tones.
- **Filter line, hidden note, changed line and cleanup footer** → one muted notice line with a text slot and link actions, reused in all four places.
- **Bulk bar** → a bar pinned to the panel bottom, built from Button.
- **Nothing needs you empty state** → today's sidebar empty-state pattern with one action.
- **Count on the sidebar toggle** → a small count on the existing titlebar toggle, reusing Badge with attention tones.
- **Phone views and tag filter** → new rows in the phone's existing Workspace options sheet, following its current option rows.

## Decisions locked

**Scope and shape**

- All four families: tags and views, attention, panel changes, lifecycle.
- Today's cards stay; parts are borrowed from the old redesign.
- One spec, one PR.
- Ownership: host-owned tags merged by name on the desktop, views shared through the synced Workspace options, port blocks from the owning host.
- UX review: Looks right on mock v3.

**Grouping**

- Project groups are the place; tags are labels that filter and group across places.
- Tags are global and unique case-insensitively.
- Group by tag lists a worktree under each of its tags, with Untagged last.
- A view saves filter, grouping and sort; card layout stays panel-wide.
- One shared view list for windows, paired desktops and the phone; each window and phone keeps its own active view.
- Tags are grey unless one of 8 theme colors is picked.
- Every workspace row can carry tags: git worktrees, folder workspaces, SSH and runtime hosts.
- The phone creates, colors and assigns tags, and saves views. Renaming and deleting tags stay on desktop and CLI.

**Cards**

- Today's states stay, each with its own shape and label.
- Tag chips go on the title line and fold into +N before they'd wrap; names are never cut off for chips.
- Hover details gain tags, agent state in words, last activity and the port block.
- Folded children and collapsed group counts tint amber, red on error.
- Card layout gains Auto, which fills by priority with a 24px margin, re-fits only on list changes, never under the pointer. The phone has its own Auto, off by default and kept on the phone ([evaluation](./phone-auto-card-layout.md)).

**Interaction**

- Views live in a tab strip under the header.
- Today's options menu splits into Display and Filter.
- A filter line names what's hidden; Esc clears the selection, then filters, then returns to All.
- The collapsed-sidebar count sits on the titlebar toggle.
- Needs you means waiting, unread (from agent news or Mark unread, never a bell) or failing checks; an error turns the count red. Bells still mark a worktree unread as today.
- A changed view shows a dot plus Save, Save as new and Revert; All offers Save as new and Revert, never Save.
- On All, Display changes persist as today; only filters are unsaved changes.
- A bulk bar appears with two or more cards selected.
- All is fixed; Needs you is read-only and can be hidden.

**Lifecycle**

- Archive hides the row and sleeps it.
- A footer line opens today's cleanup dialog with readable reasons.
- Today's Sleep stays.
- Every worktree gets a persistent 10-port block on its owning host.

**Reach**

- CLI covers tags, archive and the port block; there are no view commands.
- Older hosts degrade quietly: no tags, the filter skips them with a note, Archive hides everywhere but doesn't sleep.
- Done means every scenario is replayed in the real app on the headless fixture with a screenshot, CI passes, and the [UI scoreboard](../../../../config/ui-scoreboard.json) links the evidence.
- GitHub issues are filed for deferred items.

## Industry insights

- **Agent managers barely organize.** Paradev has pinned and grouped sessions and Conductor has status groups, but none has tags with saved views. ([Paradev workspaces](https://docs.paradev.com/workspaces), [Conductor parallel agents](https://www.conductor.build/docs/concepts/parallel-agents))
- **A badge built from a different source than the list drifts.** The upstream project's sidebar badge overcounted because terminal bells set the unread flag, and the fix counted only agent status (upstream issue 15445). Cursor's Dock count and sidebar tell "two different stories" by design, which its staff called not ideal. That's why Needs you, its tab, the folded counts and the toggle badge all come from one set, and why bells don't count. ([Cursor forum](https://forum.cursor.com/t/dock-menu-bar-badge-count-does-not-match-agents-sidebar-needs-attention-glass/168982))
- **Counting idle "done" as needing you inflates badges.** Two tools got complaints for exactly that, so a finish you watched isn't counted. ([AISquare CLI #153](https://github.com/AISquare-Studio/aisquare-cli/issues/153), [omnigent #14459](https://github.com/omnigent-ai/omnigent/issues/14459))
- **Per-workspace port blocks work, and hashing doesn't.** Conductor reserves 10 ports per workspace. Hash-slot schemes collide with no detection, at roughly even odds by 11 worktrees, and a fixed range can land on another service's port. So blocks are allocated and remembered, not derived. ([Conductor env vars](https://www.conductor.build/docs/reference/environment-variables), [e22-plugins #1071](https://github.com/element22llc/e22-plugins/issues/1071), [wattroom #712](https://github.com/natrontech/wattroom/issues/712))
- **Labels identified by name rename by rewriting.** Todoist's shared labels are matched by name, and a rename rewrites every task that carries one. That's the model for tags merged across hosts. ([Todoist API](https://developer.todoist.com/api/v1/labels.md))
- **Deleting a label cascades, and saved views have no documented behavior after one is deleted.** Linear and Todoist both remove a deleted label from every item. No vendor documents what a saved view does next, which is why SC-6 says it here. ([Linear labels](https://linear.app/docs/labels), [GitHub project filters](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/filtering-projects))
- **A dirty dot on a view tab** answers "adjust for now, or save?", as GitHub Projects does. That's where Save, Save as new and Revert come from. ([GitHub docs](https://docs.github.com/en/enterprise-server@3.17/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/managing-your-views))
- **Color can't be the only cue**, so every state has a shape and a label. ([WCAG 1.4.1](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html))
- **Worktree cleanup can fail silently.** One team's teardown reported success while 1.7 GB stayed on disk, because prune deregistered a half-deleted worktree. Cleanup keeps today's removal path and its checks. ([dev.to](https://dev.to/serhii_fedorenko/git-worktrees-as-agent-isolation-what-broke-with-the-code-55lh))

## Scope and non-goals

In scope: the Workspaces sidebar (header, tab strip, menus, cards, bulk bar, footer), the titlebar toggle badge, the cleanup dialog's reason text, port blocks on every host, the CLI commands in SC-26, and the phone's list and Workspace options sheet.

Not in scope:

- Changes to the New Workspace composer (no tag picker or port options at create).
- The status board. Tag chips on its cards and following the active view shipped later.
- Rule-based sections, and tags on projects or groups. Both shipped later; SC-27 covers the sections.
- Tag editing and view saving on the phone. Both shipped later; SC-25 covers them.
- Saving or deleting views from the CLI. Reading them shipped later as `quirky view list`, `quirky view show` and `quirky worktree list --view`.
- Any change to Sleep.

## Deferred ideas

Each product idea has a GitHub issue. The [tech-spec] items go to the tech spec.

- Tag picker in the New Workspace composer, and `--tag` on `quirky worktree create` ([#761](https://github.com/zpyoung/quirky/issues/761)).
- Tags on projects and project groups ([#764](https://github.com/zpyoung/quirky/issues/764)).
- Renaming and deleting tags on the phone; creating, coloring and assigning them and saving views shipped ([#765](https://github.com/zpyoung/quirky/issues/765)).
- `quirky view` commands to save and delete views; the read commands shipped ([#766](https://github.com/zpyoung/quirky/issues/766)).
- Auto as the phone's default card layout; [the evaluation](./phone-auto-card-layout.md) shipped it as an opt-in ([#767](https://github.com/zpyoung/quirky/issues/767)).
- [tech-spec] Where each host stores its tag list and tag assignments, and how a desktop rename or recolor reaches hosts that were offline.
- [tech-spec] How saved views and the per-window active view ride the synced Workspace options, and how phones and older desktops ignore fields they don't know.
- [tech-spec] The capability flag older hosts lack, and where each surface checks it.
- [tech-spec] Record why a worktree is unread (agent news, Mark unread, or a bell) so Needs you can leave bell-raised unread out (SC-10).
- [tech-spec] The port range and block size, where blocks are recorded so they survive restarts and folder renames, and how a deleted worktree frees its block.
- [tech-spec] How Auto measures card heights and caps re-fits, so a large list stays fast.

## Glossary

- **Worktree:** any workspace row: a git worktree, a folder workspace, or a worktree on an SSH or runtime host.
- **Project group:** today's container that holds whole projects or single worktrees. It's where a worktree sits.
- **Tag:** a global label on a worktree, grey or one of 8 colors, owned by the worktree's host and merged by name on the desktop.
- **View:** a saved filter, grouping and sort, shown as a tab. All and Needs you are built in.
- **Needs you:** an agent waiting on you, unread from agent news or Mark unread, or failing checks on the linked PR.
- **State shape:** the shape in a card's status slot that names its state without relying on color.
- **Auto layout:** the card layout that expands cards by priority while the list fits without scrolling.
- **Port block:** the 10 consecutive ports a worktree keeps for life, exposed as `PORT`, `QUIRKY_PORT` and `CONDUCTOR_PORT`.
- **Filter line:** the muted line above the list that names active filters, hidden rows and unsaved view changes.

## Status & amendments

**Status:** Approved 2026-12-02 on the companion.

**Amendments:**

- 2026-12-02, tech-spec survey: a terminal bell does set the unread flag today. Owner chose to keep bell unread as is and exclude it from Needs you (SC-10, Interaction).
- 2026-12-02, tech-spec survey: All's saved state was ambiguous. Owner chose: Display changes on All persist as today, only filters are unsaved changes (The model, SC-2, Interaction).
- 2026-12-02, tech-spec survey: older hosts already accept the archived flag. Owner chose: Archive on an older host hides the row everywhere without sleeping it (SC-24, Reach).
- 2026-12-25, FAB-189: rule-based sections shipped as saved views shown on All (SC-27). A section is a filtered copy above the groups, not a new kind of group, so manual placement survives every rule edit.

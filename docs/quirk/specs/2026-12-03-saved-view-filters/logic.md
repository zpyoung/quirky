# Saved worktree views remember every filter

A saved worktree view keeps every Filter menu setting, not just group, sort and the row filters. Switching views changes the whole filter set, and editing a filter inside a view no longer changes every other view.

## The problem this fixes

A saved view already stores group, sort and the row filters (projects, hosts, tags, and the hide default-branch, automation, CLI, detached-HEAD and other-devices toggles). Four Filter menu rows skip the view and write global state:

- **Activity window** (All, Live only, Today, Week, Month, Custom N days). On desktop this control takes the place of the view-aware Hide sleeping row, so even Live only bypasses the view.
- **Hide merged/closed reviews**, a per-device setting.
- **Hide passing checks**, a per-device setting.
- **Hide archived**, held per window and reset on reload.

So a view saved as "This week" with Hide merged/closed reviews on doesn't keep either one. Switching to All still shows only this week with merged reviews hidden, and changing the window inside "This week" changes every view, with no Changed mark and nothing to revert.

A related bug: the paths that ask "is this row visible?" without the mounted sidebar read the global filter settings for every filter. Those paths are the collapsed-sidebar Cmd+1–9 fallback, hidden-workspace notification muting, the jump-to-workspace hidden check, and the child-workspaces toggle. On a saved view with a project filter they disagree with what the sidebar shows.

## Conceptual model

The state a view stores is **filters + group + sort**, and its filters come in two groups:

- **Row filters**, unchanged.
- **Activity and review filters**, new: activity window with its custom day count, hide merged/closed reviews, hide passing checks, hide archived.

Every part of the view machinery treats the two groups as one filter set: window drafts, the Changed mark, Save, Revert, Clear filters and the Filter badge.

Display settings (card layout, shown properties, agent activity layout) stay panel-wide and aren't part of a view.

The activity window owns Live only. A view's row-filter hide-sleeping value is always written to match the window, on only when the window is Live only. That way a reader that only knows the row filters, such as the phone, still sees Live only. A view with no activity group reads as Live only when its hide-sleeping value is on, and as All otherwise.

The activity window is stored as a relative range ("Week", "Custom 14 days"), so a view keeps the same meaning as time passes.

## Data flow

Saved views live on the host as part of its shared UI state, and every client reads that list. The desktop window, a paired browser client and the phone all do.

A desktop or paired window resolves the view it's showing from three inputs: the saved view, the window's unsaved draft for it, and the shared settings when the view is All. The resolved filter set then drives everything that depends on which rows are visible: the sidebar list, the Filter badge, the filter line and the Cmd+1–9 numbering.

Edits flow back by view:

- On a saved view, an edit lands in the window's draft until Save writes it to the host.
- On All, the activity window and review toggles write the shared settings, as they do today.
- Hide archived on All stays in the window only.

## Behavior and scenarios

1. **SC-1: Switching views changes the whole filter set**
   - **Given** a view "This week" with activity Week and Hide merged/closed reviews on, and a view "Everything" with activity All and both review toggles off
   - **When** the user switches from "This week" to "Everything"
   - **Then** the list shows workspaces of any age, including merged reviews, and "This week" is unchanged when the user switches back
   - **Data before:** **"This week" view**: activity Week; hide merged/closed on; **"Everything" view**: activity All; hide merged/closed off
   - **Walkthrough:**
     1. The user opens "This week": ✓ only workspaces active in the last 7 days, merged reviews hidden
     2. The user switches to "Everything": ✓ all workspaces, merged reviews shown
     3. The user switches back to "This week": ✓ the list from step 1 again
   - **Data after:** **"This week" view**: activity Week; hide merged/closed on; **"Everything" view**: activity All; hide merged/closed off

2. **SC-2: Editing one of the four in a saved view is a draft**
   - **Given** the window shows saved view "This week" with activity Week
   - **When** the user sets the activity window to Month
   - **Then** the list widens to the last 30 days in this window only. The tab shows Changed with Save and Revert, and no other view or window moves. Revert restores Week, and Save writes Month to the view.
   - **Data before:** **"This week" view**: activity Week; **Window draft**: none
   - **Walkthrough:**
     1. The user picks Month: **Window draft** gets activity Month; ✓ tab shows Changed
     2. (a) The user clicks Revert: ✓ the draft is cleared and the list goes back to the last 7 days
     3. (b) The user clicks Save: ✓ **"This week" view** gets activity Month and the draft is cleared
   - **Data after:** (a) **"This week" view**: activity Week; (b) **"This week" view**: activity Month

3. **SC-3: Show archived from the filter line is a draft edit**
   - **Given** a saved view with archived hidden and two archived workspaces in its scope
   - **When** the user clicks Show archived on the filter line
   - **Then** the two archived workspaces appear and the view shows Changed. Saving keeps archived visible in that view.

4. **SC-4: All keeps writing the shared settings**
   - **Given** the window shows All
   - **When** the user sets the activity window to Today or turns on Hide passing checks
   - **Then** the change persists across restarts as it does today. Hide archived on All still resets to on when the window reloads.

5. **SC-5: Save as view from All moves both groups**
   - **Given** All has activity Week set and no other filter
   - **When** the user picks Save as view and names it "Recent"
   - **Then** All shows Changed and offers Save as view because a time window alone counts as a filter. "Recent" holds activity Week, and All goes back to defaults: activity All, review toggles off, archived hidden.
   - **Data before:** **All**: activity Week; **Saved views**: none
   - **Walkthrough:**
     1. The user sets Week on All: ✓ All shows Changed and Save as view
     2. The user saves as "Recent": **"Recent" view** created with activity Week
     3. ✓ All resets to activity All and the window switches to "Recent"
   - **Data after:** **All**: activity All; **"Recent" view**: activity Week

6. **SC-6: Views saved before the update open with defaults**
   - **Given** a view saved before this change with hide sleeping on, and another with hide sleeping off
   - **When** either view opens after the update
   - **Then** the first opens with activity Live only and the second with activity All. In both, the review toggles are off and archived is hidden. Nothing is copied from the current global settings.
   - **Data before:** **"Live" view**: hide sleeping on; no activity group; **"Repo" view**: hide sleeping off; no activity group
   - **Data after:** **"Live" view**: ✓ activity Live only; review toggles off; archived hidden; **"Repo" view**: ✓ activity All; review toggles off; archived hidden

7. **SC-7: Needs you ignores the new group**
   - **Given** activity Week is set on All, and a workspace last active 10 days ago has an agent waiting on the user
   - **When** the user opens Needs you
   - **Then** that workspace is listed. Needs you applies no time window and no review hiding, and keeps archived hidden.

8. **SC-8: The Filter badge reads the view on screen**
   - **Given** a saved view with activity Week and Hide passing checks on, and All with no filters
   - **When** the user switches between them
   - **Then** the Filter button shows 2 on the saved view and no count on All. Hide archived never counts.

9. **SC-9: Everything that asks "is this row visible?" follows the view**
   - **Given** a saved view filtered to one project, while All shows three projects
   - **When** the user presses Cmd+1 with the sidebar collapsed, a workspace in a hidden project rings, or the user jumps to a workspace from the activity thread
   - **Then** Cmd+1 opens the first row the saved view shows. The notification mute follows the view's filters, keeping its existing exemption: project and host filters never mute, so lineage parents and other-host rows still notify. The jump reports "hidden by sidebar filters" exactly when the view hides it.

10. **SC-10: Folder workspaces**
    - **Given** a saved view with activity Week and Hide merged/closed reviews on
    - **When** it lists a folder workspace last active 20 days ago and one active today
    - **Then** the activity window applies to folder workspaces as it does today, so only today's folder workspace shows. The review toggles never hide a folder workspace.

11. **SC-11: A paired client on an older host**
    - **Given** a paired client connected to a host that doesn't advertise support for the new filter group
    - **When** the user changes one of the four in a saved view, then renames and stars the view
    - **Then** the four rows are read-only in that saved view, and the Filter menu says the host needs an update to save these filters. Rename, star and the row filters save normally.

12. **SC-12: An older client writing to a newer host**
    - **Given** a newer host whose view "This week" holds activity Week, and an older paired client that doesn't know the new group
    - **When** the older client renames "This week"
    - **Then** the view is renamed and still holds activity Week

13. **SC-13: The phone**
    - **Given** a saved view with activity Live only and Hide passing checks on
    - **When** the phone opens it
    - **Then** the phone applies Live only and keeps hiding archived as it does today. It doesn't apply Hide passing checks, so rows with passing checks can show. Nothing the phone does erases the new group, because the phone never writes the saved-view list.

## Key decisions and rationale

- **Every Filter menu row belongs to the view.** Leaving any filter global is what makes views leak into each other, which is the bug being fixed.
- **A second filter group on the view, apart from the row filters.** The row-filter type and its evaluator are shared with the phone and the server. They would need review, check and activity facts they don't have, and changing them adds conflicts with upstream. The activity and review filters stay in the `fork-*` modules that already apply them.
- **Old views open with defaults.** Copying today's global values into old views would differ by device, since the review toggles are per-device. A view should never change because of an unrelated setting.
- **All keeps writing the shared settings.** Only saved views change behavior, so All looks the same after a restart.
- **Edits are drafts.** These four filters behave like the rest of the Filter menu: Changed, Save and Revert.
- **Needs you uses defaults.** A workspace that needs the user should never be hidden by a filter the user can't see or change on that tab.

## Scope and non-goals

In scope:

- The four filters join saved views on desktop and paired clients, including drafts, Changed, Save, Revert, Clear and the badge.
- The Cmd+1–9 path and the other consumers of the shared visible-rows inputs follow the window's view.
- Compatibility gating for older hosts and preservation against older clients.

Not in scope:

- Phone controls for the four filters, and phone-side evaluation of time windows and review toggles.
- Making display settings part of a view.
- Persisting Hide archived on All.

## Decisions Locked

**Scope**

- A saved view remembers every Filter menu row: activity window with custom days, hide merged/closed reviews, hide passing checks and hide archived, plus the existing row filters.

**Existing views**

- They open with filter defaults, and Live only carries over from hide sleeping.

**All view**

- Edits to the activity window and review toggles write the shared setting, as today.
- Save as view moves both filter groups into the new view and resets All.
- Hide archived on All keeps resetting on reload.

**Unsaved changes**

- Editing one of the four in a saved view marks it Changed with Save and Revert, in this window only.
- The Filter badge counts the same filters as today, read from the view on screen.

**Remote and phone**

- On an older host, the four can't be saved into a view, and the Filter menu says the host needs an update.
- The phone keeps the new group intact and gets no new controls.

**Approach**

- A second filter group on the saved view, kept apart from the shared row filters.

**UX review**

- Skipped. No screens or controls change.

## Industry Insights

- Products that add filters after views were saved usually treat a missing value as "no filter". GoodData resets new filters to All when an older saved view is applied. ([GoodData](https://www.gooddata.ai/docs/cloud/create-dashboards/filters/saved-views/))
- Notion, Jira and GitHub Projects save filters, grouping and sorting together per view. Linear separates display options from filters. ([Notion](https://www.notion.com/help/views-filters-and-sorts), [Atlassian](https://support.atlassian.com/jira-software-cloud/docs/save-and-share-views-from-your-list/), [Linear](https://linear.app/docs/display-options))
- Unsaved drafts that are keyed too broadly leak between views. Keying them by view fixes it. ([Platform-Collective PR #143](https://github.com/Platform-Collective/platform/pull/143))
- A relative date filter has to stay relative. Storing the day it was saved breaks "last 7 days". ([withmarfa/marfa #3563](https://github.com/withmarfa/marfa/issues/3563))
- A filter that silently stops applying is a common complaint about saved views, so a filter that can't apply should be surfaced. ([Pixso](https://pixso.net/tips/saved-table-views-ux/))
- Option-validation research wasn't run for the three approaches. They differ only in where the filters sit in this repo's code, so outside sources wouldn't settle the choice.

## Deferred Ideas

- Phone controls for the activity window, review toggles and archived, plus the per-row review and check data the phone would need to evaluate them.
- [tech-spec] How the host preserves a view's activity and review filters when an older client's write leaves them out. Options are merging on the host, or storing the group outside the strictly validated view object.
- [tech-spec] Trimming each view's new group inside a `ui.set` to an older host, since today's older-host trimming only drops top-level keys and the view schema is strict.
- [tech-spec] The exact list of consumers of the shared visible-rows inputs (Cmd+1–9, hidden-workspace notification muting, the child-workspaces toggle, possibly Cmd+J) and which of them should follow the window's view.
- [tech-spec] How a view's hide-sleeping value and activity window are reconciled if a stored view holds conflicting values.

## Glossary

- **Saved view**: a named, stored filter, group and sort set shown as a tab in the worktree sidebar.
- **All**: the built-in view that shows the shared settings.
- **Needs you**: the built-in view listing workspaces waiting on the user. Its filters are fixed.
- **Row filters**: the filters every surface already shares: projects, hosts, tags, and the hide default-branch, automation, CLI, detached-HEAD and other-devices toggles.
- **Activity and review filters**: the new group on a saved view, holding the activity window, hide merged/closed reviews, hide passing checks and hide archived.
- **Activity window**: the relative time range a workspace's last activity must fall in, or Live only for workspaces with running sessions.
- **Draft**: a window's unsaved edits to a saved view.
- **Older host**: a host that doesn't advertise support for the activity and review filter group.

## Status & amendments

**Status:** Approved. Tech spec: authored (crosses the shared, renderer and main subsystems), see [tech.md](tech.md).

**Amendments:**

- 2026-12-03, from the tech-spec code survey. These correct three factual claims. No locked decision changes.
  - The Cmd+1–9 claim in "The problem this fixes" overstated the bug. While the sidebar is mounted, Cmd+1–9 already reads the rows the sidebar shows for the view. The paths that ignore the view are the ones that don't use the sidebar's list: the unmounted-sidebar fallback for Cmd+1–9, hidden-workspace notification muting, the "hidden by sidebar filters" check when jumping to a workspace, and the child-workspaces toggle. SC-9 now covers all of them. SC-9 also keeps notification muting's existing exemption for project and host filters.
  - SC-7: today Needs you already ignores the activity window and review toggles for git worktrees. Only folder workspaces in Needs you are still trimmed by the activity window, and that gets fixed.
  - SC-11: on an older host, the four rows in a saved view are read-only and show the update note. Before, edits applied in the window but couldn't be saved. That kept an unsaveable draft open, and Save would have dropped the edit. The locked decision is unchanged: the filters can't be saved into a view there, and the menu says so.

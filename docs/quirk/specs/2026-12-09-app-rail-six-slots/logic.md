# App rail and six slots: Quirky's window layout after the upstream port

This spec decides how upstream Orca's app rail and full-page destinations fit into Quirky's window, and how much of v1's tool-slot layout comes back. It is written for the owner, who signs it off, and for the agents running the wave-2 port lanes. It gates `port-app-rail` (app rail, Workbench pages, Artifacts page) and `port-appearance` (tabs restyle, themes, sidebar polish, floating workspace), which waits for it.

## The answer

Quirky takes upstream's rail idea and its pages, and brings back v1's six tool slots around it. The window gets an always-visible icon stripe on each side. The left stripe holds tools, then a group of six pages, then More and the account button. Tools open in six fixed slots around the center tabs, and the bottom row spans the full width. A page covers everything between the stripes until you leave it.

It arrives in one switch. `port-app-rail` replaces today's left and right sidebars with the new shell in one release, carrying the user's open panel, widths and hidden rows over. `port-appearance` then restyles inside it.

The signed-off mock is [mock/mock.html](mock/mock.html), with its screen inventory in [mock/screens.md](mock/screens.md). This spec cites its screens by name and spends its words on the rules a mock can't show.

## Conceptual model

### The window

The window has five parts (mock **workspace**, default state):

- **Window bar.** v1's bar: project switcher, worktree switcher, new worktree, back and forward, New agent, the needs-you count, search and overflow. Center tabs move off it onto the center card.
- **Left stripe.** One column, always visible. Tool icons for the left slots on top, a divider, the pages group, More, then the bottom-left tool icons and the account button at the foot.
- **Work area.** The left column (left top and left bottom slots), the center card, and the right column (right top and right bottom). Under all three, a bottom row that spans the full width and holds bottom left and bottom right.
- **Right stripe.** Tool icons for the right slots on top, and the bottom-right tool icons at its foot.
- **Status bar.** Its items open popups, as in v1 (mock **workspace**, the agents-working popup).

Everything sits in v1's frame-and-cards look: each open slot and the center are separate rounded cards on the frame colour. Icons stay monochrome Lucide, and colours come from the graphite tokens in `src/renderer/src/assets/main.css`.

### Tools live in slots

A **tool** is a panel that fits a slot. Each tool has one home slot at a time and an icon in that slot's stripe group. The default homes are:

| Slot         | Tools, in stripe order                       |
| ------------ | -------------------------------------------- |
| Left top     | Worktrees                                    |
| Left bottom  | Needs you, Issues, Heimdall, Workstreams     |
| Right top    | Avatar                                       |
| Right bottom | Files, Source control, Checks, plugin panels |
| Bottom left  | Agent sessions, Loops                        |
| Bottom right | Session info, Ports                          |

- A slot shows at most one tool. Clicking a tool's icon opens it in its slot and replaces whatever was there. Clicking the icon of the tool that's showing closes the slot.
- A column, or the bottom row, disappears when all its slots are closed, and the center takes the space.
- Two open slots in one column split it. The split, every column width and the bottom row's height can be dragged (mock **slot-panel**).
- A focused slot shows its panel controls (move, hide, close) in its header. Unfocused headers stay quiet, which is v1's focus rule.

**Loops** is the one new tool. It lists every loop across worktrees with its status and iteration count, and clicking a row focuses that loop's terminal (mock **loops-tool**). Today loops only show per terminal pane, so there's no overview to move.

### Pages take over the work area

A **page** is a full destination. The pages group holds six: Tasks, Automations, Artifacts, Skills, Plugins and Mobile. Opening one replaces everything between the two stripes, covering the slots, the center and the bottom row (mock **automations-page**, **artifacts-page**). The window bar, the stripes and the status bar stay.

- Terminals and agents keep running underneath, and closing the page brings the slots back exactly as they were.
- Issues and Heimdall are tools with an **Open as page** button in their header. The page shows the same data with more room (mock **issues-page**).
- Plugins can contribute tools, center tabs and pages. A plugin page stays hidden in More until the user turns it on.
- Settings, Space, the workstream dashboard and the avatar rules keep their current entry points: the account menu, the status bar, Workstreams and the avatar. They open in the same page area and follow the same exit rules.
- The upstream Activity bell isn't ported. Needs you is the inbox, following the 2026-12-08 review's skip of the Activity inbox.

## Where the layout lives

The layout belongs to the user, not to a window or a workspace. It records each tool's home slot and its place in the stripe group, which tool each slot shows and whether the slot is open, the column widths and splits, the bottom row's height, and which tools and pages are hidden.

- **Every window uses it.** A change in one window applies to the others.
- **Workspace kind filters it.** Each tool says which workspaces it applies to: git worktrees, folder workspaces, SSH hosts. Switching to a workspace where a tool doesn't apply hides its icon. If that tool was open, its slot shows the next tool in the same group that does apply, and switches back when you return. Source control and Checks are git-only, and Ports is SSH-only (mock **workspace**, folder state).
- **Pages aren't saved.** A page belongs to the window that opened it, and a restart reopens to the slots.
- **Remote.** The layout stays on the Mac. Tool contents come from the workspace's host as they do today. If a host is too old to report loops, Loops says so instead of showing an empty list.
- **Phone.** Unchanged. The mobile app keeps its own tabs (Needs you, Avatar, Hosts).

### The switch carries your setup over

The new shell replaces the current sidebars in one release, with no setting to go back. The first launch after the update reads three things from the old layout:

- the open right-sidebar tab opens as that tool in its new slot
- the left and right sidebar widths become the column widths
- sidebar nav rows the user had hidden start hidden in More

Everything else starts at the first-launch defaults, with Worktrees and the avatar open (mock **workspace**, first-launch state). **Reset layout** in More returns to those defaults at any time.

## Key decisions and why

- **Stripes never hide.** NN/G measured hidden navigation used 27% of the time against 48% for visible navigation, and slower. Auto-hide would trade that for 40px.
- **Six slots, not upstream's rail alone.** Upstream's rail swaps whole views. Quirky's work happens beside the terminal (Needs you, the avatar, Files), so panels need to stay open next to the center, as in PyCharm and VS Code.
- **Six pages in the pages group.** Material 3 suggests 3 to 7 rail destinations. Anything past that goes to More instead of growing the stripe.
- **Tools never fold before pages.** In a short window, pages fold into More first, because a folded tool can't show its badge (mock **workspace**, short-window state).
- **One switch, no opt-out.** Two shells would mean two sets of tests and two layouts for `port-appearance` to restyle. The risk is real: in the JetBrains, Slack and VS Code redesigns, most complaints came when the opt-out was removed. The carry-over is this design's answer, because people keep their own setup even without a way back.
- **The bottom row spans the full width.** That's how PyCharm and VS Code do it, and it keeps the center card's height the same whichever side columns are open. The owner asked for it in the mock review.

## Behavior and scenarios

### Opening and closing tools

1. **SC-1 Open a tool into an occupied slot**
   - **Given** Needs you is showing in left bottom
   - **When** the user clicks the Issues icon
   - **Then** left bottom shows Issues, the Issues icon is marked active, and the Needs you icon is not
   - **Data before:** **Left bottom slot**: showing Needs you; open
   - **Walkthrough:**
     1. The user clicks the Issues icon in the left stripe's lower group
     2. Left bottom swaps Needs you for Issues
   - **Data after:** **Left bottom slot**: ✓ showing Issues; open

2. **SC-2 Close the last slot in a column**
   - **Given** right top shows the avatar and right bottom is closed
   - **When** the user clicks the Avatar icon
   - **Then** right top closes, the right column disappears, and the center card widens to the right stripe
   - **Data before:** **Right top slot**: showing Avatar; open. **Right bottom slot**: closed
   - **Walkthrough:**
     1. The user clicks the Avatar icon, which is active
     2. Right top closes; no slot in the right column is open
   - **Data after:** **Right top slot**: ✓ closed. **Right column**: ✓ hidden. **Center card**: ✓ reaches the right stripe

3. **SC-3 One bottom tool fills the row**
   - **Given** the bottom row is closed
   - **When** the user clicks the Loops icon
   - **Then** the bottom row appears at full width under both columns, and Loops takes the whole row until a bottom-right tool opens beside it

### Workspace kind

4. **SC-4 Switch to a folder workspace with Source control open**
   - **Given** right bottom shows Source control in a git worktree
   - **When** the user switches to a folder workspace
   - **Then** the Source control and Checks icons hide, right bottom shows Files, and switching back to a git worktree shows Source control again
   - **Data before:** **Right bottom slot**: showing Source control. **Right stripe group**: Files, Source control, Checks
   - **Walkthrough:**
     1. The user picks "design-notes"* (a folder workspace) in the worktree switcher
     2. Source control and Checks don't apply to folders; their icons hide
     3. Right bottom shows the next tool in its group that applies: Files
     4. The user switches back to "app-rail-design"* (a git worktree)
   - **Data after:** **Right bottom slot**: ✓ showing Files in the folder workspace; ✓ showing Source control again in the git worktree. **Saved layout**: unchanged

5. **SC-5 Ports on an SSH workspace**
   - **Given** a local git worktree is selected
   - **When** the user switches to a worktree on an SSH host
   - **Then** the Ports icon appears in the right stripe's foot group, after Session info

### Pages

6. **SC-6 Open a page and come back**
   - **Given** Worktrees, Needs you, the avatar, Files and Loops are open
   - **When** the user clicks Automations in the pages group, then presses Esc
   - **Then** Automations covers everything between the stripes while terminals keep running, and Esc returns the same five tools in the same slots at the same sizes
   - **Page exits:**

     | Action on a page               | Result                                           |
     | ------------------------------ | ------------------------------------------------ |
     | Esc                            | ✓ back to slots                                  |
     | Back in the window bar         | ✓ back to slots                                  |
     | Clicking the same page icon    | ✓ back to slots                                  |
     | Clicking any tool icon         | ✓ back to slots, with that tool opened           |
     | Switching worktree             | ✓ back to slots                                  |
     | Clicking a different page icon | ✓ the other page, with no slots shown in between |

7. **SC-7 Issues opened as a page**
   - **Given** Issues is showing in left bottom
   - **When** the user clicks Open as page in its header
   - **Then** the Issues page covers the work area, and leaving it returns to the slots with Issues still in left bottom (mock **issues-page**)

8. **SC-8 Restart with a page open**
   - **Given** Artifacts is open in a window
   - **When** the user quits and relaunches Quirky
   - **Then** the window reopens to the slots, with no page open

### Customizing

9. **SC-9 Drag a tool to another slot**
   - **Given** Issues lives in left bottom
   - **When** the user drags the Issues icon onto the right stripe's top group
   - **Then** every stripe group shows as a drop target during the drag, and Issues lives in right top from then on, in every window
   - **Data before:** **Issues**: home slot left bottom
   - **Walkthrough:**
     1. The user starts dragging the Issues icon; all six stripe groups highlight as drop targets
     2. The user drops it on the right stripe's top group
   - **Data after:** **Issues**: ✓ home slot right top; icon after Avatar. **Other windows**: ✓ show the same placement

10. **SC-10 Move, hide and shortcut from the right-click menu**
    - **Given** any tool icon
    - **When** the user right-clicks it
    - **Then** the menu offers Move to (all six slots, the current one checked), Hide, and Shortcut; Hide moves the icon into More

11. **SC-11 Short window folds pages first**
    - **Given** the window is too short for every icon in the left stripe
    - **When** it shrinks further
    - **Then** pages fold into More from the bottom of the pages group up, More shows a dot, and tool icons fold only after every page has
    - **Data before:** **Left stripe**: 5 tools, 6 pages, More, 2 bottom tools, account
    - **Walkthrough:**
      1. The window shrinks past the point where the pages group fits
      2. Mobile, Plugins, Skills and Artifacts fold into More, in that order
    - **Data after:** **Left stripe**: ✓ 5 tools, 2 pages, More with a dot, 2 bottom tools, account. **More menu**: ✓ "Folded (window too short)" lists Artifacts, Skills, Plugins, Mobile

12. **SC-12 Reset layout**
    - **Given** the user has moved and hidden tools
    - **When** they pick Reset layout in More
    - **Then** every tool returns to its default home, hidden tools and pages come back, and only Worktrees and the avatar are open

### First run and empty states

13. **SC-13 First launch after the update**
    - **Given** a user had the right sidebar on Source control at 340px*, the left sidebar at 280px*, and the Tasks nav row hidden
    - **When** they launch the release that brings the new shell
    - **Then** Source control opens in right bottom with the avatar above it in right top, the right column is 340px* wide, the left column takes 280px* with Worktrees open, and Tasks starts hidden in More
    - **Data before:** **Old layout**: right sidebar tab Source control; right width 340px*; left width 280px*; hidden nav rows: Tasks
    - **Walkthrough:**
      1. Quirky starts with the new shell and finds the old layout
      2. It opens Source control in right bottom, opens the avatar in right top as first launch does, and sets the right column to 340px*
      3. It sets the left column to 280px* and opens Worktrees in left top
      4. It hides the Tasks page in More
    - **Data after:** **Saved layout**: ✓ right top showing Avatar; ✓ right bottom showing Source control; ✓ right column 340px*; ✓ left top showing Worktrees; ✓ left column 280px*; ✓ Tasks hidden. **Everything else**: ✓ first-launch defaults

14. **SC-14 Brand-new install**
    - **Given** a new install with no projects
    - **When** Quirky opens
    - **Then** Worktrees shows its add-project prompt and the center says no worktree is selected (mock **workspace**, empty state)

15. **SC-15 Empty, loading and error in a slot or page**
    - **Given** any tool or page
    - **When** it has nothing to show, is loading, or fails
    - **Then** it shows the matching state inside its own card and never affects the rest of the window
    - **States:**

      | State   | Shown                                                                                           |
      | ------- | ----------------------------------------------------------------------------------------------- |
      | Empty   | what would appear, plus the one action that fills it, such as "No loops running · Start a loop" |
      | Loading | the header stays; skeleton rows fill the body so the layout doesn't jump                        |
      | Error   | a message and Retry inside the slot or page; a failed plugin panel offers Reload                |

## In scope and out of scope

`port-app-rail` lands the whole shell in one switch: the window bar, stripes, six slots, the full-width bottom row, the Loops tool, the six Workbench pages with Artifacts, More, the account button, the carry-over and Reset layout.

`port-appearance` waits for it, then restyles inside it: tabs, themes, sidebar polish, the floating workspace, and upstream's customizable + menu. The + menu's agent rows use the agent picker from the `agent-picker-design` session (mock **plus-menu**).

Out of scope:

- the phone app
- auto-hide stripes
- coloured tool icons
- layouts per workspace or per window
- more than one tool showing in a slot at once (no tabs inside a slot)
- the upstream Activity bell
- Windows or Linux

## Done when

- every screen state in the signed-off mock is an acceptance item (see [Screens](#screens)), and the built app matches it
- a CDP screenshot sweep of those states in dark and light passes, using hidden windows per AGENTS.md
- the owner takes one look at the end

## Screens

Mock: [mock/mock.html](mock/mock.html) (v2, signed off). Inventory: [mock/screens.md](mock/screens.md).

| Screen                   | State        | Acceptance   |
| ------------------------ | ------------ | ------------ |
| Workspace                | default      | matches mock |
| Workspace                | first-launch | matches mock |
| Workspace                | folder       | matches mock |
| Workspace                | short-window | matches mock |
| Workspace                | dragging     | matches mock |
| Workspace                | empty        | matches mock |
| Rail page: Automations   | default      | matches mock |
| Rail page: Automations   | empty        | matches mock |
| Rail page: Automations   | loading      | matches mock |
| Rail page: Automations   | error        | matches mock |
| Rail page: Artifacts     | default      | matches mock |
| Rail page: Artifacts     | selection    | matches mock |
| Rail page: Artifacts     | empty        | matches mock |
| Rail page: Artifacts     | loading      | matches mock |
| Rail page: Artifacts     | error        | matches mock |
| Issues, opened as a page | default      | matches mock |
| Slot panel states        | default      | matches mock |
| Slot panel states        | empty        | matches mock |
| Slot panel states        | loading      | matches mock |
| Slot panel states        | error        | matches mock |
| Loops tool               | default      | matches mock |
| Loops tool               | empty        | matches mock |
| + menu                   | default      | matches mock |
| + menu                   | customize    | matches mock |

Skipped states, by design: the workspace has no loading or error state of its own (each tool shows its own), Issues as a page keeps today's empty and error states, and Loops has no tool-level error (a loop's failure shows on its row).

### Open questions from the mock's gaps

Each of these mocked elements has no component in the repo yet. The tech spec decides whether to build new or extend something that exists.

- **Project switcher and its popup** (`project-switcher`, `project-popup`): build new for the window bar, or reuse the sidebar's current project picker?
- **Worktree switcher** (`worktree-switcher`): build new, or adapt the worktree list's search?
- **More menu** (`more-menu`): build on the shared dropdown menu, with sections for hidden, folded and Reset layout?
- **Loops tool and its empty state** (`slot-bottom-left`, `loops-empty`): new, reading the loops Quirky already tracks per worktree.
- **Slot host, splits and resizing** (`slot-host`): new; it replaces the sidebar layout.
- **Bottom-slot icons at the stripe foot** (`stripe-foot`): part of the new stripes.
- **Drop target while dragging** (`drop-target`): part of the new stripes.
- **Panel header with focus controls** (`panel-header`): new, shared by every tool.
- **Failed plugin panel with Reload** (`panel-error`): new, shared by every plugin panel.

## Decisions Locked

**Scope**

- The session decides the app rail, its full-page destinations, and how much of v1's tool-slot layout comes back.
- Pages that port: the app rail, the Workbench rail pages, and the Artifacts page (2026-12-08 review).
- Look: graphite, STYLEGUIDE.md tokens (2026-12-08 review).
- The rest of v1's shell comes along: frame and cards, clickable status bar popups, and focus revealing panel controls. Tool icons stay monochrome Lucide.
- Rollout: replaces the current layout outright. The open right-sidebar tab, widths and hidden nav rows carry over.
- Phone app: unchanged, desktop only.
- How it arrives: one switch. `port-app-rail` lands the whole shell with the Workbench pages and Artifacts, and `port-appearance` restyles inside it.

**Slot extent**

- All six slots: four side slots plus bottom left and bottom right.
- One left column: tool icons, a divider, then page icons.
- The saved layout is per user and shared by every window.
- A tool that doesn't apply to the workspace hides its icon, its slot shows the next tool in the group, and it comes back on return.
- The bottom row spans the full window width under the left and right columns (mock v1 review).

**Rail contents**

- Default placement as in [Tools live in slots](#tools-live-in-slots).
- Window bar: v1's bar. Center tabs move onto the center card.
- Settings and Help: an account button at the rail's foot, as upstream does.
- Workstreams: its own tool, left bottom by default.
- Upstream's Activity bell is not ported, and Needs you takes its place.
- Bottom slots: a new Loops tool joins Agent sessions bottom left, and Session info moves to bottom right with Ports.

**Pages or panels**

- A page covers everything between the stripes. Slots return as they were, and terminals keep running.
- Getting back: Esc, Back, the page icon again, any tool icon, or switching worktree.
- Issues and Heimdall: tools with an Open as page button.
- Plugins: tools, center tabs and pages. Plugin pages stay hidden until turned on.

**Customization**

- Moving tools: drag between stripe groups, or right-click for Move to, Hide and Shortcut.
- Showing and hiding: one More menu at the end of the pages group holds hidden and folded tools and pages, with show and hide toggles.
- Auto-hide: none. Stripes are always visible.
- - menu: pull in upstream's customizable + menu with `port-appearance`. Agent rows follow the agent picker design.

**Behavior and success**

- First launch: Worktrees and the avatar open, everything else closed.
- Done when: each screen state matches the signed-off mock, plus a dark and light CDP screenshot sweep and one owner look at the end.
- UX review: signed off at mock v2.

## Industry Insights

- **Visible navigation gets used.** NN/G found desktop users used hidden navigation 27% of the time against 48% for visible navigation, and were slower with it. This is why the stripes never auto-hide. [nngroup.com/articles/hamburger-menus](https://www.nngroup.com/articles/hamburger-menus/), [nngroup.com/articles/menu-design](https://www.nngroup.com/articles/menu-design/)
- **Rails suit 3 to 7 destinations.** Material 3 and Android's Compose guidance both put a navigation rail at 3 to 7 main destinations, with icons that need tooltips and a visible active state. The pages group holds six, and the rest go to More. [m3.material.io navigation rail](https://m3.material.io/components/navigation-rail/guidelines), [developer.android.com navigation rail](https://developer.android.com/develop/ui/compose/components/navigation-rail)
- **Redesign complaints track lost opt-outs.** JetBrains' New UI drew its strongest pushback when the classic UI stopped being available, and Slack's 2023 sidebar redesign drew the same over lost personal setup. This shaped the carry-over. [geoff.space on JetBrains forcing the New UI](https://geoff.space/2024/08/jetbrains-forces-new-ui/), [sdtimes.com New UI default](https://sdtimes.com/softwaredev/jetbrains-new-ui-is-now-default-across-all-ides-in-2024-2-update/), [fastcompany.com on the Slack redesign](https://www.fastcompany.com/90972862/four-ways-the-confusing-slack-redesign-is-making-it-hard-to-work-today), [tidbits.com restoring the Slack sidebar](https://tidbits.com/2023/09/21/how-to-restore-the-slack-workspace-sidebar/)
- **IDEs dock tools around the editor.** JetBrains tool window stripes and VS Code's movable views and panel are the model for the slots. VS Code can justify its panel across the full width, the arrangement the bottom row uses. [jetbrains.com New UI](https://www.jetbrains.com/help/idea/new-ui.html), [code.visualstudio.com custom layout](https://code.visualstudio.com/docs/configure/custom-layout)
- **Migrate the frame first, then routes.** Meta's Astryx migration guide moves the app frame before individual routes, which fits landing the whole shell in one switch and restyling inside it afterwards. [astryx.atmeta.com migration](https://astryx.atmeta.com/docs/migration)
- **Docking layouts have two known traps.** Docking libraries reload an iframe when its panel moves to a new parent, and none of them migrate saved layouts between versions for you. Both go to the tech spec. [dockview.dev panel rendering](https://dockview.dev/docs/core/panels/rendering/), [golden-layout issue 154](https://github.com/golden-layout/golden-layout/issues/154)

## Deferred Ideas

- `[tech-spec]` Moving a tool that hosts an iframe (a plugin panel or a browser view) between slots can reload it. The tech spec decides how a move keeps its state.
- `[tech-spec]` The saved layout needs a version and a migration path, so a later release can add, rename or remove tools without breaking anyone's layout.
- `[tech-spec]` Drag-and-drop needs a keyboard path. Move to in the right-click menu covers it for now, and the tech spec checks it meets the accessibility bar.

## Glossary

- **Stripe:** the always-visible icon column on the left or right edge.
- **Stripe group:** the icons on a stripe that belong to one slot.
- **Slot:** one of six fixed places a tool can show: left top, left bottom, right top, right bottom, bottom left, bottom right.
- **Bottom row:** bottom left and bottom right together, spanning the full width under both columns.
- **Tool:** a panel that lives in a slot, such as Worktrees, Avatar or Loops.
- **Home slot:** the slot a tool opens in. The user can change it.
- **Page:** a full destination that covers everything between the stripes, such as Automations or Artifacts.
- **Pages group:** the page icons in the left stripe, between the tools and More.
- **Folded:** pushed into More because the window is too short to show it.
- **Carry-over:** the one-time read of the old sidebar layout on the first launch of the new shell.

## Status & amendments

**Status:** Approved by the owner on 2026-12-09.

**Amendments:** none.

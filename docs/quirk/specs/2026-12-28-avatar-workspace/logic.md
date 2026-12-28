# Avatar Workspace

## Status & amendments

**Status:** Approved 2026-12-28. [Tech spec](tech.md): desktop chat, workspace and shell integration.

**Amendments:** None.

## Conceptual model

Avatar Workspace is the existing desktop Floating Workspace with the current Avatar conversation pinned first. Today, asking Avatar for help means opening a sidebar separate from the tools you’re using. With this change, you can switch from a terminal to chat or put the two side by side without leaving the floating panel.

## Decisions Locked

### Layout

- Keep the existing panel, tab strip, window controls, geometry and tool behavior. Use the approved Avatar Workspace v3 mock.
- Pin one Avatar tab first in the original group. It cannot move, close, duplicate or disappear on Close All. Keep other tabs free to split and move.
- Show the existing Avatar chat, including its header, Rules, conversation, decisions, context chip and composer. Never start a terminal for this tab.
- Start a fresh workspace in chat. Preserve existing tabs, splits and selection on upgrade.
- When a split no longer fits, show the focused pane and let the user switch panes. Restore the split when space permits.

### Navigation

- The existing workspace shortcut toggles the panel and resumes the last active tab.
- Keep one launcher in the configured workspace location. Show Avatar status and attention count. Clicking it or following an Avatar entry point focuses chat, even if another tab is active.
- Remove the right sidebar Avatar tab. Leave unrelated sidebar content alone.

### Context

- Keep one conversation and one set of tools across project and folder switches.
- Suggest the underlying project or folder for the next message, never the floating terminal. Let the user remove that suggestion for one send.
- Name the remote host in the suggestion. Switching targets does not change which Avatar receives the message.

### Availability

- Turning Avatar off hides its tab without disabling tools. Closing the last tool while Avatar is enabled returns to chat.
- An unexpected stop leaves available history readable with a recovery action. Disable sending until recovery.
- Respect disabled tools on upgrade. Keep chat reachable on its own if Avatar is enabled. Hide the launcher when both are off.

## Data flow

Opening the panel restores the selected tab. An explicit Avatar request selects the pinned conversation instead. When you send a message, Avatar receives the text and the context shown in Seeing, unless you cleared it. Replies and decision cards appear in the same conversation. Hiding the workspace or switching tabs does not end a session or change the destination of a result.

## Behavior & scenarios

### SC-1 · Ask without losing a terminal

**Given** a new workspace with Avatar running, **when** you open it, add a terminal, hide the panel and use the shortcut, **then** the terminal resumes. Clicking the launcher returns to the same conversation without closing the terminal.

**Screen sequence:** Avatar → Terminal 1 → hidden → Terminal 1 → Avatar with Terminal 1 still open.

### SC-2 · Resize a split

**Given** chat on the left and a focused note on the right, **when** you narrow the panel and widen it again, **then** the note stays focused and the original split returns. Closing the last tool leaves chat visible.

**Screen sequence:** Avatar beside Notes.md → Notes.md alone → Avatar beside Notes.md → Avatar alone.

### SC-3 · Switch to a remote folder

**Given** a local Avatar and an open floating terminal, **when** you select a remote folder and return to chat, **then** Seeing names the folder and host. Clearing it omits that context for the next send only. The conversation does not switch hosts.

**Example:** Seeing build-host / Docs → clear → send “What needs me?” without Docs → the next draft suggests build-host / Docs again.

### SC-4 · Upgrade with features disabled

**Given** an existing installation, **when** you upgrade, **then** neither disabled feature turns itself on. Re-enabling a feature does not discard saved tools.

| Avatar | Tools | Visible workspace |
| --- | --- | --- |
| On | On | Pinned chat and existing tabs |
| On | Off | Chat only |
| Off | On | Tools only; launcher resumes the workspace |
| Off | Off | No launcher or panel |

### SC-5 · Recover a stopped session

**Given** Avatar is enabled, **when** its session stops, **then** the pinned tab shows the reason and recovery action, keeps available messages read-only and leaves tools usable. A successful recovery enables sending again.

**Example:** A connection drops during review. The last reply remains visible, Send is disabled and the user can switch to Terminal 1 while reconnecting.

## Screens

[Approved mock v3](mock/mock.html) · [Screen inventory](mock/screens.md)

- **Avatar Workspace, default:** Match the original floating chrome and first-tab position. Show the current native chat with its history and controls. Adding a terminal opens a separate tab. Returning restores chat.
- **Avatar Workspace, empty:** Show Avatar’s existing greeting, project count, waiting summary and composer, not an empty tool picker or a shell prompt.

The conversation, usage figures and project names in the mock illustrate the layout. Use the actual session values.

## Scope & non-goals

Desktop only. Keep the mobile Avatar tab, existing tool availability, action permissions, Rules destination and result destinations unchanged. This does not give Avatar access to terminal contents or add new tools.

## Industry Insights

[Duck-UI](https://docs.duckui.com/docs/getting-started#split-view) keeps Home fixed while work tabs move. [VS Code](https://code.visualstudio.com/docs/configure/custom-layout#locked-editor-groups) distinguishes a pinned tab from a locked group. Pin only Avatar so other tabs can share the group. [Zed’s drag fixes](https://github.com/zed-industries/zed/releases/tag/v0.190.4) illustrate why a drop should never determine whether Avatar stays pinned.

## Deferred Ideas

None.

## Glossary

- **Original group:** The workspace’s initial tab group, home to the fixed Avatar tab.
- **Tools:** Existing floating workspace tabs other than Avatar, including terminals, notes and browser tabs.
- **Seeing:** The removable context suggestion above the Avatar composer.

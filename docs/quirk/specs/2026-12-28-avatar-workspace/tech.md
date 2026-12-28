# Avatar Workspace: desktop integration

Status: ready for implementation. [Approved behavior](logic.md). The approved mock illustrates placement, not a new chat renderer.

## Architecture and contracts

Paths below start at `/src/renderer/src/` in the checkout. Desktop React and Zustand own the projection. The runtime still owns the real conversation. No new persisted tab kind, fake terminal, RPC or settings migration.

### Navigation and availability

`components/avatar/avatar-workspace.ts` exports `useAvatarWorkspaceEnabled(): boolean`, `requestAvatarWorkspaceFocus(): void` and `useAvatarWorkspaceFocusRequest(): number`. The first uses the existing local capability and enabled state, not thread health. A request increments a monotonic renderer-local generation, including while unmounted. The surface consumes each generation once, including the first mount after a request. A shortcut toggle never increments it. The shell owns opening the panel; a focus request alone never toggles it closed.

`components/avatar/open-avatar-tab.ts` routes `openAvatarTab()` through that request and panel visibility. Keep `openAvatarRules()` unchanged. `app-shell/use-floating-workspace-panel.ts`, `AppWorkspaceShell.tsx`, `components/StatusBar.tsx` and the floating toggle use the same eligibility: tools or Avatar. Respect hydration, host capability and the configured trigger fallback. Keep tool-specific commands gated on tools alone. Remove the `components/RightSidebar.tsx` Avatar destination and handle restored obsolete selections. Keep underlying data when settings change.

### Pinned projection

`components/floating-terminal/FloatingTerminalPanelSurface.tsx` hosts the existing `components/tab-group/TabGroupSplitNodeTree.tsx` and `WorkspacePaneOverlayLayers`. The surface and group chrome own one fixed leading tab (`data-testid="avatar-workspace-tab"`, `aria-selected`), rendering `AvatarPane` from `components/avatar/AvatarPane.tsx` with `{ visible: boolean, focused: boolean }`. Preserve `data-testid="avatar-pane"`. With no tools, retain the same strip and controls but no empty-tool CTA replacing chat. Do not overwrite persisted tools or select a hidden terminal underneath chat. Gate shortcuts, drag, close and overlays on the actual visible selection. A tool activation leaves chat, except in a different visible split. Keep original group identity through splits, collapse and last-tool removal. Narrow mode selects a visible leaf without mutating saved splits. The focused group and chat selection survive hide/reopen. A launcher request takes precedence over restoration.

### Native conversation

`components/avatar/AvatarPane.tsx` passes visibility, focus and the current session to `ChatViewSlot`. Focus on reveal, not every poll. `use-avatar-state.ts` must distinguish unavailable, off, starting and stopped. Keep accessible history for the same stopped conversation, with no send or live action path. `AvatarDownBanner.tsx` owns recovery. `use-screen-context.ts` and `AvatarContextChip.tsx` use the underlying workspace and host for the one-send envelope. Don’t retarget the thread owner or expose floating contents.

## Fences and verification

Keep mobile, main-process session ownership, permission checks, mixed-version RPC contracts and existing tool destinations unchanged. Do not move or clone the structured agent tab backing Avatar. Existing workspace layout data must remain readable by older clients.

Run scoped renderer lint and type checks. Cover selection, shutdown, context removal and tool gating in focused component tests on CI. Update `/tests/e2e/avatar-refresh-history.spec.ts` and `/tests/e2e/avatar-queued-reply-context.spec.ts` to use the workspace. Exercise SC-1 through SC-5, including restored tools, narrow splits, and a stopped session. Use hidden-renderer screenshots and record passing evidence in `/config/ui-scoreboard.json`.

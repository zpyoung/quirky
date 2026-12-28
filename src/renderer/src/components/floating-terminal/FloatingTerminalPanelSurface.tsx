import { useAppStore } from '@/store'
import AvatarPane from '../avatar/AvatarPane'
import { RetainedPaneHost } from '../tab-group/RetainedPaneHost'
import { WorkspacePaneProjectionContext } from '../tab-group/workspace-pane-projection'
import { FloatingWorkspacePaneSwitcher } from './FloatingWorkspacePaneSwitcher'
import { TabGroupSplitNodeTree } from '@/components/tab-group/TabGroupSplitNodeTree'
import { WorkspaceTabDragLayer } from '@/components/tab-group/WorkspaceTabDragLayer'
import { WorkspacePaneOverlayLayers } from '@/components/WorkspacePaneOverlayLayers'
import { isTerminalImeInputContextRefreshing } from '@/components/terminal-pane/terminal-ime-input-context-refresh'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { FloatingTerminalEmptyState } from './FloatingTerminalEmptyState'
import { renderFloatingTerminalOrchestrationCard } from './FloatingTerminalOrchestrationCard'
import { FloatingTerminalOrchestrationDialog } from './FloatingTerminalOrchestrationDialog'
import { FloatingTerminalResizeHandles } from './FloatingTerminalResizeHandles'
import { FloatingTerminalWindowControls } from './FloatingTerminalWindowControls'
import type { useFloatingTerminalPanelController } from './use-floating-terminal-panel-controller'

const NO_ACTIVITY_TERMINAL_PORTALS: [] = []

const WINDOW_CONTROLS_WIDTH = 164

export function renderFloatingTerminalPanelSurface({
  open,
  onOpenChange,
  bounds,
  maximized,
  stagedBoundsRef,
  setPanelNode,
  commitUserBounds,
  reportFloatingFocusFromTarget,
  handleShortcutSurfaceKeyDown,
  handleDragStart,
  handleDragMove,
  handleDragEnd,
  handleTitlebarDoubleClick,
  surface,
  visibleLayout,
  paneProjection,
  narrow,
  groupIds,
  focusedGroupId,
  originalGroupId,
  avatarEnabled,
  toolsEnabled,
  activeTabType,
  createFloatingTerminalTab,
  createFloatingBrowserTab,
  createFloatingMarkdownTab,
  openFloatingMarkdownTab,
  toggleMaximized,
  hasVisibleFloatingTabs,
  managedBrowserCreationEnabled,
  cwd,
  panelViewportSettled,
  focusPanelForShortcuts,
  newTerminalShortcut,
  newBrowserShortcut,
  newMarkdownShortcut,
  openMarkdownShortcut,
  closeShortcut,
  showOrchestrationSetup,
  dismissOrchestrationSetup,
  setOrchestrationDialogOpen,
  previewUserBounds,
  orchestrationDialogOpen,
  refreshOrchestrationSetupVisibility
}: ReturnType<typeof useFloatingTerminalPanelController>): React.JSX.Element {
  return (
    // Why: sit above the z-40 notification cards so the floating workspace is
    // never buried behind them, but stay under the z-50 modal layer so its own
    // orchestration/save dialogs (and every app modal) still open above it.
    // Drop shadow on the outer shell, border on the inner shell.
    <div
      ref={setPanelNode}
      data-floating-terminal-panel
      aria-hidden={!open}
      inert={!open}
      tabIndex={-1}
      className={`fixed z-[45] flex min-h-[280px] min-w-[420px] rounded-lg bg-transparent text-card-foreground shadow-[0_4px_12px_rgba(0,0,0,0.16),0_24px_64px_rgba(0,0,0,0.32)] outline-none dark:shadow-[0_8px_20px_rgba(0,0,0,0.35),0_28px_72px_rgba(0,0,0,0.58)] ${open ? 'opacity-100' : 'invisible pointer-events-none opacity-0'}`}
      style={{
        visibility: open ? 'visible' : 'hidden',
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
        height: bounds.height
      }}
      onMouseUp={(event) => {
        if (maximized || !stagedBoundsRef.current) {
          return
        }
        const rect = event.currentTarget.getBoundingClientRect()
        commitUserBounds({
          ...stagedBoundsRef.current,
          width: rect.width,
          height: rect.height
        })
      }}
      onFocusCapture={(event) => reportFloatingFocusFromTarget(event.target)}
      onBlurCapture={(event) => {
        // Why: keep terminal-first shortcut ownership latched during the
        // synchronous macOS IME refresh blur; refocus or its skip callback settles it.
        if (!isTerminalImeInputContextRefreshing(event.target)) {
          reportFloatingFocusFromTarget(event.relatedTarget)
        }
      }}
      onKeyDownCapture={handleShortcutSurfaceKeyDown}
    >
      {/* One drag scope for the shared strips and their pane-body drop targets. */}
      <WorkspaceTabDragLayer
        worktreeId={FLOATING_TERMINAL_WORKTREE_ID}
        enabled={open && toolsEnabled}
      >
        {({ isTabDragActive, hoveredTabInsertion, setDragRootNode }) => (
          <div
            ref={setDragRootNode}
            className="relative flex h-full w-full min-h-0 flex-col overflow-hidden rounded-lg border border-black/14 bg-card dark:border-white/14"
            onPointerDown={handleDragStart}
            onPointerMove={handleDragMove}
            onPointerUp={handleDragEnd}
            onPointerCancel={handleDragEnd}
            onLostPointerCapture={handleDragEnd}
            onDoubleClick={handleTitlebarDoubleClick}
            data-floating-terminal-drag-root="true"
          >
            {surface.kind === 'empty' ? (
              <div
                className="h-8 shrink-0 cursor-grab border-b border-border bg-card active:cursor-grabbing"
                data-floating-terminal-drag-handle
              />
            ) : null}
            <div
              className="absolute top-0 right-0 z-10 flex h-8 items-center"
              data-floating-terminal-shortcut-surface
            >
              <div
                className="h-full w-8 shrink-0 cursor-grab select-none active:cursor-grabbing"
                data-floating-terminal-drag-handle
                aria-hidden
              />
              <FloatingTerminalWindowControls
                maximized={maximized}
                onToggleMaximized={toggleMaximized}
                onMinimize={() => onOpenChange(false)}
              />
            </div>

            <div
              className="relative min-h-0 flex-1 overflow-hidden bg-background"
              data-contextual-tour-target={
                hasVisibleFloatingTabs ? 'floating-workspace-surface' : undefined
              }
            >
              {/* Why also gated on resolvable items: stale unified tabs whose entities are gone
                  must show the empty state (with its CTAs), not a blank group body. */}
              {surface.kind === 'workspace' && hasVisibleFloatingTabs ? (
                // Why the flex frame: the tree's nodes size themselves as flex items (flex-1), so
                // the host must own their rect with a flex container — same contract as
                // WorktreeSplitSurface. In a block parent every pane collapses to 0px.
                <WorkspacePaneProjectionContext.Provider value={paneProjection}>
                  <div
                    className="absolute inset-0 flex flex-col"
                    data-floating-workspace-surface-frame
                  >
                    <div className="relative flex min-h-0 min-w-0 flex-1">
                      <TabGroupSplitNodeTree
                        layout={surface.layout}
                        projectedGroupId={narrow ? focusedGroupId : undefined}
                        worktreeId={FLOATING_TERMINAL_WORKTREE_ID}
                        focusedGroupId={focusedGroupId}
                        isWorktreeActive={open}
                        isTabDragActive={isTabDragActive}
                        hoveredTabInsertion={hoveredTabInsertion}
                        reservedTopRightWidth={WINDOW_CONTROLS_WIDTH}
                        // Why: floating workspace markdown is scratch/local context,
                        // not a repo review surface that should expose agent notes.
                        markdownAnnotationsEnabled={false}
                        rootTouchesBottomEdge={true}
                      />
                      {/* Why also gated on a settled viewport: a restored-maximized panel derives its
                      rect from the live viewport, so mounting terminals before the window finishes
                      maximizing fits them to a grid it is about to leave, and the correcting fit
                      reflows the buffer under a live TUI. An empty worktreePath mounts no
                      terminal panes; browser/editor/chat panes are not viewport-fitted. */}
                      <WorkspacePaneOverlayLayers
                        worktreeId={FLOATING_TERMINAL_WORKTREE_ID}
                        worktreePath={toolsEnabled && cwd && panelViewportSettled ? cwd : ''}
                        isVisible={open && toolsEnabled}
                        shouldMeasureHiddenWorktree={false}
                        shouldColdParkTerminalPanes={false}
                        isForceParked={false}
                        activityTerminalPortals={NO_ACTIVITY_TERMINAL_PORTALS}
                        backgroundMountTabIds={null}
                        activationDeferredMountTabIds={null}
                        mountRetainedBrowserOverlay={toolsEnabled}
                        mountEmulatorOverlay={toolsEnabled}
                        // Why: the active workspace's listener owns the chord while the panel overlays it.
                        ownsNativeChatToggleShortcut={false}
                      />
                      {avatarEnabled ? (
                        <RetainedPaneHost
                          groupId={originalGroupId}
                          isVisible={
                            open &&
                            paneProjection.avatarSelected &&
                            visibleLayout !== null &&
                            (visibleLayout.type === 'split' ||
                              visibleLayout.groupId === originalGroupId)
                          }
                          onFocusOwningGroup={(groupId) =>
                            useAppStore
                              .getState()
                              .focusGroup(FLOATING_TERMINAL_WORKTREE_ID, groupId)
                          }
                        >
                          <AvatarPane
                            visible={
                              open &&
                              paneProjection.avatarSelected &&
                              visibleLayout !== null &&
                              (visibleLayout.type === 'split' ||
                                visibleLayout.groupId === originalGroupId)
                            }
                            focused={
                              open &&
                              paneProjection.avatarSelected &&
                              focusedGroupId === originalGroupId
                            }
                          />
                        </RetainedPaneHost>
                      ) : null}
                    </div>
                    {narrow ? (
                      <FloatingWorkspacePaneSwitcher
                        groupIds={groupIds}
                        focusedGroupId={focusedGroupId}
                        originalGroupId={originalGroupId}
                        avatarEnabled={avatarEnabled}
                      />
                    ) : null}
                  </div>
                </WorkspacePaneProjectionContext.Provider>
              ) : (
                <FloatingTerminalEmptyState
                  onNewTerminal={() => createFloatingTerminalTab()}
                  onNewMarkdown={createFloatingMarkdownTab}
                  onOpenMarkdown={() => openFloatingMarkdownTab()}
                  onNewBrowser={createFloatingBrowserTab}
                  showNewBrowser={managedBrowserCreationEnabled}
                  onClose={() => onOpenChange(false)}
                  onFocusPanel={focusPanelForShortcuts}
                  newTerminalShortcut={newTerminalShortcut}
                  newBrowserShortcut={newBrowserShortcut}
                  newMarkdownShortcut={newMarkdownShortcut}
                  openMarkdownShortcut={openMarkdownShortcut}
                  closeShortcut={closeShortcut}
                />
              )}
            </div>
          </div>
        )}
      </WorkspaceTabDragLayer>
      {renderFloatingTerminalOrchestrationCard({
        visible: showOrchestrationSetup && activeTabType === 'terminal',
        onDismiss: dismissOrchestrationSetup,
        onEnable: () => setOrchestrationDialogOpen(true)
      })}
      {!maximized && (
        <FloatingTerminalResizeHandles
          bounds={bounds}
          onPreviewBounds={previewUserBounds}
          onCommitBounds={commitUserBounds}
        />
      )}
      <FloatingTerminalOrchestrationDialog
        open={orchestrationDialogOpen}
        onOpenChange={setOrchestrationDialogOpen}
        onSetupStateChange={() => void refreshOrchestrationSetupVisibility()}
      />
    </div>
  )
}

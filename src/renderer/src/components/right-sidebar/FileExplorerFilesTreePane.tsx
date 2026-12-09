import type React from 'react'
import { getExplorerDisplayDepth } from './file-explorer-display-root'
import { Button } from '@/components/ui/button'
import { dirname } from '@/lib/path'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type { Repo } from '../../../../shared/repo-types'
import type { RightSidebarExplorerView } from '../../../../shared/ui-chrome-types'
import { FileExplorerTreeStatus } from './FileExplorerTreeStatus'
import { FileExplorerVirtualRows } from './FileExplorerVirtualRows'
import { canShowAddAsProjectAction } from './file-explorer-add-project-action'
import type { FileExplorerRowProjection } from './file-explorer-row-projection'
import type { useFileExplorerSelection } from './useFileExplorerSelection'
import type { useFileExplorerTree } from './useFileExplorerTree'
import type { useFileExplorerTreePaneState } from './use-file-explorer-tree-pane-state'

type FileExplorerFilesTreePaneProps = {
  activeRepo: Repo | null
  worktreePath: string | null
  displayRootPath: string | null
  /** 'search' while results cover the tree; it stays mounted to keep scroll position and caches. */
  explorerView: RightSidebarExplorerView
  activeFileId: string | null
  tree: ReturnType<typeof useFileExplorerTree>
  selection: ReturnType<typeof useFileExplorerSelection>
  paneState: ReturnType<typeof useFileExplorerTreePaneState>
  rowProjection: FileExplorerRowProjection
  ignoredByRelativePath: Set<string>
  rowExpandedPaths: Set<string>
  visibleRowCount: number
  handleExplorerBackgroundContextMenuCapture: (event: React.MouseEvent<HTMLDivElement>) => void
  handleExplorerBackgroundDoubleClick: (event: React.MouseEvent<HTMLDivElement>) => void
}

/** Presentational tree pane: every effect it renders from lives in useFileExplorerTreePaneState. */
export function FileExplorerFilesTreePane({
  activeRepo,
  worktreePath,
  displayRootPath,
  explorerView,
  activeFileId,
  tree,
  selection,
  paneState,
  rowProjection,
  ignoredByRelativePath,
  rowExpandedPaths,
  visibleRowCount,
  handleExplorerBackgroundContextMenuCapture,
  handleExplorerBackgroundDoubleClick
}: FileExplorerFilesTreePaneProps): React.JSX.Element {
  const { loadingDirPaths, rootError } = tree
  const rootCache = displayRootPath ? tree.dirCache[displayRootPath] : undefined
  const { selectedPaths, preserveSelectionForContextMenu, copyPathsForNode } = selection
  const {
    scrollRef,
    runtimeDownloadContext,
    supportsFolderDownload,
    canOpenWorkspaceFileBrowserForPath,
    statusByRelativePath,
    folderStatusByRelativePath,
    deletion,
    dragDrop,
    inlineInputState,
    rowScrolling,
    handlers,
    nodeCommands,
    fileDropOwnerRef
  } = paneState
  const { inlineInput, inlineInputIndex, startNew, dismissInlineInput, handleInlineSubmit } =
    inlineInputState
  const { virtualizer, flashingPath } = rowScrolling
  const { handleClick, handleDoubleClick, handleWheelCapture } = handlers
  const {
    handleMoveDrop,
    handleDragExpandDir,
    dropTargetDir,
    setDropTargetDir,
    dragSourcePath,
    setDragSourcePath,
    isRootDragOver,
    isNativeDragOver,
    nativeDropTargetDir,
    setNativeDropTargetDir,
    handleNativeDragExpandDir,
    stopDragEdgeScroll,
    rootDragHandlers
  } = dragDrop
  const {
    handleStartRename,
    handleContextMenuDelete,
    handleDuplicate,
    handleRowClick,
    handleCollapseFolderSubtree,
    handleFindInFolder,
    handleAddFolderAsProject,
    handleOpenInTerminal
  } = nodeCommands

  // Why: the root explorer container must stay mounted for loading, error,
  // and empty states so it always owns OS file drops; otherwise an empty,
  // loading or failed tree would have no drop target.
  const isEmptyState = visibleRowCount === 0 && !inlineInput
  const isRootLoading = !rootCache || (!!displayRootPath && loadingDirPaths.has(displayRootPath))
  const isLoading = isEmptyState && isRootLoading
  const treeError = displayRootPath ? (rootCache?.error ?? null) : rootError
  const hasError = isEmptyState && !isLoading && treeError !== null
  const showTree = !isEmptyState

  return (
    <ScrollArea
      className={cn(
        // Why: Radix ScrollArea.Root hard-sets inline `position: relative`,
        // defeating `absolute`; size by height so the viewport can overflow.
        'h-full min-h-0',
        explorerView !== 'files' && 'pointer-events-none invisible',
        isRootDragOver &&
          explorerView === 'files' &&
          !(dragSourcePath && dirname(dragSourcePath) === displayRootPath) &&
          'bg-border',
        isNativeDragOver && explorerView === 'files' && !nativeDropTargetDir && 'bg-border'
      )}
      ref={fileDropOwnerRef}
      viewportRef={scrollRef}
      viewportTabIndex={-1}
      viewportClassName="h-full min-h-0 py-2"
      onWheelCapture={handleWheelCapture}
      onDragOverCapture={rootDragHandlers.onDragOverCapture}
      onDragOver={rootDragHandlers.onDragOver}
      onDragEnter={rootDragHandlers.onDragEnter}
      onDragLeave={rootDragHandlers.onDragLeave}
      onDrop={rootDragHandlers.onDrop}
      onDragEnd={() => {
        stopDragEdgeScroll()
        setDropTargetDir(null)
      }}
      viewportProps={{
        onContextMenuCapture: handleExplorerBackgroundContextMenuCapture,
        onDoubleClick: handleExplorerBackgroundDoubleClick
      }}
    >
      {treeError !== null && !isLoading && displayRootPath && (
        <div className="px-2 py-1 text-xs text-muted-foreground" role="status">
          {showTree && <p>{treeError}</p>}
          <Button variant="ghost" size="xs" onClick={() => void tree.refreshDir(displayRootPath)}>
            {translate('fileExplorer.root.retry', 'Retry')}
          </Button>
        </div>
      )}
      {!showTree && (
        <FileExplorerTreeStatus
          isLoading={isLoading}
          error={hasError ? treeError : null}
          isEmpty={isEmptyState && !isLoading && !hasError}
          scopedToFolder={!!displayRootPath && displayRootPath !== worktreePath}
        />
      )}
      {showTree && (
        <FileExplorerVirtualRows
          displayDepthOffset={getExplorerDisplayDepth(worktreePath, displayRootPath)}
          virtualizer={virtualizer}
          inlineInputIndex={inlineInputIndex}
          rowProjection={rowProjection}
          inlineInput={inlineInput}
          handleInlineSubmit={handleInlineSubmit}
          dismissInlineInput={dismissInlineInput}
          folderStatusByRelativePath={folderStatusByRelativePath}
          statusByRelativePath={statusByRelativePath}
          ignoredByRelativePath={ignoredByRelativePath}
          expanded={rowExpandedPaths}
          canCollapseFolderSubtree
          loadingDirPaths={loadingDirPaths}
          selectedPaths={selectedPaths}
          activeFileId={activeFileId}
          flashingPath={flashingPath}
          deleteShortcutLabel={deletion.deleteShortcutLabel}
          connectionId={activeRepo?.connectionId ?? null}
          sourceWorkspaceId={tree.sourceWorkspaceId}
          dirCache={tree.dirCache}
          runtimeDownloadContext={runtimeDownloadContext}
          supportsFolderDownload={supportsFolderDownload}
          canOpenInQuirkyBrowser={canOpenWorkspaceFileBrowserForPath}
          onClick={handleRowClick}
          onDoubleClick={handleDoubleClick}
          onViewFile={handleClick}
          onContextMenuSelect={preserveSelectionForContextMenu}
          onCopyPaths={copyPathsForNode}
          onStartNew={startNew}
          onStartRename={handleStartRename}
          onDuplicate={handleDuplicate}
          onAddFolderAsProject={handleAddFolderAsProject}
          canAddFolderAsProject={(node) => canShowAddAsProjectAction(node, activeRepo)}
          onOpenInTerminal={handleOpenInTerminal}
          onRequestDelete={handleContextMenuDelete}
          onCollapseFolderSubtree={handleCollapseFolderSubtree}
          onFindInFolder={handleFindInFolder}
          onMoveDrop={handleMoveDrop}
          onDragTargetChange={setDropTargetDir}
          onDragSourceChange={setDragSourcePath}
          onDragExpandDir={handleDragExpandDir}
          onNativeDragTargetChange={setNativeDropTargetDir}
          onNativeDragExpandDir={handleNativeDragExpandDir}
          dropTargetDir={dropTargetDir}
          dragSourcePath={dragSourcePath}
          nativeDropTargetDir={nativeDropTargetDir}
        />
      )}
    </ScrollArea>
  )
}

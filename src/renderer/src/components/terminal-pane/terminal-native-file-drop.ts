import { toast } from 'sonner'
import { extractIpcErrorMessage } from '@/lib/ipc-error'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { importExternalPathsToRuntime } from '@/runtime/runtime-file-import-client'
import { translate } from '@/i18n/i18n'
import type { PtyTransport } from './pty-transport-types'
import { recordTerminalUserInputForLeaf } from './terminal-input-activity'
import {
  reportTerminalDropUploadSkipsAndFailures,
  reportUnpastedTerminalDropUploads
} from './terminal-drop-upload-report'
import { recordRecentTerminalImage } from './recent-terminal-images'
import { useAppStore } from '@/store'
import { layoutContainsLeafId } from '../../../../shared/workspace-layout/terminal-pane-tree'
import {
  type captureTerminalDropTarget,
  getCurrentTerminalDropTransport
} from './terminal-drop-target'
import { writeTerminalDropPathsToCapturedTarget } from './terminal-drop-path-writer'
import { showTerminalDropWriteFailure } from './terminal-drop-write-failure'
import { joinRuntimeTerminalDropDir } from './terminal-drop-worktree-path'
import type { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/runtime-client-target'

export async function deliverNativeTerminalFileDrop(
  args: NativeDropFlowArgs & {
    owner: ReturnType<typeof captureTerminalDropTransportOwner>
    worktreeId: string
  }
): Promise<void> {
  const {
    manager,
    paneTransports,
    worktreeId,
    tabId,
    pane,
    dataPaths,
    dropTarget,
    owner,
    worktreePath
  } = args
  if (owner?.runtimeEnvironmentId) {
    await uploadRuntimeDropPaths({
      dataPaths,
      dropTarget,
      manager,
      paneTransports,
      pane,
      tabId,
      worktreeId,
      worktreePath,
      ...owner,
      runtimeEnvironmentId: owner.runtimeEnvironmentId
    })
    return
  }

  const connectionId = owner?.connectionId
  if (connectionId === undefined) {
    toast.error(
      translate(
        'auto.components.terminal.pane.terminal.drop.handler.0c77693641',
        'Worktree not ready — try again in a moment.'
      )
    )
    return
  }
  const isRemote = connectionId !== null

  if (!isRemote) {
    await pasteLocalDropPaths({
      dataPaths,
      dropTarget,
      manager,
      paneTransports,
      pane,
      assertCurrent: owner?.assertCurrent,
      tabId,
      worktreePath
    })
    return
  }

  await uploadRemoteDropPaths({
    ...owner,
    connectionId,
    dataPaths,
    dropTarget,
    manager,
    paneTransports,
    pane,
    tabId,
    worktreePath
  })
}

export type NativeDropFlowArgs = {
  dataPaths: string[]
  dropTarget: ReturnType<typeof captureTerminalDropTarget>
  manager: PaneManager
  paneTransports: Map<number, PtyTransport>
  pane: { id: number; leafId: string }
  tabId: string
  worktreePath: string
  expectedSshTargetId?: string
  expectedSshConnectionGeneration?: number
  expectedExecutionHostId?: 'local' | `ssh:${string}`
  assertCurrent?: () => void
}

async function uploadRuntimeDropPaths(
  args: NativeDropFlowArgs & {
    runtimeEnvironmentId: string
    worktreeId: string
  }
): Promise<void> {
  const destinationDir = joinRuntimeTerminalDropDir(args.worktreePath)
  const pending = toast.loading(
    translate(
      'auto.components.terminal.pane.terminal.drop.handler.29c031b49a',
      'Uploading {{value0}} file{{value1}} to runtime…',
      { value0: args.dataPaths.length, value1: args.dataPaths.length === 1 ? '' : 's' }
    )
  )
  try {
    const { results } = await importExternalPathsToRuntime(
      {
        // Why: drops into existing worktrees must follow the worktree owner,
        // not the currently focused host in the sidebar.
        target: runtimeTargetForOwnerEnvironment(args.runtimeEnvironmentId),
        worktreeId: args.worktreeId,
        worktreePath: args.worktreePath,
        expectedExecutionHostId: args.expectedExecutionHostId,
        expectedSshTargetId: args.expectedSshTargetId,
        expectedSshConnectionGeneration: args.expectedSshConnectionGeneration
      },
      args.dataPaths,
      destinationDir,
      { assertCurrent: args.assertCurrent, nameExtensionlessImages: true }
    )
    const imported = results.filter((result) => result.status === 'imported')
    const importedPaths = imported.map((result) => result.destPath)
    await pasteResolvedDropPaths({ ...args, paths: importedPaths, uploaded: true })
    reportTerminalDropUploadSkipsAndFailures(
      results.filter((result) => result.status === 'skipped'),
      results.filter((result) => result.status === 'failed')
    )
  } catch (err) {
    toast.error(extractIpcErrorMessage(err, 'Failed to upload files.'))
  } finally {
    toast.dismiss(pending)
  }
}

async function pasteLocalDropPaths(args: NativeDropFlowArgs): Promise<void> {
  // Why: local drops stay reference-in-place. Trailing space
  // separates multiple paths, matching standard drag-and-drop UX.
  await pasteResolvedDropPaths({
    ...args,
    paths: args.dataPaths,
    previewPaths: args.dataPaths
  })
}

async function uploadRemoteDropPaths(
  args: NativeDropFlowArgs & { connectionId: string }
): Promise<void> {
  const pending = toast.loading(
    translate(
      'auto.components.terminal.pane.terminal.drop.handler.29c031b49a',
      'Uploading {{value0}} file{{value1}} to remote…',
      { value0: args.dataPaths.length, value1: args.dataPaths.length === 1 ? '' : 's' }
    )
  )
  try {
    const { resolvedPaths, skipped, failed } = await window.api.fs.resolveDroppedPathsForAgent({
      paths: args.dataPaths,
      worktreePath: args.worktreePath,
      connectionId: args.connectionId,
      expectedExecutionHostId: args.expectedExecutionHostId,
      expectedSshTargetId: args.expectedSshTargetId,
      expectedSshConnectionGeneration: args.expectedSshConnectionGeneration
    })
    await pasteResolvedDropPaths({
      ...args,
      paths: resolvedPaths,
      uploaded: true
    })
    reportTerminalDropUploadSkipsAndFailures(skipped, failed)
  } catch (err) {
    toast.error(extractIpcErrorMessage(err, 'Failed to upload files.'))
  } finally {
    toast.dismiss(pending)
  }
}

async function pasteResolvedDropPaths(
  args: NativeDropFlowArgs & {
    paths: string[]
    uploaded?: boolean
    previewPaths?: readonly string[]
  }
): Promise<void> {
  args.assertCurrent?.()
  // Why: the pane may have unmounted during upload or resolution (tab closed, worktree
  // switched); the writer re-checks the target before touching its PTY.
  if (
    !args.uploaded &&
    !getCurrentTerminalDropTransport(args.manager, args.paneTransports, args.dropTarget)
  ) {
    return
  }
  const writeResult = await writeTerminalDropPathsToCapturedTarget({
    dropTarget: args.dropTarget,
    manager: args.manager,
    paneTransports: args.paneTransports,
    paths: args.paths
  })
  if (args.uploaded && writeResult.failureReason === 'target-stale') {
    const layoutRoot = useAppStore.getState().terminalLayoutsByTabId[args.tabId]?.root ?? null
    reportUnpastedTerminalDropUploads(
      args.paths.slice(writeResult.pathsWritten),
      layoutContainsLeafId(layoutRoot, args.pane.leafId)
    )
  } else {
    showTerminalDropWriteFailure(writeResult.failureReason)
  }
  if (writeResult.sentAnyPath) {
    recordTerminalUserInputForLeaf(args.tabId, args.pane.leafId)
    if (
      args.previewPaths &&
      getCurrentTerminalDropTransport(args.manager, args.paneTransports, args.dropTarget)
    ) {
      const pane = args.manager
        .getPanes()
        .find((candidate) => candidate.leafId === args.pane.leafId)
      if (pane) {
        for (const path of args.previewPaths.slice(0, writeResult.pathsWritten)) {
          recordRecentTerminalImage(pane.terminal, path)
        }
      }
    }
  }
}

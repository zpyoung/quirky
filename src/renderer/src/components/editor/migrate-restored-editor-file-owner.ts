import { useAppStore } from '@/store'
import {
  findWorkspaceFileRoute,
  type RuntimeWorkspaceFileRoute
} from '@/lib/runtime-workspace-file-route'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance,
  type EditorFileOperationProvenance
} from '@/lib/editor-file-operation-owner'
import { requestEditorSaveQuiesce } from './editor-autosave'
import type { OpenFile, RestoredEditorOwnerResult } from '@/store/slices/editor'
import { isFloatingWorkspaceId } from '../../../../shared/floating-workspace-worktree'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../../../../shared/execution-host'
import type { AppState } from '@/store'

export type RestoredEditorOwnerMigrationResult = RestoredEditorOwnerResult

/** The workspace an absolute-path tab must move to before it can be read, or null to read it in place. */
export function findAbsoluteTabOwnerRoute(
  state: AppState,
  worktreeId: string | null | undefined,
  tab: Pick<OpenFile, 'worktreeId' | 'filePath'>,
  executionHostId: ExecutionHostId
): RuntimeWorkspaceFileRoute | null {
  // Floating files stay in their panel even when a project also contains the path.
  if (isFloatingWorkspaceId(worktreeId)) {
    return null
  }
  const route = findWorkspaceFileRoute(state, executionHostId, tab.filePath)
  // This computer reads any absolute path, so a local tab never moves to another workspace;
  // servers read only workspace-relative paths, so their tabs still move to the owner.
  return route && executionHostId === LOCAL_EXECUTION_HOST_ID && route.worktreeId !== tab.worktreeId
    ? null
    : route
}

export async function migrateRestoredEditorFileOwner(
  fileId: string,
  route: RuntimeWorkspaceFileRoute,
  runtimeEnvironmentId: string | null
): Promise<RestoredEditorOwnerMigrationResult> {
  const state = useAppStore.getState()
  const source = state.openFiles.find((file) => file.id === fileId)
  const initialRoute = source
    ? findWorkspaceFileRoute(state, route.executionHostId, source.filePath)
    : null
  if (!source || !routesMatch(initialRoute, route)) {
    return { ok: false, reason: 'stale' }
  }
  let targetOperationProvenance: EditorFileOperationProvenance
  try {
    targetOperationProvenance = captureEditorFileOperationProvenance(
      state,
      route.worktreeId,
      runtimeEnvironmentId,
      true
    )
  } catch {
    return { ok: false, reason: 'owner-changed' }
  }
  if (!state.setRestoredEditorOwnerMigrationPending(fileId, true)) {
    return { ok: false, reason: 'stale' }
  }

  try {
    await requestEditorSaveQuiesce({ fileId })
  } catch (error) {
    useAppStore.getState().setRestoredEditorOwnerMigrationPending(fileId, false)
    throw error
  }
  const currentState = useAppStore.getState()
  const currentSource = currentState.openFiles.find((file) => file.id === fileId)
  const currentRoute = currentSource
    ? findWorkspaceFileRoute(currentState, route.executionHostId, currentSource.filePath)
    : null
  try {
    if (
      currentSource?.filePath !== source.filePath ||
      !routesMatch(currentRoute, route) ||
      assertEditorFileOperationCurrent(currentState, route.worktreeId, targetOperationProvenance)
        .runtimeEnvironmentId !== runtimeEnvironmentId
    ) {
      throw new Error('stale route')
    }
  } catch {
    currentState.setRestoredEditorOwnerMigrationPending(fileId, false)
    return { ok: false, reason: 'owner-changed' }
  }
  return currentState.reparentRestoredEditorFileOwner({
    fileId,
    targetWorktreeId: route.worktreeId,
    targetRelativePath: route.relativePath,
    targetExecutionHostId: route.executionHostId,
    targetRuntimeEnvironmentId: runtimeEnvironmentId,
    targetOperationProvenance
  })
}

function routesMatch(
  current: RuntimeWorkspaceFileRoute | null,
  expected: RuntimeWorkspaceFileRoute
): boolean {
  return (
    current?.worktreeId === expected.worktreeId &&
    current.relativePath === expected.relativePath &&
    current.executionHostId === expected.executionHostId
  )
}

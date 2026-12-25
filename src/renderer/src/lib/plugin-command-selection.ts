import type { AppState } from '@/store/types'
import type { PluginHostListEntry } from '../../../preload/api-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { getActiveSidebarWorkspaceId } from '../../../shared/workspace-scope'
import { assertEditorFileOperationCurrent } from './editor-file-operation-owner'
import { selectedEditorLines } from './editor-line-selection'
import { localProjectKey } from './plugin-project-menu'

export type PanelSelection = {
  projectKey: string
  editor?: { path: string; line?: number } & Partial<EditorRange>
}

/** Only for a command that asked for `editorRange`. */
type EditorRange = {
  /** The exact worktree or folder the file is open from. */
  workspaceId: string
  /** The lines the user selected. Absent when only the cursor is there. */
  lines?: { start: number; end: number }
  /** The buffer differs from the file on disk, so the lines can too. */
  unsaved: boolean
}

export function relativeEditorLocation(
  root: string,
  filePath: string,
  relativePath: string,
  line?: number
) {
  if (
    !root.startsWith('/') ||
    !relativePath ||
    relativePath.length > 2048 ||
    /[:\\\r\n]/.test(relativePath) ||
    relativePath.includes(String.fromCharCode(0)) ||
    relativePath.split('/').some((part) => !part || part === '..' || part === '.') ||
    filePath !== `${root.replace(/\/$/, '')}/${relativePath}`
  ) {
    return
  }
  return { path: relativePath, ...(line && Number.isSafeInteger(line) && line > 0 ? { line } : {}) }
}

// Capture before the tab command takes focus. Never use a remote host's path,
// a stale editor owner or a sibling worktree with the same project identity.
export function pluginCommandSelection(
  state: AppState,
  plugin: PluginHostListEntry,
  selection: 'project' | 'editor' | 'editorRange' | undefined
): PanelSelection | undefined {
  const id = state.activeWorktreeId
  if (
    !selection ||
    !id ||
    !plugin.projectScopes?.length ||
    getActiveSidebarWorkspaceId(state.activeWorkspaceKey, id) !== id ||
    (state.activeWorkspaceExecutionHostId &&
      state.activeWorkspaceExecutionHostId !== LOCAL_EXECUTION_HOST_ID)
  ) {
    return
  }
  const folder = id.startsWith('folder:')
    ? state.folderWorkspaces.find((f) => `folder:${f.id}` === id)
    : undefined
  if (folder?.executionHostId && folder.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return
  }
  const tree = folder ? undefined : state.getKnownWorktreeById(id, LOCAL_EXECUTION_HOST_ID)
  const repo = tree && state.repos.find((r) => r.id === tree.repoId)
  const projectKey = folder ? id : repo ? localProjectKey(repo) : undefined
  if (!projectKey || !plugin.projectScopes.includes(projectKey)) {
    return
  }
  const result: PanelSelection = { projectKey }
  const root = folder?.folderPath ?? tree?.path
  if (
    selection === 'project' ||
    !root ||
    !plugin.capabilities.some((c) => c.kind === 'editorLocation:read') ||
    state.activeTabType !== 'editor'
  ) {
    return result
  }
  const file = state.openFiles.find((f) => f.id === state.activeFileId)
  if (
    !file ||
    file.worktreeId !== id ||
    file.mode !== 'edit' ||
    file.isUntitled ||
    file.externalSshTargetId ||
    file.terminalArtifactGrantId ||
    file.runtimeEnvironmentId ||
    !file.operationProvenance
  ) {
    return result
  }
  try {
    const route = assertEditorFileOperationCurrent(state, id, file.operationProvenance)
    if (route.executionHostId === LOCAL_EXECUTION_HOST_ID && !route.runtimeEnvironmentId) {
      result.editor = relativeEditorLocation(
        root,
        file.filePath,
        file.relativePath,
        state.editorCursorLine[file.id]
      )
      if (result.editor && selection === 'editorRange') {
        const lines = selectedEditorLines(file.id)
        Object.assign(result.editor, {
          workspaceId: folder ? id : `worktree:${id}`,
          unsaved: file.isDirty,
          ...(lines ? { lines } : {})
        } satisfies EditorRange)
      }
    }
  } catch {
    // Ignore stale editor context while still opening the panel.
  }
  return result
}

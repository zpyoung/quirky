import { useAppStore } from '@/store'
import { detectLanguage } from '@/lib/language-detect'
import { basename } from '@/lib/path'
import { isOpenFileOnMoveOwner, type EditorMoveOwner } from '@/lib/open-editor-move-owner'
import {
  buildDiffEditorFileId,
  buildOwnedEditorFileId,
  resolveEditorFileIdForOwner,
  type OpenFilePathRekey,
  type RekeyOpenFilesResult
} from '@/store/slices/editor'
import { isPathInsideOrEqual, relativePathInsideRoot } from '../../../shared/cross-platform-path'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/constants'

export { isPathInsideOrEqual }

function stripTrailingSeparators(path: string): string {
  // Why: a backslash is legal filename data, so only `/` counts as a separator.
  return path === '/' ? path : path.replace(/\/+$/, '')
}

function deriveRelativeRootFromOpenFile(filePath: string, relativePath: string): string {
  const normalizedFilePath = stripTrailingSeparators(filePath)
  const normalizedRelativePath = relativePath.replace(/^\/+/, '')
  const suffix = `/${normalizedRelativePath}`
  if (
    normalizedRelativePath &&
    !relativePath.startsWith('/') &&
    normalizedFilePath.endsWith(suffix)
  ) {
    return stripTrailingSeparators(normalizedFilePath.slice(0, -suffix.length) || '/')
  }
  const separatorIndex = normalizedFilePath.lastIndexOf('/')
  return separatorIndex <= 0 ? '/' : normalizedFilePath.slice(0, separatorIndex)
}

function splitAbsolutePath(path: string): { prefix: string; segments: string[] } {
  return {
    prefix: path.startsWith('/') ? '/' : '',
    segments: path.split('/').filter(Boolean)
  }
}

// Rebuild via suffix, not `slice(fromPath.length)`: containment matches paths of differing
// raw length (duplicate separators), so a raw splice would fabricate a path.
function computeMovedPath(fromPath: string, toPath: string, filePath: string): string {
  const suffix = relativePathInsideRoot(fromPath, filePath)
  if (suffix === null) {
    // Selection already matched, so this is unreachable; degrade to the raw splice.
    return toPath + filePath.slice(fromPath.length)
  }
  if (suffix === '') {
    return toPath
  }

  return `${toPath.replace(/\/+$/, '')}/${suffix}`
}

function getRelativePathFromRoot(rootPath: string, candidatePath: string): string {
  const insideRoot = relativePathInsideRoot(rootPath, candidatePath)
  if (insideRoot !== null) {
    return insideRoot
  }

  const root = splitAbsolutePath(rootPath)
  const candidate = splitAbsolutePath(candidatePath)
  if (root.prefix !== candidate.prefix) {
    return candidatePath
  }

  let commonSegmentCount = 0
  while (
    commonSegmentCount < root.segments.length &&
    commonSegmentCount < candidate.segments.length &&
    root.segments[commonSegmentCount] === candidate.segments[commonSegmentCount]
  ) {
    commonSegmentCount += 1
  }

  return [
    ...Array.from({ length: root.segments.length - commonSegmentCount }, () => '..'),
    ...candidate.segments.slice(commonSegmentCount)
  ].join('/')
}

function getUpdatedRelativePath({
  filePath,
  relativePath,
  worktreeId,
  updatedPath,
  initiatingWorktreeId,
  initiatingWorktreePath
}: {
  filePath: string
  relativePath: string
  worktreeId: string
  updatedPath: string
  initiatingWorktreeId: string | undefined
  initiatingWorktreePath: string
}): string {
  // Why: a tab stored by its full path is user-named (editorTabFileAccess); keep it that way.
  if (relativePath === filePath) {
    return updatedPath
  }
  const worktreeRelative = relativePathInsideRoot(initiatingWorktreePath, filePath)
  const normalizedRelativePath = relativePath.replace(/^\/+/, '')
  const usesInitiatingWorktreeRoot =
    initiatingWorktreeId !== undefined
      ? worktreeId === initiatingWorktreeId
      : worktreeId !== FLOATING_TERMINAL_WORKTREE_ID &&
        worktreeRelative !== null &&
        worktreeRelative === normalizedRelativePath
  const relativeRoot = usesInitiatingWorktreeRoot
    ? initiatingWorktreePath
    : deriveRelativeRootFromOpenFile(filePath, relativePath)

  return getRelativePathFromRoot(relativeRoot, updatedPath)
}

export function remapOpenEditorTabsForPathChange({
  fromPath,
  toPath,
  worktreePath,
  worktreeId,
  owner,
  moveOperationId
}: {
  fromPath: string
  toPath: string
  worktreePath: string
  worktreeId?: string
  /** The host the rename ran on; only tabs whose own owner it is are retargeted. */
  owner: EditorMoveOwner
  /** Passed by the move coordinator so dirty destinations get a content-verify
   * gate + provenance installed atomically with the re-home. */
  moveOperationId?: string
}): RekeyOpenFilesResult {
  const state = useAppStore.getState()
  // The rename only touched its own host. The same absolute path can be open on another host (a
  // second SSH connection, local vs runtime, or a same-id twin) as a distinct file.
  const filesToMove = state.openFiles.filter(
    (file) =>
      isPathInsideOrEqual(fromPath, file.filePath) && isOpenFileOnMoveOwner(state, file, owner)
  )
  if (filesToMove.length === 0) {
    return { ok: true }
  }

  // Retarget the live edit session in place (atomic store rekey) instead of
  // close+reopen: preserves the full OpenFile + all id-keyed state and closes
  // the watcher-race window that close/reopen opened.
  const updatedPathOf = (file: { filePath: string }): string =>
    computeMovedPath(fromPath, toPath, file.filePath)
  const relativeOf = (file: {
    filePath: string
    relativePath: string
    worktreeId: string
  }): string =>
    getUpdatedRelativePath({
      filePath: file.filePath,
      relativePath: file.relativePath,
      worktreeId: file.worktreeId,
      updatedPath: updatedPathOf(file),
      initiatingWorktreeId: worktreeId,
      initiatingWorktreePath: worktreePath
    })

  // First owner to claim a destination gets the plain-path id; other owners of
  // the same path get an owner-qualified id (as sequential openFile did). An
  // unaffected tab already at the destination is honoured via
  // resolveEditorFileIdForOwner; a same-owner conflict is a real collision the
  // rekey action rejects.
  const ownerKeyOf = (file: { worktreeId: string; runtimeEnvironmentId?: string | null }): string =>
    `${file.worktreeId}::${file.runtimeEnvironmentId?.trim() || ''}`
  const plainPathOwner = new Map<string, string>()
  const reservedSourceId = (file: {
    filePath: string
    worktreeId: string
    runtimeEnvironmentId?: string | null
  }): string => {
    const updatedPath = updatedPathOf(file)
    const ownerKey = ownerKeyOf(file)
    const claimed = plainPathOwner.get(updatedPath)
    if (claimed === ownerKey) {
      return updatedPath
    }
    if (claimed !== undefined) {
      return buildOwnedEditorFileId(updatedPath, file.worktreeId, file.runtimeEnvironmentId)
    }
    const id = resolveEditorFileIdForOwner(
      state,
      updatedPath,
      file.worktreeId,
      file.runtimeEnvironmentId,
      ['edit']
    )
    if (id === updatedPath) {
      plainPathOwner.set(updatedPath, ownerKey)
    }
    return id
  }

  const rekeys: OpenFilePathRekey[] = []
  // Edits first so a preview can point its source id at the moved edit's new id.
  const newEditIdByOldId = new Map<string, string>()
  for (const file of filesToMove) {
    if (file.mode !== 'edit') {
      continue
    }
    const newId = reservedSourceId(file)
    newEditIdByOldId.set(file.id, newId)
    rekeys.push({
      oldFileId: file.id,
      newFileId: newId,
      oldFilePath: file.filePath,
      newFilePath: updatedPathOf(file),
      newRelativePath: relativeOf(file),
      newLanguage: detectLanguage(basename(updatedPathOf(file))),
      // Only an explicit rename of the file itself consumes untitled status; a
      // containing-directory move keeps it.
      consumeUntitled: file.isUntitled === true && file.filePath === fromPath
    })
  }
  for (const file of filesToMove) {
    if (file.mode !== 'markdown-preview') {
      continue
    }
    const newSourceFileId =
      (file.markdownPreviewSourceFileId
        ? newEditIdByOldId.get(file.markdownPreviewSourceFileId)
        : undefined) ?? reservedSourceId(file)
    rekeys.push({
      oldFileId: file.id,
      newFileId: `markdown-preview::${newSourceFileId}`,
      oldFilePath: file.filePath,
      newFilePath: updatedPathOf(file),
      newRelativePath: relativeOf(file),
      newMarkdownPreviewSourceFileId: newSourceFileId
    })
  }
  // Only single-file staged/unstaged diff ids are purely path-derived, so only
  // they can be retargeted from path. Branch/commit diffs carry extra compare
  // metadata and "Changes" is worktree-rooted — rebuilding those from path alone
  // would produce the wrong id.
  for (const file of filesToMove) {
    if (file.mode !== 'diff' || (file.diffSource !== 'staged' && file.diffSource !== 'unstaged')) {
      continue
    }
    const newRelativePath = relativeOf(file)
    rekeys.push({
      oldFileId: file.id,
      newFileId: buildDiffEditorFileId(
        file.worktreeId,
        file.diffSource,
        newRelativePath,
        file.runtimeEnvironmentId
      ),
      oldFilePath: file.filePath,
      newFilePath: updatedPathOf(file),
      newRelativePath
    })
  }
  if (rekeys.length === 0) {
    return { ok: true }
  }
  return useAppStore.getState().rekeyOpenFilesForPathChange({ rekeys, moveOperationId })
}

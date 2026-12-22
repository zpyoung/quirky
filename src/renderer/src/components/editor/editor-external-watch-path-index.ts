import { joinPath } from '@/lib/path'
import { getExternalFileChangeRelativePath } from '@/components/right-sidebar/useFileExplorerWatch'
import type { OpenFile } from '@/store/slices/editor'
import type { FsChangedPayload } from '../../../../shared/filesystem-entry-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/cross-platform-path'
import {
  IndexedPathLookup,
  pathBelowFolderIn,
  type IndexedPath
} from './editor-external-watch-path-lookup'

// NFC can only fold a spelling that has a non-ASCII code unit, so ASCII paths skip the cross-spelling index.
const NON_ASCII = /[\u0080-\uffff]/

type WatchScope = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId: string | null
}

type IndexedOpenFile = {
  file: OpenFile
  index: number
  normalizedPath: string | null
}

export type IndexedExternalWatchChange = IndexedPath & {
  relativePath: string
}

type DeletedOpenEditor = { file: OpenFile; normalizedDeletePath: string }

export type EditorExternalWatchBatchPathIndex = {
  createOrUpdatePaths: ReadonlyMap<string, string>
  hasFolderCreates: boolean
  changes: readonly IndexedExternalWatchChange[]
  deletedOpenEditors: readonly DeletedOpenEditor[]
  /** Tabs whose own path had no delete but an ancestor folder's did. */
  openEditorsBelowDeletedFolders: readonly DeletedOpenEditor[]
  hasCombinedDiffConsumer: boolean
  matchesCreateOrUpdate: (file: OpenFile) => boolean
  isBelowCreatedFolder: (file: OpenFile) => boolean
  matchingOpenFiles: (
    change: IndexedExternalWatchChange,
    currentOpenFiles?: OpenFile[]
  ) => OpenFile[]
}

function openFileRuntimeOwner(file: Pick<OpenFile, 'runtimeEnvironmentId'>): string | null {
  return file.runtimeEnvironmentId?.trim() || null
}

function addToListMap<T>(map: Map<string, T[]>, key: string, value: T): void {
  const existing = map.get(key)
  if (existing) {
    existing.push(value)
  } else {
    map.set(key, [value])
  }
}

function collectMatchingFiles(
  direct: readonly IndexedOpenFile[],
  diffs: readonly IndexedOpenFile[],
  otherSpellings: readonly IndexedOpenFile[]
): OpenFile[] {
  const byIndex = new Map<number, OpenFile>()
  for (const entry of [...direct, ...diffs, ...otherSpellings]) {
    byIndex.set(entry.index, entry.file)
  }
  return [...byIndex.entries()].sort(([left], [right]) => left - right).map(([, file]) => file)
}

class IndexedOpenFileLookup {
  private readonly directEditors = new Map<string, IndexedOpenFile[]>()
  private readonly diffsByRelativePath = new Map<string, IndexedOpenFile[]>()
  // Why: macOS watchers report stored (often NFD) names while Git opens them NFC. Only clean tabs and
  // diffs join, so a distinct file on a byte-exact filesystem never marks unsaved edits changed on disk.
  private readonly reloadableByComposedPath = new Map<string, IndexedOpenFile[]>()
  readonly indexedOpenFiles = new Map<string, IndexedOpenFile>()
  readonly hasCombinedDiffConsumer: boolean

  constructor(openFiles: OpenFile[], scope: WatchScope) {
    let hasCombinedDiffConsumer = false
    for (const [index, file] of openFiles.entries()) {
      if (
        file.worktreeId !== scope.worktreeId ||
        openFileRuntimeOwner(file) !== scope.runtimeEnvironmentId
      ) {
        continue
      }
      if (
        file.mode === 'diff' &&
        (file.diffSource === 'combined-uncommitted' || file.diffSource === 'combined-all')
      ) {
        hasCombinedDiffConsumer = true
        continue
      }
      if (file.mode === 'diff') {
        if (file.diffSource === 'unstaged' || file.diffSource === 'staged') {
          const indexedDiff: IndexedOpenFile = { file, index, normalizedPath: null }
          addToListMap(this.diffsByRelativePath, file.relativePath, indexedDiff)
          if (!file.isDirty && NON_ASCII.test(file.relativePath)) {
            addToListMap(
              this.reloadableByComposedPath,
              normalizeRuntimePathForComparison(joinPath(scope.worktreePath, file.relativePath)),
              indexedDiff
            )
          }
        }
        continue
      }
      if (file.mode !== 'edit' && file.mode !== 'markdown-preview') {
        continue
      }
      const normalizedPath = normalizeRuntimePathForComparison(file.filePath)
      const indexedFile = { file, index, normalizedPath }
      this.indexedOpenFiles.set(file.id, indexedFile)
      addToListMap(this.directEditors, file.filePath, indexedFile)
      if (!file.isDirty && NON_ASCII.test(file.filePath)) {
        addToListMap(this.reloadableByComposedPath, normalizedPath, indexedFile)
      }
    }
    this.hasCombinedDiffConsumer = hasCombinedDiffConsumer
  }

  matchingOpenFiles(change: IndexedExternalWatchChange): OpenFile[] {
    return collectMatchingFiles(
      this.directEditors.get(change.absolutePath) ?? [],
      this.diffsByRelativePath.get(change.relativePath) ?? [],
      this.reloadableByComposedPath.get(change.normalizedPath) ?? []
    )
  }
}

export function indexEditorExternalWatchBatchPaths(
  payload: FsChangedPayload,
  openFiles: OpenFile[],
  scope: WatchScope
): EditorExternalWatchBatchPathIndex {
  const createOrUpdateLookup = new IndexedPathLookup<IndexedPath>()
  const deleteLookup = new IndexedPathLookup<IndexedPath>()
  const folderCreateLookup = new IndexedPathLookup<IndexedPath>()
  const createOrUpdatePaths = new Map<string, string>()
  let hasDeletes = false
  let hasFolderCreates = false
  const changesByRelativePath = new Map<string, IndexedExternalWatchChange>()

  for (const event of payload.events) {
    if (event.kind === 'overflow') {
      continue
    }
    const eventPath: IndexedPath = {
      absolutePath: event.absolutePath,
      normalizedPath: normalizeRuntimePathForComparison(event.absolutePath)
    }
    if (event.kind === 'delete') {
      deleteLookup.add(eventPath, eventPath)
      hasDeletes = true
      continue
    }
    if (event.isDirectory !== true) {
      createOrUpdatePaths.set(eventPath.normalizedPath, event.absolutePath)
      createOrUpdateLookup.add(eventPath, eventPath)
    }
    // Why: a create whose stat failed carries no isDirectory and may be a folder moved back.
    if (event.kind === 'create' && event.isDirectory !== false) {
      folderCreateLookup.add(eventPath, eventPath)
      hasFolderCreates = true
    }
    const relativePath = getExternalFileChangeRelativePath(
      scope.worktreePath,
      event.absolutePath,
      event.isDirectory
    )
    if (relativePath && !changesByRelativePath.has(relativePath)) {
      const absolutePath = joinPath(scope.worktreePath, relativePath)
      changesByRelativePath.set(relativePath, {
        relativePath,
        absolutePath,
        normalizedPath: eventPath.normalizedPath
      })
    }
  }

  const initialOpenFileLookup = new IndexedOpenFileLookup(openFiles, scope)
  const openFileLookups = new WeakMap<OpenFile[], IndexedOpenFileLookup>()
  openFileLookups.set(openFiles, initialOpenFileLookup)
  const getOpenFileLookup = (currentOpenFiles: OpenFile[]): IndexedOpenFileLookup => {
    const existing = openFileLookups.get(currentOpenFiles)
    if (existing) {
      return existing
    }
    const indexed = new IndexedOpenFileLookup(currentOpenFiles, scope)
    openFileLookups.set(currentOpenFiles, indexed)
    return indexed
  }
  const normalizedPathOf = (file: OpenFile): string =>
    initialOpenFileLookup.indexedOpenFiles.get(file.id)?.normalizedPath ??
    normalizeRuntimePathForComparison(file.filePath)
  const matchesCreateOrUpdate = (file: OpenFile): boolean =>
    createOrUpdateLookup.get(normalizedPathOf(file)) !== undefined
  const rootPrefix = `${normalizeRuntimePathForComparison(scope.worktreePath)}/`
  const isBelowCreatedFolder = (file: OpenFile): boolean =>
    pathBelowFolderIn(folderCreateLookup, normalizedPathOf(file), rootPrefix) !== undefined
  const deletedOpenEditors: DeletedOpenEditor[] = []
  const openEditorsBelowDeletedFolders: DeletedOpenEditor[] = []
  if (hasDeletes) {
    for (const { file, normalizedPath } of initialOpenFileLookup.indexedOpenFiles.values()) {
      const deletedPath = deleteLookup.get(normalizedPath!)
      if (deletedPath) {
        deletedOpenEditors.push({ file, normalizedDeletePath: deletedPath.normalizedPath })
        continue
      }
      const normalizedDeletePath = pathBelowFolderIn(deleteLookup, normalizedPath!, rootPrefix)
      if (normalizedDeletePath) {
        openEditorsBelowDeletedFolders.push({ file, normalizedDeletePath })
      }
    }
  }

  return {
    createOrUpdatePaths,
    hasFolderCreates,
    changes: [...changesByRelativePath.values()],
    deletedOpenEditors,
    openEditorsBelowDeletedFolders,
    hasCombinedDiffConsumer: initialOpenFileLookup.hasCombinedDiffConsumer,
    matchesCreateOrUpdate,
    isBelowCreatedFolder,
    matchingOpenFiles: (change, currentOpenFiles = openFiles) =>
      getOpenFileLookup(currentOpenFiles).matchingOpenFiles(change)
  }
}

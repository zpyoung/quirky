import { assertRuntimeFileMutationExpectation } from './file-mutation-expectation'
import { formatEditorText } from '../../editor/format-editor-text'
import { SSH_FORMATTER_UNSUPPORTED_MESSAGE } from '../../../shared/editor-formatter'
import {
  requireLocalRuntimeFileRoute,
  requireRuntimeFileProvider,
  resolveFileExplorerPath,
  resolveFileExplorerPaths,
  runtimeFileRouteForTarget
} from './file-target'
import type { RuntimeFileCommandHost } from './file-command-host'
import { resolveRuntimeAuthorizedPath } from './chat-scratch-file-root'
import { joinWorktreeRelativePath } from '../runtime-relative-paths'
import { constants, copyFile, mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {
  FileWriteDiskPrecondition,
  FileWriteResult
} from '../../../shared/file-write-disk-precondition'
import { isPathInsideOrEqual } from '../../../shared/cross-platform-path'
import { undoCreatedLocalPath } from '../../ipc/filesystem/undo-created-path'

type RuntimeFileMutationHost = Pick<
  RuntimeFileCommandHost,
  'requireStore' | 'resolveRuntimeFileTarget'
>

export class RuntimeFileMutations {
  constructor(private readonly host: RuntimeFileMutationHost) {}

  async formatFileExplorerText(
    worktreeSelector: string,
    relativePath: string,
    text: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ) {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    return formatEditorText(this.host.requireStore(), target, text, () => {
      if (runtimeFileRouteForTarget(target).kind !== 'local') {
        throw new Error(SSH_FORMATTER_UNSUPPORTED_MESSAGE)
      }
    })
  }

  async writeFileExplorerFile(
    worktreeSelector: string,
    relativePath: string,
    content: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string,
    diskPrecondition?: FileWriteDiskPrecondition
  ): Promise<FileWriteResult> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    return requireRuntimeFileProvider(target, this.host).writeFileWithDiskPrecondition(
      target.path,
      content,
      diskPrecondition
    )
  }

  async writeFileExplorerFileBase64(
    worktreeSelector: string,
    relativePath: string,
    contentBase64: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(target, this.host).writeFileBase64(target.path, contentBase64)
    return { ok: true }
  }

  async writeFileExplorerFileBase64Chunk(
    worktreeSelector: string,
    relativePath: string,
    contentBase64: string,
    append: boolean,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string,
    mode?: number
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(target, this.host).writeFileBase64Chunk(
      target.path,
      contentBase64,
      append,
      mode
    )
    return { ok: true }
  }

  async createFileExplorerFile(
    worktreeSelector: string,
    relativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(target, this.host).createFile(target.path)
    return { ok: true }
  }

  async createFileExplorerDir(
    worktreeSelector: string,
    relativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(target, this.host).createDir(target.path)
    return { ok: true }
  }

  async createFileExplorerDirNoClobber(
    worktreeSelector: string,
    relativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(target, this.host).createDirNoClobber(target.path)
    return { ok: true }
  }

  async commitFileExplorerUpload(
    worktreeSelector: string,
    tempRelativePath: string,
    finalRelativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const [tempTarget, finalTarget] = await resolveFileExplorerPaths(this.host, worktreeSelector, [
      tempRelativePath,
      finalRelativePath
    ])
    assertRuntimeFileMutationExpectation(
      tempTarget.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    requireLocalRuntimeFileRoute(tempTarget)
    // Why: commit through the resolved (not symlink-preserving) temp and final paths.
    const store = this.host.requireStore()
    const tempPath = await resolveRuntimeAuthorizedPath(tempTarget.path, store)
    const finalPath = await resolveRuntimeAuthorizedPath(finalTarget.path, store)
    await mkdir(dirname(finalPath), { recursive: true })
    await copyFile(tempPath, finalPath, constants.COPYFILE_EXCL)
    await rm(tempPath, { force: true })
    return { ok: true }
  }

  async renameFileExplorerPath(
    worktreeSelector: string,
    oldRelativePath: string,
    newRelativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const [oldTarget, newTarget] = await resolveFileExplorerPaths(this.host, worktreeSelector, [
      oldRelativePath,
      newRelativePath
    ])
    assertRuntimeFileMutationExpectation(
      oldTarget.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(oldTarget, this.host).renameNoClobber(
      oldTarget.path,
      newTarget.path
    )
    return { ok: true }
  }

  async copyFileExplorerPath(
    worktreeSelector: string,
    sourceRelativePath: string,
    destinationRelativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const [sourceTarget, destinationTarget] = await resolveFileExplorerPaths(
      this.host,
      worktreeSelector,
      [sourceRelativePath, destinationRelativePath]
    )
    assertRuntimeFileMutationExpectation(
      sourceTarget.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(sourceTarget, this.host).copy(
      sourceTarget.path,
      destinationTarget.path
    )
    return { ok: true }
  }

  async undoFileExplorerCreate(
    worktreeSelector: string,
    relativePath: string,
    kind: 'file' | 'directory',
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<FileWriteResult> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    requireLocalRuntimeFileRoute(target)
    const store = this.host.requireStore()
    const root = await resolveRuntimeAuthorizedPath(target.worktree.path, store)
    const path = await resolveRuntimeAuthorizedPath(target.path, store, {
      preserveSymlink: true
    })
    if (path === root || !isPathInsideOrEqual(root, path)) {
      throw new Error('Undo Create requires a path inside the workspace.')
    }
    return undoCreatedLocalPath(path, kind)
  }

  async deleteFileExplorerPath(
    worktreeSelector: string,
    relativePath: string,
    recursive?: boolean,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    if (target.path === joinWorktreeRelativePath(target.worktree.path, '')) {
      throw new Error('invalid_relative_path')
    }
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    // Why: a non-local runtime has no client Trash; this delete is permanent, so the renderer confirms before calling.
    await requireRuntimeFileProvider(target, this.host).deletePath(target.path, recursive)
    return { ok: true }
  }
}

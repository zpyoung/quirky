import { constants, realpath } from 'node:fs/promises'
import { RuntimeTerminalFileGrants, type RuntimeTerminalFileGrantHost } from './file-grants'
import type {
  RuntimeFilePreviewResult,
  RuntimeFileReadChunkResult,
  RuntimeFileReadResult,
  RuntimeTerminalPathResolution
} from '../../../../shared/runtime-file-contracts'
import {
  assertTerminalFileGrantFresh,
  canonicalPathForArtifactComparison,
  truncateMobileFilePreview
} from './artifact-integrity'
import {
  openLocalTerminalArtifactGrant,
  readLocalTerminalArtifactFileFromHandle,
  readLocalTerminalArtifactPreviewFromHandle,
  readLocalTerminalArtifactRangeFromHandle
} from './local-artifact-read'
import { statLocalTerminalArtifact } from './artifact-stat'
import { assertPreviewWithinTransportBudget } from '../../files/file-preview-budget'
import { isMobileBinaryPath } from '../../files/mobile-file-kind'
import { writeTerminalArtifactFile } from './artifact-write'

export class RuntimeTerminalArtifacts {
  private readonly grants: RuntimeTerminalFileGrants

  constructor(host: RuntimeTerminalFileGrantHost) {
    this.grants = new RuntimeTerminalFileGrants(host)
  }

  async resolveAbsoluteFileGrant(args: {
    worktreeId: string
    absolutePath: string
    clientId?: string
    inPlace?: { maxBytes: number }
  }): Promise<RuntimeTerminalPathResolution> {
    const { absolutePath, worktreeId, inPlace } = args
    const unsupported = (): RuntimeTerminalPathResolution => ({
      worktree: worktreeId,
      absolutePath,
      relativePath: null,
      exists: true,
      isDirectory: false,
      openTarget: { kind: 'unsupported', reason: 'in_place_file_not_supported' }
    })
    // Unlike a legacy absolute grant, a scoped grant cannot inherit a symlink's destination.
    const canonicalPath = inPlace
      ? await realpath(absolutePath)
      : await canonicalPathForArtifactComparison(absolutePath)
    if (inPlace && (canonicalPath !== absolutePath || isMobileBinaryPath(canonicalPath))) {
      return unsupported()
    }
    const { stats, byteLength, binary, ...integrity } = await statLocalTerminalArtifact(
      canonicalPath,
      inPlace?.maxBytes
    )
    const isDirectory = stats.isDirectory()
    if (
      inPlace &&
      (isDirectory ||
        binary !== false ||
        byteLength !== stats.size ||
        byteLength > inPlace.maxBytes)
    ) {
      return unsupported()
    }
    const grant = isDirectory
      ? null
      : this.grants.createTerminalFileGrant({
          worktreeId: args.worktreeId,
          absolutePath: canonicalPath,
          clientId: args.clientId,
          stats,
          ...integrity
        })
    return {
      worktree: args.worktreeId,
      relativePath: null,
      absolutePath: canonicalPath,
      exists: true,
      isDirectory,
      openTarget: grant
        ? {
            kind: 'absolute-file',
            provider: grant.provider,
            absolutePath: canonicalPath,
            grantId: grant.id,
            byteLength,
            binary: isMobileBinaryPath(canonicalPath) || binary
          }
        : undefined
    }
  }

  async readTerminalArtifactFile(
    worktreeSelector: string,
    grantId: string,
    absolutePath: string,
    clientId?: string
  ): Promise<RuntimeFileReadResult> {
    const { grant, target } = await this.grants.requireTerminalFileGrant(
      worktreeSelector,
      grantId,
      absolutePath,
      clientId
    )
    if (isMobileBinaryPath(grant.absolutePath)) {
      throw new Error('binary_file')
    }
    let content: string
    const handle = await openLocalTerminalArtifactGrant(grant, constants.O_RDONLY)
    try {
      content = await readLocalTerminalArtifactFileFromHandle(handle, grant)
    } finally {
      await handle.close()
    }
    this.grants.refreshTerminalFileGrant(grant)
    const truncated = truncateMobileFilePreview(content)

    return {
      worktree: target.worktree.id,
      relativePath: grant.absolutePath,
      content: truncated.content,
      truncated: truncated.truncated,
      byteLength: truncated.byteLength
    }
  }

  async readTerminalArtifactPreview(
    worktreeSelector: string,
    grantId: string,
    absolutePath: string,
    clientId?: string,
    maxContentBytes?: number
  ): Promise<RuntimeFilePreviewResult> {
    const { grant } = await this.grants.requireTerminalFileGrant(
      worktreeSelector,
      grantId,
      absolutePath,
      clientId
    )
    const handle = await openLocalTerminalArtifactGrant(grant, constants.O_RDONLY)
    try {
      const preview = await readLocalTerminalArtifactPreviewFromHandle(
        handle,
        grant,
        maxContentBytes
      )
      this.grants.refreshTerminalFileGrant(grant)
      return assertPreviewWithinTransportBudget(preview, maxContentBytes)
    } finally {
      await handle.close()
    }
  }

  async readTerminalArtifactChunk(
    worktreeSelector: string,
    grantId: string,
    absolutePath: string,
    offset: number,
    length: number,
    clientId?: string
  ): Promise<RuntimeFileReadChunkResult> {
    const { grant } = await this.grants.requireTerminalFileGrant(
      worktreeSelector,
      grantId,
      absolutePath,
      clientId
    )
    const handle = await openLocalTerminalArtifactGrant(grant, constants.O_RDONLY)
    try {
      const chunk = await readLocalTerminalArtifactRangeFromHandle(handle, grant, offset, length)
      this.grants.refreshTerminalFileGrant(grant)
      return chunk
    } finally {
      await handle.close()
    }
  }

  /** A granted file's `files.stat` answer, so a reader can page it and spot a rewrite. */
  async statTerminalArtifact(
    worktreeSelector: string,
    grantId: string,
    absolutePath: string,
    clientId?: string
  ): Promise<{ size: number; isDirectory: false; mtime: number; ctime: number }> {
    const { grant } = await this.grants.requireTerminalFileGrant(
      worktreeSelector,
      grantId,
      absolutePath,
      clientId
    )
    const handle = await openLocalTerminalArtifactGrant(grant, constants.O_RDONLY)
    try {
      const stats = await handle.stat()
      if (!stats.isFile()) {
        throw new Error('Cannot read a directory')
      }
      assertTerminalFileGrantFresh(grant, stats)
      this.grants.refreshTerminalFileGrant(grant)
      return { size: stats.size, isDirectory: false, mtime: stats.mtimeMs, ctime: stats.ctimeMs }
    } finally {
      await handle.close()
    }
  }

  revokeTerminalFileGrantsForClient(clientId: string): void {
    this.grants.revokeTerminalFileGrantsForClient(clientId)
  }

  writeTerminalArtifactFile(
    worktreeSelector: string,
    grantId: string,
    absolutePath: string,
    content: string,
    clientId?: string
  ): Promise<{ ok: true }> {
    return writeTerminalArtifactFile(
      this.grants,
      worktreeSelector,
      grantId,
      absolutePath,
      content,
      clientId
    )
  }
}

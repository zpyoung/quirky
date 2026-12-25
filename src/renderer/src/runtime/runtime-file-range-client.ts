import type { RuntimeFileReadChunkResult } from '../../../shared/runtime-types'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { validateFileRangeRequest } from '../../../shared/file-range-read'
import type { RuntimeFileReadArgs } from './runtime-file-client-types'
import type { PathStat } from '../../../shared/path-stat'
import { assertExternalSshReadOwnership, canReadRelativeRuntimeFile } from './runtime-file-routing'
import { callRuntimeRpc } from './runtime-rpc-client'
import { RuntimeRpcCallError } from './runtime-rpc-result'
import { toRuntimeWorktreeSelector } from './runtime-worktree-selector'
import { remoteFileRequest, type RemoteFileLocator } from '../../../shared/remote-file-locator'

/** A file on a paired runtime, addressed the way its host's `files.*` methods expect. */
export type RuntimeRemoteFileAddress = {
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>
  worktree: string
  /** Pins a multi-call read to one pairing, so a re-pair cannot switch hosts mid-read. */
  expectedEnvironmentPairingRevision?: number
} & RemoteFileLocator

function rangeReadTarget(args: RuntimeFileReadArgs): RuntimeRemoteFileAddress | null {
  assertExternalSshReadOwnership(args.target, args.connectionId, args.expectedExternalSshTargetId)
  const target = args.target
  if (target.kind !== 'environment') {
    return null
  }
  if (!args.worktreeId) {
    throw new Error('Remote file has no owning runtime worktree')
  }
  const worktree = toRuntimeWorktreeSelector(args.worktreeId)
  if (args.terminalArtifactGrantId) {
    return { target, worktree, grantId: args.terminalArtifactGrantId, absolutePath: args.filePath }
  }
  if (!canReadRelativeRuntimeFile(args.relativePath)) {
    throw new Error('Remote file is outside the owning runtime worktree')
  }
  return { target, worktree, relativePath: args.relativePath }
}

export type RuntimeFileSnapshot = PathStat & { ctime?: number }

export function isSameFileVersion(
  before: RuntimeFileSnapshot,
  after: RuntimeFileSnapshot
): boolean {
  return after.size === before.size && after.mtime === before.mtime && after.ctime === before.ctime
}

export function statRemoteRuntimeFile(
  remote: RuntimeRemoteFileAddress
): Promise<RuntimeFileSnapshot> {
  const { method, params } = remoteFileRequest(remote.worktree, remote, 'stat')
  return callRuntimeRpc<RuntimeFileSnapshot>(remote.target, method, params, {
    timeoutMs: 15_000,
    expectedEnvironmentPairingRevision: remote.expectedEnvironmentPairingRevision
  })
}

export function readRemoteRuntimeFileChunk(
  remote: RuntimeRemoteFileAddress,
  offset: number,
  length: number
): Promise<RuntimeFileReadChunkResult> {
  const { method, params } = remoteFileRequest(remote.worktree, remote, 'readChunk')
  return callRuntimeRpc<RuntimeFileReadChunkResult>(
    remote.target,
    method,
    { ...params, offset, length },
    {
      timeoutMs: 60_000,
      expectedEnvironmentPairingRevision: remote.expectedEnvironmentPairingRevision
    }
  )
}

export async function statRuntimeReadTarget(
  args: RuntimeFileReadArgs
): Promise<RuntimeFileSnapshot> {
  const remote = rangeReadTarget(args)
  if (!remote) {
    return window.api.fs.stat({
      filePath: args.filePath,
      connectionId: args.connectionId,
      access: args.access
    })
  }
  return statRemoteRuntimeFile(remote)
}

export async function readRuntimeFileRange(
  args: RuntimeFileReadArgs,
  offset: number,
  length: number
): Promise<Uint8Array<ArrayBuffer>> {
  validateFileRangeRequest(offset, length)
  const remote = rangeReadTarget(args)
  let result: RuntimeFileReadChunkResult
  try {
    result = remote
      ? await readRemoteRuntimeFileChunk(remote, offset, length)
      : await window.api.fs.readFileChunk({
          filePath: args.filePath,
          connectionId: args.connectionId,
          access: args.access,
          offset,
          length
        })
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      throw new Error(
        'Large CSV previews require a newer Quirky server. Update the server and retry.'
      )
    }
    throw error
  }
  const bytes = Uint8Array.from(atob(result.contentBase64), (character) => character.charCodeAt(0))
  if (bytes.length !== result.bytesRead || bytes.length > length || bytes.length === 0) {
    throw new Error('File changed or returned an invalid CSV chunk. Reload the preview.')
  }
  return bytes
}

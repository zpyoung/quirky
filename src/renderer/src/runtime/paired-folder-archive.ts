import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import type { RuntimeStatus } from '../../../shared/runtime-types'
import type { RemoveWorktreeResult } from '../../../shared/worktree/create-types'
import {
  FOLDER_ARCHIVE_REVIEW_CHANGED,
  FOLDER_ARCHIVE_UNCONFIRMED,
  type ReviewedFolderArchiveRemoval
} from '../../../shared/rpc-contract/folder-archive-review'
import { callRuntimeRpc } from './runtime-rpc-client'
import { captureRuntimeEnvironmentRequestRevision } from './runtime-environment-revision'
import { assertRuntimeStatusCompatible } from './runtime-protocol-compat'

type PairedTarget = Extract<RuntimeClientTarget, { kind: 'environment' }>

export type FolderArchiveOwnerPin = {
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId: string
  skipCompatibilityCheck: true
}

export async function pinFolderArchiveOwner(target: PairedTarget): Promise<FolderArchiveOwnerPin> {
  const expectedEnvironmentPairingRevision = captureRuntimeEnvironmentRequestRevision(
    target.environmentId
  )
  const status = await callRuntimeRpc<RuntimeStatus>(target, 'status.get', undefined, {
    timeoutMs: 15_000,
    expectedEnvironmentPairingRevision
  })
  assertRuntimeStatusCompatible(status)
  if (typeof status.runtimeId !== 'string' || !status.runtimeId.trim()) {
    throw new Error(FOLDER_ARCHIVE_REVIEW_CHANGED)
  }
  return {
    expectedEnvironmentPairingRevision,
    expectedEnvironmentRuntimeId: status.runtimeId,
    skipCompatibilityCheck: true
  }
}

export async function removeWithPairedFolderArchive(
  target: PairedTarget,
  pin: FolderArchiveOwnerPin,
  review: Omit<ReviewedFolderArchiveRemoval, 'runtimeId'>,
  options: { timeoutMs: number; beforeSend: () => void }
): Promise<RemoveWorktreeResult> {
  const result = await callRuntimeRpc<
    RemoveWorktreeResult & {
      removed?: boolean
      folderArchiveExecution?: unknown
    }
  >(
    target,
    'folderWorkspace.removeReviewed',
    {
      ...review,
      runtimeId: pin.expectedEnvironmentRuntimeId
    },
    { ...options, ...pin }
  )
  if (result?.removed !== true) {
    throw new Error(FOLDER_ARCHIVE_UNCONFIRMED)
  }
  // Removal acceptance is independent of execution and is not proof of script completion.
  const { archiveHookRan, ...removal } = result
  return result.folderArchiveExecution === 'completed' && archiveHookRan === true
    ? { ...removal, archiveHookRan }
    : removal
}

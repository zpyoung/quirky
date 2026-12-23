import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import { LOCAL_EXECUTION_HOST_ID } from '../shared/execution-host'
import {
  AvatarWorktreeRemovalCandidate,
  avatarWorktreeRemovalBlocker,
  avatarWorktreeRemovalFingerprint
} from '../shared/avatar/avatar-worktree-removal'
import { ensureWorkspaceCleanupRunner } from './workspace-cleanup-runner-registry'
import { getExplicitWorktreeIdSelector } from './runtime/runtime-worktree-selection'

/** Rechecks a named checkout on its owner immediately before an approved, non-force removal. */
export async function assertReviewedWorkspaceRemoval(
  runtime: QuirkyRuntimeService,
  selector: string,
  hostId: string | undefined,
  expectedFingerprint: string,
  signal?: AbortSignal
): Promise<void> {
  const worktreeId = getExplicitWorktreeIdSelector(selector)
  if (worktreeId === null || hostId !== LOCAL_EXECUTION_HOST_ID) {
    throw new Error('Reviewed removal requires an exact worktree on this host.')
  }
  const scan = await (
    await ensureWorkspaceCleanupRunner(runtime)
  ).scan({ worktreeIds: [worktreeId], forRemoval: true }, { signal })
  signal?.throwIfAborted()
  const matches = scan.candidates.filter(
    (candidate) =>
      candidate.worktreeId === worktreeId && candidate.executionHostId === LOCAL_EXECUTION_HOST_ID
  )
  const parsed = AvatarWorktreeRemovalCandidate.safeParse(
    matches.length === 1 ? matches[0] : undefined
  )
  if (!parsed.success) {
    throw new Error('Could not verify this worktree for removal; it was left alone.')
  }
  const blocker = avatarWorktreeRemovalBlocker(parsed.data)
  if (blocker !== null) {
    throw new Error(`Worktree was left alone: ${blocker}.`)
  }
  if (avatarWorktreeRemovalFingerprint(parsed.data) !== expectedFingerprint) {
    throw new Error('Worktree changed since approval; it was left alone.')
  }
}

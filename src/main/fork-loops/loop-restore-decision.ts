import type { LoopAttempt, LoopRestorePreview } from '../../shared/fork-loops/loop-checkpoint'
import type { LoopCheckpointControls } from './loop-checkpoint-controls'
import type { StoredLoop } from './loop-database'
import type { LoopDecisionExecutor, LoopDecisionProposal } from './loop-owner-decisions'

const EFFECTS_NAMED = 10

/**
 * Asks to put back every file only the loop changed since the checkpoint. Null when there is none,
 * because approving would then do nothing.
 */
export function restoreProposalOf(args: {
  loop: StoredLoop
  preview: LoopRestorePreview
  /** Names the checkpoint, with what it measured. */
  checkpoint: string
  reason: string
  iteration: LoopAttempt | null
}): LoopDecisionProposal | null {
  const { loop, preview, checkpoint, reason, iteration } = args
  const ready = preview.files.filter(({ state }) => state === 'ready')
  if (ready.length === 0) {
    return null
  }
  const { effects, recovery, reference, token } = preview
  const unnamed = effects.length - EFFECTS_NAMED
  return {
    kind: 'restore',
    objectiveRevision: loop.objective?.revision ?? 1,
    title: `Restore ${checkpoint}?`,
    reason,
    evidenceIteration: iteration,
    preview: {
      // what is left alone comes last, so a long list never hides a change behind it
      files: [
        ...ready.map(({ path, change }) => ({
          path,
          change: change === 'remove' ? ('remove' as const) : ('restore' as const)
        })),
        ...preview.files
          .filter(({ state }) => state !== 'ready')
          .map(({ path }) => ({ path, change: 'keep' as const }))
      ],
      keeps: [],
      cannotUndo: [
        ...effects.slice(-EFFECTS_NAMED).map(({ description }) => description),
        ...(unnamed > 0 ? [`${unnamed} earlier effect(s)`] : []),
        ...recovery.reasons
      ]
    },
    pause: { reason: 'checkpoint-recovery', detail: reason },
    restore: { reference, token, paths: ready.map(({ path }) => path) }
  }
}

/** Restores exactly what the approved preview showed, or nothing. */
export function restoreExecutor(controls: () => LoopCheckpointControls): LoopDecisionExecutor {
  return {
    assertReady: (loopId) => controls().assertMayRestore(loopId),
    execute: async (loopId, _decision, order) =>
      order === null ? 'failed' : controls().applyApproved(loopId, order)
  }
}

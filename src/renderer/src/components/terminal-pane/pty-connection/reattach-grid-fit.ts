import type { ManagedPane } from '@/lib/pane-manager/pane-manager'
import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime-pty-id'
import { safeFitAndThen } from '@/lib/pane-manager/pane-tree-ops'
import { getFitOverrideForPty } from '@/lib/pane-manager/mobile-fit-overrides'
import { resolvePositiveTerminalDimensions } from '../terminal-snapshot-replay-paint'

import type { ReattachPayloadContext } from './reattach-payload-context'
import type { ReattachPayloadSession } from './reattach-payload-session'

/** Records a too-wide alt frame the reattach replay omitted, keyed by its capture width. */
export function noteReattachAltFrameSkip(
  ctx: ReattachPayloadContext,
  skip: boolean,
  captureCols: number | undefined
): boolean {
  if (skip) {
    ctx.skippedAltFrameCaptureCols = captureCols ?? null
  }
  return skip
}

function resolvePaintedSnapshotDimensions(
  ctx: ReattachPayloadContext
): { cols: number; rows: number } | null {
  if (!ctx.reattachPayloadApplied || ctx.skippedAltFrameCaptureCols !== null) {
    return null
  }
  if (ctx.connectResult?.snapshot) {
    return resolvePositiveTerminalDimensions(
      ctx.connectResult.snapshotCols,
      ctx.connectResult.snapshotRows
    )
  }
  if (ctx.revealFollowsTerminalPark && ctx.prefetchedParkModelSnapshot) {
    return resolvePositiveTerminalDimensions(
      ctx.prefetchedParkModelSnapshot.cols,
      ctx.prefetchedParkModelSnapshot.rows
    )
  }
  return null
}

// The queued callback must not retain the reattach transaction and its replay buffers.
function deferredGridPush(
  session: ReattachPayloadSession,
  gridPush: { shouldContinue: () => boolean; continuation: () => void },
  skippedAltFrameCaptureCols: number | null
): () => void {
  return () => {
    gridPush.continuation()
    if (gridPush.shouldContinue() && skippedAltFrameCaptureCols === session.pane.terminal.cols) {
      session.markHiddenOutputRestoreNeeded()
    }
  }
}

/** Fits a reattached pane and pushes the resulting grid to its PTY. */
export async function fitReattachedPaneToGrid(
  session: ReattachPayloadSession,
  ctx: ReattachPayloadContext
): Promise<void> {
  const paintedSnapshotDimensions = resolvePaintedSnapshotDimensions(ctx)
  const skippedAltFrameCaptureCols = ctx.skippedAltFrameCaptureCols
  ctx.connectResult = null
  ctx.prefetchedParkModelSnapshot = null
  if (!ctx.isCurrentReattachPayload()) {
    return
  }
  const reattachPtyId = session.transport.getPtyId()
  if (!reattachPtyId) {
    return
  }
  if (getFitOverrideForPty(reattachPtyId)) {
    if (ctx.isCurrentReattachPayload() && !isRemoteRuntimePtyId(reattachPtyId)) {
      window.api.pty.signal(reattachPtyId, 'SIGWINCH')
    }
    return
  }
  const gridPush = session.createReattachGridPush(ctx.attemptGeneration, reattachPtyId, {
    paintedSnapshotDimensions
  })
  const continuation = deferredGridPush(session, gridPush, skippedAltFrameCaptureCols)
  const fit = safeFitAndThen(session.pane, 'reattach-pty-resize', continuation, {
    shouldContinue: gridPush.shouldContinue,
    retryIfUnmeasurable: true,
    // Why only this caller: a restored floating workspace is display:none until the
    // user opens it, so dropping the grid push strands the PTY at the replay grid.
    deferIfHidden: true
  })
  session.pendingReattachFit = fit
  try {
    // Why: reattach resize is fire-and-forget, so the continuation itself requests the
    // applied-grid verification — it is the only point reached by both the immediate
    // and the deferred-until-revealed path.
    await fit.completion
  } finally {
    if (session.pendingReattachFit === fit) {
      session.pendingReattachFit = null
    }
  }
}

/** The visible destination rows, which a fresh shell's start must cover even when history uses a shorter grid. */
export function readColdRestoreDestinationRows(pane: ManagedPane): number {
  const rows = pane.terminal.rows
  try {
    const proposedRows = pane.fitAddon.proposeDimensions()?.rows
    if (proposedRows !== undefined && Number.isFinite(proposedRows)) {
      return Math.max(rows, proposedRows)
    }
  } catch {
    // keep the current grid when the pane cannot be measured
  }
  return rows
}

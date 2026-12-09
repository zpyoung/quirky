import { redactPtyIdForDiagnostics } from '../../../../shared/pty-delivery-diagnostics'
import { isTerminalModelQueryAuthorityEnabled } from '../../../runtime/terminal-model-query-authority'
import {
  isHiddenPtyTailReplayEnabled,
  isRendererRetainingGraphics,
  markHiddenRendererPty,
  recordHiddenRendererPtyDataDrop,
  releaseWithheldHiddenDropMarker,
  shouldDropHiddenRendererPtyData,
  unmarkHiddenRendererPty,
  type HiddenPtyReveal
} from '../../pty-hidden-delivery-gate'
import { closeStartupQueryAuthorityForPty } from '../provider/registry'
import type { PtyIpcSession } from '../session'
import { mainDeliveryBreadcrumbs } from './debug'
import { makeDroppedOutputPayload, toDroppedOutputSentinel } from './pending'
import { sendModelRestoreNeededMarker } from './payload'
import { sealHiddenPtyTail } from './pty-hidden-delivery-tail'
import { invalidatePendingPtyDrainPolicy } from './visibility-state'

function transitionHiddenRendererPtyDeliveryState(
  session: PtyIpcSession,
  id: string,
  hidden: boolean,
  retainTail?: boolean,
  retainGraphics?: boolean
): HiddenPtyReveal & { droppable: boolean; policyChanged: boolean } {
  const settings = session.getSettings?.()
  const wasDroppable = shouldDropHiddenRendererPtyData(id, settings)
  let unmarked: HiddenPtyReveal = { droppedWhileHidden: false }
  if (hidden) {
    markHiddenRendererPty(id, retainTail, retainGraphics)
  } else {
    unmarked = unmarkHiddenRendererPty(id)
  }
  const droppable = shouldDropHiddenRendererPtyData(id, settings)
  return { droppable, ...unmarked, policyChanged: wasDroppable !== droppable }
}

export function transitionSpawnHiddenRendererPtyDeliveryState(
  session: PtyIpcSession,
  id: string,
  hidden: boolean
): void {
  invalidateHiddenRendererPtyTail(session, id)
  const transition = transitionHiddenRendererPtyDeliveryState(session, id, hidden)
  if (transition.policyChanged) {
    invalidatePendingPtyDrainPolicy(id)
  }
}

export function invalidateHiddenRendererPtyTail(
  session: PtyIpcSession,
  id: string,
  markerSeq?: number
): void {
  const episode = releaseWithheldHiddenDropMarker(id)
  if (episode !== undefined) {
    sendModelRestoreNeededMarker(
      session,
      id,
      'hidden-drop',
      markerSeq ?? session.runtime?.getPtyOutputSequence(id),
      episode
    )
  }
}

export type HiddenRendererPtyClaim = {
  id: string
  hidden: boolean
  retainTail?: boolean
  retainGraphics?: boolean
}

export function updateHiddenRendererPtyClaim(
  session: PtyIpcSession,
  { id, hidden, retainTail, retainGraphics }: HiddenRendererPtyClaim
): void {
  if (typeof id !== 'string' || !id) {
    return
  }
  const isHidden = hidden === true
  const wasRetainingGraphics = isRendererRetainingGraphics(id)
  const caller = isHidden ? 'gate-mark' : 'gate-unmark'
  mainDeliveryBreadcrumbs.record(caller, { id: redactPtyIdForDiagnostics(id) })
  if (isHidden && (retainTail !== true || retainGraphics === true)) {
    invalidateHiddenRendererPtyTail(session, id)
  }
  const transition = transitionHiddenRendererPtyDeliveryState(
    session,
    id,
    isHidden,
    retainTail === true,
    retainGraphics === true
  )
  if (isHidden) {
    closeStartupQueryAuthorityForPty(id)
    // Queued bytes can retire despite ACK starvation, but never become part of a tail.
    const pending = session.pendingData.get(id)
    if (pending && transition.droppable && !pending.deliverWhileHidden) {
      session.pendingData.delete(id)
      if (wasRetainingGraphics) {
        // main did not own replies when it accepted these bytes
        const sentinel = pending.droppedOutput === true ? pending : toDroppedOutputSentinel(pending)
        if (makeDroppedOutputPayload(id, sentinel).data) {
          session.setPendingPtyData(id, { ...sentinel, deliverWhileHidden: true })
          session.schedulePendingDataFlush(0)
        }
      }
      session.updateProducerFlowControl(id)
      session.pendingOverflowMarkedPtys.delete(id)
      const drop = recordHiddenRendererPtyDataDrop(id, pending.data.length)
      if (drop.shouldEmitRestoreMarker) {
        sendModelRestoreNeededMarker(
          session,
          id,
          'hidden-drop',
          session.runtime?.getPtyOutputSequence(id),
          drop.hiddenDropEpisode
        )
      }
    }
  }
  if (transition.policyChanged) {
    invalidatePendingPtyDrainPolicy(id)
  }
  session.syncPtyBackgroundedDelivery(id, caller)
  if (!isHidden && transition.droppedWhileHidden) {
    const markerSeq = session.runtime?.getPtyOutputSequence(id)
    const settings = transition.hiddenTail ? session.getSettings?.() : undefined
    const tail =
      transition.hiddenTail &&
      isHiddenPtyTailReplayEnabled(settings) &&
      isTerminalModelQueryAuthorityEnabled(settings)
        ? sealHiddenPtyTail(id, transition.hiddenTail, markerSeq)
        : undefined
    sendModelRestoreNeededMarker(
      session,
      id,
      'unhide',
      markerSeq,
      transition.hiddenDropEpisode,
      tail
    )
  }
}

import { useCallback, useRef, useState } from 'react'
import type { PtyFencedTerminationRequest } from '../../../../shared/pty-fenced-termination'
import type { ResourcePtyRow } from './resource-pty-view-model'
import type { DaemonSession } from './resource-usage-merge-types'
import type { useResourceSessionInventory } from './use-resource-session-inventory'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'

export function ptyTerminationReason(reason: string): string {
  switch (reason) {
    case 'claimed':
      return translate(
        'resourceManager.pty.claimed',
        'An agent now owns this terminal. Refresh before trying again.'
      )
    case 'attached':
      return translate(
        'resourceManager.pty.attached',
        'A client is now attached to this terminal. Refresh before trying again.'
      )
    case 'stale':
      return translate(
        'resourceManager.pty.endStale',
        'This terminal changed or ended since it was listed. Refresh before trying again.'
      )
    case 'ambiguous':
      return translate(
        'resourceManager.pty.endAmbiguous',
        'End is unavailable for this terminal. More than one terminal host reports its ID, so Quirky cannot tell which one owns it. Close it from its tab or on its host.'
      )
    case 'unsupported':
      return translate(
        'resourceManager.pty.endUnsupported',
        'End is unavailable for this terminal. Its host does not support the required safety checks. Close it from its tab or on its host.'
      )
    default:
      return translate(
        'resourceManager.pty.unverifiableEnd',
        'Unverifiable: the host could not confirm the result. The terminal may still be running.'
      )
  }
}

export type ResourcePtyTerminationPlan =
  | { request: PtyFencedTerminationRequest }
  | { refusal: 'stale' | 'ambiguous' | 'unsupported' }

/**
 * Decides whether the exact-identity fenced stop may be asked for this session. Only a current,
 * unambiguous, fence-capable row qualifies; every other case refuses with its own reason rather
 * than falling back to an unchecked kill. `inventory` is the list the row was observed in.
 */
export function planResourcePtyTermination(
  session: DaemonSession | undefined,
  safety: Pick<PtyFencedTerminationRequest, 'requireNoAgentOwner' | 'requireUnattached'>,
  inventory: readonly DaemonSession[] = session ? [session] : []
): ResourcePtyTerminationPlan {
  if (!session || session.exiting) {
    return { refusal: 'stale' }
  }
  if (
    session.ownerAmbiguous === true ||
    session.routed === false ||
    inventory.filter((row) => row.id === session.id).length > 1
  ) {
    return { refusal: 'ambiguous' }
  }
  if (!session.incarnationId || !session.fencedTermination) {
    return { refusal: 'unsupported' }
  }
  return { request: { id: session.id, expectedIncarnationId: session.incarnationId, ...safety } }
}

export async function endResourcePty(plan: ResourcePtyTerminationPlan): Promise<string | null> {
  if ('refusal' in plan) {
    return ptyTerminationReason(plan.refusal)
  }
  if (typeof window.api.pty.killFenced !== 'function') {
    return ptyTerminationReason('unsupported')
  }
  try {
    const result = await window.api.pty.killFenced(plan.request)
    return result.outcome === 'refused' && result.reason !== 'replaced'
      ? ptyTerminationReason(result.reason)
      : null
  } catch {
    return ptyTerminationReason('unverifiable')
  }
}

export function useResourcePtyActions(inventory: ReturnType<typeof useResourceSessionInventory>) {
  const [confirmation, setConfirmation] = useState<{
    request: PtyFencedTerminationRequest
    identity: string
    label: string
    location: string | null
    foregroundProcess: string | null
  } | null>(null)
  const [ending, setEnding] = useState<ReadonlySet<string>>(new Set())
  const endingRef = useRef(new Set<string>())
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map())
  const mounted = useMountedRef()
  const { removeSession, invalidate } = inventory
  const confirm = useCallback((row: ResourcePtyRow): void => {
    const plan = planResourcePtyTermination(row.session, {
      requireNoAgentOwner: row.session.agentOwnership === 'absent',
      requireUnattached: row.binding === 'unbound'
    })
    if (!('request' in plan) || endingRef.current.has(row.identity)) {
      return
    }
    const { request } = plan
    setConfirmation({
      identity: row.identity,
      label: row.label,
      location: [row.project, row.workspace].filter(Boolean).join(' / ') || row.session.cwd || null,
      foregroundProcess: row.session.foregroundProcess ?? null,
      request
    })
  }, [])
  const endConfirmed = useCallback(async (): Promise<void> => {
    if (!confirmation || endingRef.current.has(confirmation.identity)) {
      return
    }
    const target = confirmation
    endingRef.current.add(target.identity)
    setEnding(new Set(endingRef.current))
    setErrors((previous) => {
      const next = new Map(previous)
      next.delete(target.identity)
      return next
    })
    try {
      const error = await endResourcePty({ request: target.request })
      if (error === null) {
        removeSession(target.request.id, target.request.expectedIncarnationId)
      } else if (mounted.current) {
        setErrors((previous) => new Map(previous).set(target.identity, error))
      }
    } finally {
      endingRef.current.delete(target.identity)
      if (mounted.current) {
        setEnding(new Set(endingRef.current))
        setConfirmation(null)
      }
      invalidate()
    }
  }, [confirmation, invalidate, mounted, removeSession])
  return { confirmation, setConfirmation, ending, errors, confirm, endConfirmed }
}

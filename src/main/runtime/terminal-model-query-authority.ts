/**
 * Phase 5 of the terminal model/view architecture: main-side terminal query
 * authority.
 *
 * The delivery decision is the reply decision: main answers a query iff the
 * hidden-delivery gate dropped the chunk that carried it. This module owns
 * the responder kill-switch predicate.
 */
import type { GlobalSettings } from '../../shared/global-settings-types'
import {
  isHiddenPtyDeliveryGateEnabled,
  shouldDropHiddenRendererPtyData
} from '../ipc/pty-hidden-delivery-gate'

export type TerminalModelQueryAuthoritySettings = Pick<
  GlobalSettings,
  'terminalMainSideEffectAuthority' | 'terminalHiddenDeliveryGate' | 'terminalModelQueryAuthority'
>

/** Responder kill switch: requires BOTH Phase-4 gate switches (no marks/drops
 *  exist without them) plus the Phase-5-specific independent off switch. */
export function isTerminalModelQueryAuthorityEnabled(
  settings: TerminalModelQueryAuthoritySettings | null | undefined
): boolean {
  return isHiddenPtyDeliveryGateEnabled(settings) && settings?.terminalModelQueryAuthority !== false
}

/** Per-chunk reply-ownership predicate, evaluated once at ingestion in
 *  QuirkyRuntimeService.onPtyData — the same module state and tick as the
 *  hidden-gate drop sites, so "chunk dropped" and "main answers" cannot
 *  diverge for live chunks. Remote view subscribers (mobile/web/remote
 *  desktop xterms on the multiplexed stream) keep view authority, so main
 *  yields while one is attached. */
export function shouldModelAnswerHiddenPtyQueries(opts: {
  ptyId: string
  settings: TerminalModelQueryAuthoritySettings | null | undefined
  hasRemoteViewSubscriber: boolean
}): boolean {
  return (
    isTerminalModelQueryAuthorityEnabled(opts.settings) &&
    !opts.hasRemoteViewSubscriber &&
    shouldDropHiddenRendererPtyData(opts.ptyId, opts.settings)
  )
}

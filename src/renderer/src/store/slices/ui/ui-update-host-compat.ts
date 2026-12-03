import { useEffect, useState } from 'react'
import {
  WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY,
  WORKTREE_TAGS_RUNTIME_CAPABILITY
} from '../../../../../shared/worktree-runtime-capabilities'
import { omitUiFieldsUnsupportedByOlderHost } from '../../../../../shared/workspace-view/workspace-view-ui'
import {
  readCachedRuntimeEnvironmentCapability,
  runtimeEnvironmentSupportsCapability
} from '../../../runtime/runtime-rpc-client'
import { isPairedWebClientWindow } from '@/lib/desktop-window-chrome'

type UiUpdate = Parameters<typeof window.api.ui.set>[0]
type UiSend = (update: UiUpdate) => Promise<void>

/**
 * The `ui.set` payload the host this window writes to can accept. A desktop window writes to its own
 * main, which supports everything; only a paired web client writes to a host that may predate tags or
 * the saved-view activity filters, and that host's strict schema rejects the whole call over one
 * unknown key.
 */
async function uiUpdateForPairedHost(update: UiUpdate): Promise<UiUpdate> {
  const { requireActiveEnvironmentOrNull } =
    await import('../../../web/preload-api/web-runtime-session')
  const environment = requireActiveEnvironmentOrNull()
  if (!environment) {
    return update
  }
  const [supportsTags, supportsViewActivityFilters] = await Promise.all(
    [WORKTREE_TAGS_RUNTIME_CAPABILITY, WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY].map(
      (capability) =>
        runtimeEnvironmentSupportsCapability(environment.id, capability).catch(() => false)
    )
  )
  return omitUiFieldsUnsupportedByOlderHost(update, supportsTags, supportsViewActivityFilters)
}

function probeHostSupportsViewActivityFilters(environmentId: string): Promise<boolean> {
  const cached = readCachedRuntimeEnvironmentCapability(
    environmentId,
    WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY
  )
  if (cached !== null) {
    return Promise.resolve(cached)
  }
  // matches the save-time probe: an unanswered probe would let edits look savable that get dropped
  return runtimeEnvironmentSupportsCapability(
    environmentId,
    WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY
  ).catch(() => false)
}

/**
 * Whether the host this window saves views to stores a view's activity filters. True for a desktop
 * window, and for a paired web client until the active environment's probe answers; a failed probe
 * counts as unsupported, as it does when saving. The answer belongs to the environment it was probed
 * for, so switching or pairing an environment re-probes and shows true meanwhile instead of the
 * previous host's answer.
 */
export function useHostSupportsViewActivityFilters(): boolean {
  const paired = isPairedWebClientWindow()
  const [environmentId, setEnvironmentId] = useState<string | null>(null)
  const [answer, setAnswer] = useState<{ environmentId: string; supported: boolean } | null>(null)

  useEffect(() => {
    if (!paired) {
      return
    }
    let cancelled = false
    let unsubscribe: (() => void) | null = null
    void import('../../../web/preload-api/web-runtime-session').then(
      ({ requireActiveEnvironmentOrNull, subscribeWebRuntimeStatus }) => {
        if (cancelled) {
          return
        }
        const syncEnvironment = (): void => {
          setEnvironmentId(requireActiveEnvironmentOrNull()?.id ?? null)
        }
        syncEnvironment()
        unsubscribe = subscribeWebRuntimeStatus(syncEnvironment)
      }
    )
    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [paired])

  useEffect(() => {
    if (!paired || environmentId === null) {
      return
    }
    let cancelled = false
    void probeHostSupportsViewActivityFilters(environmentId).then((supported) => {
      if (!cancelled) {
        setAnswer({ environmentId, supported })
      }
    })
    return () => {
      cancelled = true
    }
  }, [paired, environmentId])

  return !paired || answer?.environmentId !== environmentId || answer.supported
}

/**
 * Sends a `ui.set`, trimmed for the paired host when this window is a web client. A desktop window
 * sends at once, so its writes keep their order.
 */
export function sendUiUpdateToActiveHost(send: UiSend, update: UiUpdate): Promise<void> {
  if (!isPairedWebClientWindow()) {
    return send(update)
  }
  return uiUpdateForPairedHost(update).then((compatible) =>
    Object.keys(compatible).length > 0 ? send(compatible) : undefined
  )
}

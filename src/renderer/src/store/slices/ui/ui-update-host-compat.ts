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

async function pairedHostSupportsViewActivityFilters(): Promise<boolean> {
  const { requireActiveEnvironmentOrNull } =
    await import('../../../web/preload-api/web-runtime-session')
  const environment = requireActiveEnvironmentOrNull()
  if (!environment) {
    return true
  }
  const cached = readCachedRuntimeEnvironmentCapability(
    environment.id,
    WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY
  )
  if (cached !== null) {
    return cached
  }
  // a failed probe says nothing about the host, so the saved-view controls stay enabled
  return runtimeEnvironmentSupportsCapability(
    environment.id,
    WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY
  ).catch(() => true)
}

/**
 * Whether the host this window saves views to stores a view's activity filters. True for a desktop
 * window and until a paired host's probe says otherwise. It re-renders on the first answer only,
 * because the capability cache has no subscription.
 */
export function useHostSupportsViewActivityFilters(): boolean {
  const paired = isPairedWebClientWindow()
  const [supported, setSupported] = useState(true)
  useEffect(() => {
    if (!paired) {
      return
    }
    let cancelled = false
    void pairedHostSupportsViewActivityFilters().then((answer) => {
      if (!cancelled) {
        setSupported(answer)
      }
    })
    return () => {
      cancelled = true
    }
  }, [paired])
  return !paired || supported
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

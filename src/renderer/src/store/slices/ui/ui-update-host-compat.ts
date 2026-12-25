import { useEffect, useState } from 'react'
import {
  UI_NOTIFICATIONS_MUTE_RUNTIME_CAPABILITY,
  WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY,
  WORKSPACE_VIEW_SECTIONS_RUNTIME_CAPABILITY,
  WORKTREE_TAGS_RUNTIME_CAPABILITY
} from '../../../../../shared/worktree-runtime-capabilities'
import { omitUiFieldsUnsupportedByOlderHost } from '../../../../../shared/workspace-view/workspace-view-ui'
import { BOTS_CAPABILITY } from '../../../../../shared/bots/bot-capability'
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
  const [
    supportsTags,
    supportsViewActivityFilters,
    supportsNotificationsMute,
    supportsBots,
    supportsViewSections
  ] = await Promise.all([
    runtimeEnvironmentSupportsCapability(environment.id, WORKTREE_TAGS_RUNTIME_CAPABILITY).catch(
      () => false
    ),
    probeConfirmedHostCapability(
      environment.id,
      WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY
    ),
    'notificationsMutedByWorktree' in update
      ? runtimeEnvironmentSupportsCapability(
          environment.id,
          UI_NOTIFICATIONS_MUTE_RUNTIME_CAPABILITY
        ).catch(() => false)
      : Promise.resolve(true),
    update.rightSidebarTab === 'bots'
      ? runtimeEnvironmentSupportsCapability(environment.id, BOTS_CAPABILITY).catch(() => false)
      : Promise.resolve(true),
    'workspaceViewSections' in update
      ? probeConfirmedHostCapability(environment.id, WORKSPACE_VIEW_SECTIONS_RUNTIME_CAPABILITY)
      : Promise.resolve(true)
  ])
  const trimmed = omitUiFieldsUnsupportedByOlderHost(
    update,
    supportsTags,
    supportsViewActivityFilters,
    supportsNotificationsMute,
    supportsViewSections
  )
  // a host without bots rejects the whole write over an unknown tab
  return supportsBots ? trimmed : { ...trimmed, rightSidebarTab: 'avatar' }
}

/** The last answer each paired host gave, so a transient probe failure keeps that answer. */
const confirmedCapabilityAnswers = new Map<string, boolean>()

function probeConfirmedHostCapability(environmentId: string, capability: string): Promise<boolean> {
  const answerKey = `${capability}|${environmentId}`
  const cached = readCachedRuntimeEnvironmentCapability(environmentId, capability)
  // a cached "no" goes back to the probe, which refreshes it so an in-place host upgrade is seen
  if (cached === true) {
    confirmedCapabilityAnswers.set(answerKey, true)
    return Promise.resolve(true)
  }
  return runtimeEnvironmentSupportsCapability(environmentId, capability).then(
    (supported) => {
      confirmedCapabilityAnswers.set(answerKey, supported)
      return supported
    },
    // the controls and the save share this answer, so an edit the menu allowed is never trimmed
    () => confirmedCapabilityAnswers.get(answerKey) ?? false
  )
}

/** Whether the host this window saves views to stores a view's activity filters. */
export function useHostSupportsViewActivityFilters(): boolean {
  return useUiHostCapability(WORKSPACE_VIEW_ACTIVITY_FILTERS_RUNTIME_CAPABILITY)
}

/** Whether the host this window saves views to stores which of them All lists as sections. */
export function useHostSupportsViewSections(): boolean {
  return useUiHostCapability(WORKSPACE_VIEW_SECTIONS_RUNTIME_CAPABILITY)
}

/**
 * Whether the host this window writes UI state to has a capability. True for a desktop window, and
 * for a paired web client until the active environment's probe answers. A failed probe keeps that
 * host's last confirmed answer, or counts as unsupported if there is none, exactly as the save path
 * decides. The answer belongs to the environment it was probed for, so switching or pairing an
 * environment re-probes and shows true meanwhile instead of the previous host's answer.
 */
function useUiHostCapability(capability: string): boolean {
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
    void probeConfirmedHostCapability(environmentId, capability).then((supported) => {
      if (!cancelled) {
        setAnswer({ environmentId, supported })
      }
    })
    return () => {
      cancelled = true
    }
  }, [capability, paired, environmentId])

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

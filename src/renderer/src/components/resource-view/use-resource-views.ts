import { useCallback, useEffect, useMemo, useState } from 'react'
import { useWindowStreamVisible } from '@/hooks/use-window-stream-visibility'
import { ensureLocalRuntimeCapabilities } from '@/runtime/local-runtime-capabilities'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { PLUGIN_RESOURCE_VIEWS_CAPABILITY } from '../../../../shared/host-runtime-capabilities'
import {
  followHost,
  listResourceViews,
  openLatestResourceView,
  openResourceView,
  type ResourceViewPlace,
  type ResourceViewPort
} from '../../../../shared/plugins/resource-view-client'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

export function resourceViewPort(target: RuntimeClientTarget): ResourceViewPort {
  return {
    capabilities: async () => {
      if (target.kind === 'local') {
        const known = await ensureLocalRuntimeCapabilities()
        if (!known) {
          throw new Error('This app did not say what it supports.')
        }
        return known
      }
      return (await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        PLUGIN_RESOURCE_VIEWS_CAPABILITY
      ))
        ? [PLUGIN_RESOURCE_VIEWS_CAPABILITY]
        : []
    },
    list: (params) => callRuntimeRpc(target, 'plugins.resourceViews.list', params),
    open: (params) => callRuntimeRpc(target, 'plugins.resourceViews.open', params),
    decide: (params) => callRuntimeRpc(target, 'plugins.resourceViews.decide', params),
    change: (params) => callRuntimeRpc(target, 'plugins.resourceViews.change', params)
  }
}

/** Keeps the newest answer while the window is visible. `ask` must keep its identity. */
function useHostAnswer<Answer>(ask: () => Promise<Answer>): {
  answer: Answer | null
  refresh: () => void
} {
  const isVisible = useWindowStreamVisible()
  const [refreshes, setRefreshes] = useState(0)
  const [held, setHeld] = useState<{ ask: () => Promise<Answer>; answer: Answer } | null>(null)
  useEffect(
    () => (isVisible ? followHost(ask, (answer) => setHeld({ ask, answer })) : undefined),
    [ask, isVisible, refreshes]
  )
  const refresh = useCallback(() => setRefreshes((count) => count + 1), [])
  return { answer: held?.ask === ask ? held.answer : null, refresh }
}

export function useResourceViewList(target: RuntimeClientTarget, workspace: string) {
  const ask = useCallback(
    () => listResourceViews(resourceViewPort(target), { workspace }),
    [target, workspace]
  )
  return useHostAnswer(ask)
}

export type ShownResourceView = {
  target: RuntimeClientTarget
  place: ResourceViewPlace
  viewId: string
  /** `latest` is the proposal while one waits, and the saved view afterwards. */
  shows: 'proposal' | 'saved' | 'latest'
}

export function useResourceView({ target, place, viewId, shows }: ShownResourceView) {
  const placeKey = JSON.stringify(place)
  const stablePlace = useMemo<ResourceViewPlace>(() => JSON.parse(placeKey), [placeKey])
  const ask = useCallback(() => {
    const port = resourceViewPort(target)
    return shows === 'latest'
      ? openLatestResourceView(port, stablePlace, viewId)
      : openResourceView(port, stablePlace, { viewId, proposal: shows === 'proposal' })
  }, [target, stablePlace, viewId, shows])
  return useHostAnswer(ask)
}

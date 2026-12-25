import { useEffect, useRef, useState } from 'react'
import { PLUGIN_LIVE_RESOURCES_CAPABILITY } from '../../../shared/host-runtime-capabilities'
import {
  PairedResourceFollower,
  type PairedResourcePort,
  type PairedResourceState,
  type PairedResourceTarget
} from '../../../shared/plugins/paired-resource-follower'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentsRetired
} from './runtime-environment-revision'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'
import { subscribeRuntimeRpc } from './runtime-rpc-subscribe'

function environmentPort(environmentId: string): PairedResourcePort {
  const target = { kind: 'environment', environmentId } as const
  // A re-pair may put another machine behind this ID. What belongs to the old one stays with it.
  const options = {
    expectedEnvironmentPairingRevision: getRuntimeEnvironmentRevision(environmentId)
  }
  return {
    capabilities: async () =>
      (await runtimeEnvironmentSupportsCapability(environmentId, PLUGIN_LIVE_RESOURCES_CAPABILITY))
        ? [PLUGIN_LIVE_RESOURCES_CAPABILITY]
        : [],
    subscribe: (request, handlers) =>
      subscribeRuntimeRpc(target, 'plugins.liveResources.subscribe', request, handlers),
    acknowledge: (params) =>
      callRuntimeRpc(target, 'plugins.liveResources.acknowledge', params, options),
    release: (params) => callRuntimeRpc(target, 'plugins.liveResources.release', params, options)
  }
}

/**
 * Follows `target`, which must keep its identity, on a paired host while `active`. Another host or
 * target starts over with nothing, so one host's data never shows under another's name.
 */
export function usePairedLiveResource(
  environmentId: string,
  target: PairedResourceTarget | null,
  active: boolean
): PairedResourceState | null {
  const [followed, setFollowed] = useState<{
    environmentId: string
    target: PairedResourceTarget
    state: PairedResourceState
  } | null>(null)
  const [retirements, setRetirements] = useState(0)
  const follower = useRef<PairedResourceFollower | null>(null)

  useEffect(
    () =>
      onRuntimeEnvironmentsRetired((ids) => {
        if (ids.includes(environmentId)) {
          setRetirements((count) => count + 1)
        }
      }),
    [environmentId]
  )
  useEffect(() => {
    if (!target) {
      return
    }
    const started = new PairedResourceFollower(environmentPort(environmentId), target, (state) =>
      setFollowed({ environmentId, target, state })
    )
    follower.current = started
    return () => {
      follower.current = null
      started.release()
      setFollowed(null)
    }
  }, [environmentId, target, retirements])
  useEffect(() => {
    if (active) {
      follower.current?.resume()
    } else {
      follower.current?.pause()
    }
  }, [active, environmentId, target, retirements])

  if (!followed || followed.environmentId !== environmentId || followed.target !== target) {
    return null
  }
  const { state } = followed
  return active || state.status !== 'live' ? state : { ...state, status: 'connecting' }
}

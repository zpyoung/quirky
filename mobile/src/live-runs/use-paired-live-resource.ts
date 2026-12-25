import { useEffect, useRef, useState } from 'react'
import {
  PairedResourceFollower,
  type PairedResourceState,
  type PairedResourceTarget
} from '../../../src/shared/plugins/paired-resource-follower'
import type { RpcClient } from '../transport/rpc-client'
import { mobilePairedResourcePort } from './mobile-paired-resource-port'

/**
 * Follows `target`, which must keep its identity, while `active`. Another client or target starts
 * over with nothing, so one host's data never shows under another's name.
 */
export function usePairedLiveResource(
  client: RpcClient | null,
  target: PairedResourceTarget | null,
  active: boolean
): PairedResourceState | null {
  const [followed, setFollowed] = useState<{
    client: RpcClient
    target: PairedResourceTarget
    state: PairedResourceState
  } | null>(null)
  const follower = useRef<PairedResourceFollower | null>(null)

  useEffect(() => {
    if (!client || !target) {
      return
    }
    const started = new PairedResourceFollower(mobilePairedResourcePort(client), target, (state) =>
      setFollowed({ client, target, state })
    )
    follower.current = started
    return () => {
      follower.current = null
      started.release()
      setFollowed(null)
    }
  }, [client, target])
  useEffect(() => {
    if (active) {
      follower.current?.resume()
    } else {
      follower.current?.pause()
    }
  }, [active, client, target])

  if (!followed || followed.client !== client || followed.target !== target) {
    return null
  }
  const { state } = followed
  return active || state.status !== 'live' ? state : { ...state, status: 'connecting' }
}

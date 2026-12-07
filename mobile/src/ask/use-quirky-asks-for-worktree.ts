import { useMemo, useSyncExternalStore } from 'react'
import { ASK_REGISTRY_RUNTIME_CAPABILITY } from '../../../src/shared/fork-ask-question-tool/ask-question-capability'
import type { RpcClient } from '../transport/rpc-client'
import {
  currentLiveAsksForWorktree,
  EMPTY_ASK_REGISTRY_STATE,
  settledAsksForWorktree,
  type AskRegistryState,
  type MobileAsk
} from './ask-registry-state'
import { hostAskStreamFor, type HostAskStream } from './host-ask-stream'

const NO_ASKS: MobileAsk[] = []

const INERT_STREAM: HostAskStream = {
  getState: () => EMPTY_ASK_REGISTRY_STATE,
  isSupported: () => false,
  subscribe: () => () => {}
}

export type QuirkyAsksForWorktree = {
  liveAsks: MobileAsk[]
  settledAsks: MobileAsk[]
}

/**
 * The host's ask registry as this phone sees it, or null when the host doesn't advertise the
 * registry or refused the stream. No stream is opened for a host without the registry.
 */
export function useHostAskRegistry(args: {
  client: RpcClient | null
  hostCapabilities: readonly string[]
}): AskRegistryState | null {
  const { client, hostCapabilities } = args
  const hostHasAskRegistry = hostCapabilities.includes(ASK_REGISTRY_RUNTIME_CAPABILITY)
  const stream = useMemo(
    () => (client && hostHasAskRegistry ? hostAskStreamFor(client) : INERT_STREAM),
    [client, hostHasAskRegistry]
  )
  const state = useSyncExternalStore(stream.subscribe, stream.getState)
  return stream.isSupported() ? state : null
}

/**
 * The asks agents raised in this workspace's terminals. Empty, and no stream opened, unless the
 * host advertises the ask registry, so an older desktop shows nothing.
 */
export function useQuirkyAsksForWorktree(args: {
  client: RpcClient | null
  hostCapabilities: readonly string[]
  worktreeId: string
}): QuirkyAsksForWorktree {
  const { worktreeId } = args
  const state = useHostAskRegistry(args)
  return useMemo(() => {
    if (state === null) {
      return { liveAsks: NO_ASKS, settledAsks: NO_ASKS }
    }
    return {
      liveAsks: currentLiveAsksForWorktree(state, worktreeId),
      settledAsks: settledAsksForWorktree(state, worktreeId)
    }
  }, [state, worktreeId])
}

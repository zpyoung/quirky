import { useSyncExternalStore } from 'react'
import { BOTS_CAPABILITY } from '../../../src/shared/bots/bot-capability'

let botHosts: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function recordBotsCapability(hostId: string, capabilities: readonly string[]): void {
  const serves = capabilities.includes(BOTS_CAPABILITY)
  if (botHosts.has(hostId) === serves) {
    return
  }
  const next = new Set(botHosts)
  if (serves) {
    next.add(hostId)
  } else {
    next.delete(hostId)
  }
  botHosts = next
  for (const listener of listeners) {
    listener()
  }
}

export function useBotsHostId(pairedHostIds: readonly string[]): string | null {
  const current = useSyncExternalStore(subscribe, () => botHosts)
  return pairedHostIds.find((hostId) => current.has(hostId)) ?? null
}

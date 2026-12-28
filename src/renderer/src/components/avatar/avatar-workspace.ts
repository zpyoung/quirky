import { useEffect, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { floatingWorkspaceUnavailableReason } from '@/lib/floating-workspace-availability'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import {
  ensureLocalRuntimeCapabilities,
  readLocalRuntimeCapabilityObservation,
  subscribeLocalRuntimeCapabilityObservation
} from '@/runtime/local-runtime-capabilities'

let focusGeneration = 0
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function snapshot(): number {
  return focusGeneration
}

/** Eligibility follows the local capability and setting, never the health of its conversation. */
export function useAvatarWorkspaceEnabled(): boolean {
  const enabled = useAppStore((state) => state.settings?.avatar?.enabled === true)
  const observation = useSyncExternalStore(
    subscribeLocalRuntimeCapabilityObservation,
    readLocalRuntimeCapabilityObservation,
    readLocalRuntimeCapabilityObservation
  )
  useEffect(() => {
    if (floatingWorkspaceUnavailableReason() === null) {
      void ensureLocalRuntimeCapabilities()
    }
  }, [])
  return (
    enabled &&
    observation.state === 'known' &&
    observation.capabilities.includes(AVATAR_RUNTIME_CAPABILITY) &&
    floatingWorkspaceUnavailableReason() === null
  )
}

/** Records intent even before the surface mounts. Opening the panel belongs to the shell route. */
export function requestAvatarWorkspaceFocus(): void {
  focusGeneration += 1
  for (const listener of listeners) {
    listener()
  }
}

/** The surface consumes each generation once; ordinary panel toggles never change it. */
export function useAvatarWorkspaceFocusRequest(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

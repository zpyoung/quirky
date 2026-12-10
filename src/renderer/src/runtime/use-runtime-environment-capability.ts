import { useEffect, useState } from 'react'
import type { RuntimeCapability } from '../../../shared/protocol-version'
import {
  readCachedRuntimeEnvironmentCapability,
  runtimeEnvironmentSupportsCapability
} from './runtime-rpc-client'

/** Whether a paired server publishes `capability`; false until its status answers, and for no server (null). */
export function useRuntimeEnvironmentCapability(
  environmentId: string | null,
  capability: RuntimeCapability
): boolean {
  const [probed, setProbed] = useState<{ environmentId: string; supported: boolean } | null>(null)
  useEffect(() => {
    if (!environmentId) {
      return
    }
    let cancelled = false
    void runtimeEnvironmentSupportsCapability(environmentId, capability)
      .catch(() => false)
      .then((supported) => {
        if (!cancelled) {
          setProbed({ environmentId, supported })
        }
      })
    return () => {
      cancelled = true
    }
  }, [environmentId, capability])
  if (!environmentId) {
    return false
  }
  if (probed?.environmentId === environmentId) {
    return probed.supported
  }
  return readCachedRuntimeEnvironmentCapability(environmentId, capability) === true
}

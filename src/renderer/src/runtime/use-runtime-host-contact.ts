import { useEffect, useState } from 'react'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { subscribeRuntimeHostContactRegained } from './runtime-host-contact-regained'

/** A number that changes each time this client regains contact with a paired host. */
export function useRuntimeHostContact(target: RuntimeClientTarget | null): number {
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const [contact, setContact] = useState(0)
  useEffect(() => {
    if (environmentId === null) {
      return
    }
    return subscribeRuntimeHostContactRegained(environmentId, () => setContact((n) => n + 1))
  }, [environmentId])
  return contact
}

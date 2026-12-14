import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import {
  MERCURY_CHANGES_CAPABILITY,
  type MercuryChangesListResult
} from '../../../shared/mercury-changes'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../shared/runtime-host-status'
import { useAppStore } from '@/store'
import {
  ensureLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilitiesKnown
} from './local-runtime-capabilities'
import { callRuntimeRpc } from './runtime-rpc-client'

const POLL_MS = 5_000

export type MercuryChanges = {
  /** Whether the host answers `mercuryChanges.*`; null until its capabilities are known. */
  supported: boolean | null
  result: MercuryChangesListResult | null
  error: string | null
  /** Asks the host to retry or restore one proposal, which opens a new approval card. */
  act: (
    method: 'mercuryChanges.retry' | 'mercuryChanges.restore',
    proposalId: string
  ) => Promise<void>
}

function supportsChanges(capabilities: readonly string[] | null | undefined): boolean | null {
  return capabilities ? capabilities.includes(MERCURY_CHANGES_CAPABILITY) : null
}

const localSupport = (): boolean | null => supportsChanges(readLocalRuntimeCapabilitiesOrUnknown())

/** What Mercury proposed on the host `target` names, read while `shown`. A host that predates
 *  Mercury proposals reads as unsupported and shows nothing. */
export function useMercuryChanges(target: RuntimeClientTarget, shown: boolean): MercuryChanges {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const remote = useAppStore((state) =>
    environmentId === null
      ? undefined
      : lastVerifiedRuntimeStatus(state.runtimeStatusByEnvironmentId.get(environmentId))
          ?.capabilities
  )
  const local = useSyncExternalStore(
    subscribeLocalRuntimeCapabilitiesKnown,
    localSupport,
    localSupport
  )
  const supported = environmentId === null ? local : supportsChanges(remote)
  const [result, setResult] = useState<MercuryChangesListResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (environmentId === null && local === null) {
      void ensureLocalRuntimeCapabilities()
    }
  }, [environmentId, local])

  const host = useCallback(
    (): RuntimeClientTarget =>
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
    [environmentId]
  )

  const read = useCallback(async () => {
    try {
      setResult(await callRuntimeRpc<MercuryChangesListResult>(host(), 'mercuryChanges.list', {}))
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [host])

  useEffect(() => {
    if (!shown || supported !== true) {
      return undefined
    }
    void read()
    const timer = setInterval(() => void read(), POLL_MS)
    return () => clearInterval(timer)
  }, [read, shown, supported])

  const act = useCallback(
    async (method: 'mercuryChanges.retry' | 'mercuryChanges.restore', proposalId: string) => {
      try {
        await callRuntimeRpc(host(), method, { proposalId })
        setError(null)
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught))
      } finally {
        await read()
      }
    },
    [host, read]
  )

  return { supported, result, error, act }
}

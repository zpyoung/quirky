import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import {
  MERCURY_SPEND_CAPABILITY,
  type MercurySpendProfileSummary,
  type MercurySpendSummary
} from '../../../shared/mercury-spend'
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

const spendListeners = new Set<() => void>()

/** Tells every mounted spend panel to read again right away (e.g. after switching Avatar's
 *  connection or changing a shared limit). */
export function notifyMercurySpendChanged(): void {
  for (const listener of spendListeners) {
    listener()
  }
}

export type MercurySpend = {
  /** Whether the host meters Mercury and answers `mercurySpend.*`; null until it is known. */
  supported: boolean | null
  summary: MercurySpendSummary | null
  error: string | null
  /** Runs one change on the host, then reads the summary again. */
  change: (method: string, params: object) => Promise<void>
}

function supportsSpend(capabilities: readonly string[] | null | undefined): boolean | null {
  return capabilities ? capabilities.includes(MERCURY_SPEND_CAPABILITY) : null
}

const localSupport = (): boolean | null => supportsSpend(readLocalRuntimeCapabilitiesOrUnknown())

/** What Mercury has reserved and settled against the limits on the host `target` names, read
 *  while `shown`. A host that predates metering reads as unsupported and shows no limits. */
export function useMercurySpend(target: RuntimeClientTarget, shown: boolean): MercurySpend {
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
  const supported = environmentId === null ? local : supportsSpend(remote)
  const [summary, setSummary] = useState<MercurySpendSummary | null>(null)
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
      setSummary(await callRuntimeRpc<MercurySpendSummary>(host(), 'mercurySpend.summary', {}))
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
    const onChanged = (): void => {
      void read()
    }
    spendListeners.add(onChanged)
    const timer = setInterval(() => void read(), POLL_MS)
    return () => {
      spendListeners.delete(onChanged)
      clearInterval(timer)
    }
  }, [read, shown, supported])

  const change = useCallback(
    async (method: string, params: object) => {
      try {
        await callRuntimeRpc(host(), method, params)
        setError(null)
      } finally {
        await read()
        notifyMercurySpendChanged()
      }
    },
    [host, read]
  )

  return { supported, summary, error, change }
}

export function mercurySpendFor(
  summary: MercurySpendSummary | null,
  profileKey: string
): MercurySpendProfileSummary | null {
  return summary?.profiles.find((profile) => profile.profileKey === profileKey) ?? null
}

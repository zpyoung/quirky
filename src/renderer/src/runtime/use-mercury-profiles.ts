import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import {
  MERCURY_PROFILES_CAPABILITY,
  type MercuryProfileStatus,
  type MercuryProfileTarget,
  type MercuryProfilesListResult
} from '../../../shared/mercury-profiles'
import {
  MERCURY_MIGRATION_CAPABILITY,
  type MercuryMigrationStatus
} from '../../../shared/mercury-migration'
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

export type MercuryProfiles = {
  /** Whether the host answers `mercuryProfiles.*`; null until its capabilities are known. */
  supported: boolean | null
  result: MercuryProfilesListResult | null
  /** Whether the host answers `mercuryMigration.*`; null until its capabilities are known. */
  migrationSupported: boolean | null
  migration: MercuryMigrationStatus | null
  error: string | null
  /** Runs one change on the host, then reads every profile and the migration again. */
  change: (method: string, params: object) => Promise<void>
}

function supports(
  capabilities: readonly string[] | null | undefined,
  capability: string
): boolean | null {
  return capabilities ? capabilities.includes(capability) : null
}

/** Whether the host `target` names lists `capability`; null until its capabilities are known. */
export function useHostCapability(target: RuntimeClientTarget, capability: string): boolean | null {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const remote = useAppStore((state) =>
    environmentId === null
      ? undefined
      : lastVerifiedRuntimeStatus(state.runtimeStatusByEnvironmentId.get(environmentId))
          ?.capabilities
  )
  const readLocal = useCallback(
    () => supports(readLocalRuntimeCapabilitiesOrUnknown(), capability),
    [capability]
  )
  const local = useSyncExternalStore(subscribeLocalRuntimeCapabilitiesKnown, readLocal, readLocal)
  useEffect(() => {
    if (environmentId === null && local === null) {
      void ensureLocalRuntimeCapabilities()
    }
  }, [environmentId, local])
  return environmentId === null ? local : supports(remote, capability)
}

/** The Avatar's and each Bot's Mercury profile on the host `target` names, read while `shown`. A
 *  host that predates Mercury profiles reads as unsupported, so its Claude-only settings stay. */
export function useMercuryProfiles(target: RuntimeClientTarget, shown: boolean): MercuryProfiles {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const supported = useHostCapability(target, MERCURY_PROFILES_CAPABILITY)
  const migrationSupported = useHostCapability(target, MERCURY_MIGRATION_CAPABILITY)
  const [result, setResult] = useState<MercuryProfilesListResult | null>(null)
  const [migration, setMigration] = useState<MercuryMigrationStatus | null>(null)
  const [error, setError] = useState<string | null>(null)

  const host = useCallback(
    (): RuntimeClientTarget =>
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
    [environmentId]
  )

  const read = useCallback(async () => {
    try {
      setResult(await callRuntimeRpc<MercuryProfilesListResult>(host(), 'mercuryProfiles.list', {}))
      setMigration(
        migrationSupported === true
          ? await callRuntimeRpc<MercuryMigrationStatus>(host(), 'mercuryMigration.status', {})
          : null
      )
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [host, migrationSupported])

  useEffect(() => {
    if (!shown || supported !== true) {
      return undefined
    }
    void read()
    const timer = setInterval(() => void read(), POLL_MS)
    return () => clearInterval(timer)
  }, [read, shown, supported])

  const change = useCallback(
    async (method: string, params: object) => {
      try {
        await callRuntimeRpc(host(), method, params)
        setError(null)
      } finally {
        await read()
      }
    },
    [host, read]
  )

  return { supported, result, migrationSupported, migration, error, change }
}

export function mercuryProfileFor(
  result: MercuryProfilesListResult | null,
  target: MercuryProfileTarget
): MercuryProfileStatus | null {
  return (
    result?.profiles.find((profile) =>
      target.role === 'bot'
        ? profile.role === 'bot' && profile.botId === target.botId
        : profile.role === 'avatar'
    ) ?? null
  )
}

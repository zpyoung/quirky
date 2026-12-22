import { useCallback, useEffect, useState } from 'react'
import {
  getQuirkydSshDeployment,
  type PublicKnownRuntimeEnvironment
} from '../../../../shared/runtime-environments'
import type { SshTarget } from '../../../../shared/ssh-types'
import type { ManagedQuirkydPreloadApi } from '../../../../preload/api/managed-quirkyd-api'
import { useMountedRef } from '@/hooks/useMountedRef'
import { isWebClientLocation } from '@/lib/web-client-location'

export type ManagedServerCatalog = {
  /** Absent in the web client, which can't reach SSH hosts. */
  api: ManagedQuirkydPreloadApi | undefined
  targets: SshTarget[]
  /** SSH hosts that don't already run a managed server. */
  emptyTargets: SshTarget[]
  loadFailed: boolean
  reload: () => Promise<void>
}

/** The managed-server API, or undefined where it can't work: the web client's fallback API stubs it. */
export function getManagedQuirkydApi(): ManagedQuirkydPreloadApi | undefined {
  return isWebClientLocation() ? undefined : window.api.runtimeEnvironments.managedQuirkyd
}

export function useManagedServerCatalog(
  environments: PublicKnownRuntimeEnvironment[]
): ManagedServerCatalog {
  const api = getManagedQuirkydApi()
  const mountedRef = useMountedRef()
  const [targets, setTargets] = useState<SshTarget[]>([])
  const [loadFailed, setLoadFailed] = useState(false)

  const reload = useCallback(async () => {
    if (!api) {
      return
    }
    const nextTargets = await window.api.ssh.listTargets()
    if (mountedRef.current) {
      setTargets(nextTargets)
      setLoadFailed(false)
    }
  }, [api, mountedRef])

  useEffect(() => {
    void reload().catch(() => mountedRef.current && setLoadFailed(true))
  }, [mountedRef, reload])

  // Why: a host that already runs a managed server can't take another.
  const busyTargetIds = new Set(
    environments.map((environment) => getQuirkydSshDeployment(environment)?.sshTargetId)
  )
  const emptyTargets = targets.filter(
    (target) => !target.quirkydFence && !busyTargetIds.has(target.id)
  )

  return { api, targets, emptyTargets, loadFailed, reload }
}

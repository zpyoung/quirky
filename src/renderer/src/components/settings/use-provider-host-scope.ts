import { useMemo } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import {
  getProviderAccountScope,
  getProviderRateLimitScope,
  type ProviderHostScope
} from './provider-account-scope'

function createEnvironmentNameSelector(environmentId: string | null) {
  let source: AppState['runtimeEnvironments'] | undefined
  let name: string | null = null
  return (state: AppState): string | null => {
    if (!environmentId) {
      return null
    }
    if (state.runtimeEnvironments !== source) {
      source = state.runtimeEnvironments
      name = source.find((environment) => environment.id === environmentId)?.name ?? null
    }
    return name
  }
}

/** The saved server's name, re-derived only when the server catalog changes. */
export function useScopeServerName(target: RuntimeClientTarget): string | null {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const selectServerName = useMemo(
    () => createEnvironmentNameSelector(environmentId),
    [environmentId]
  )
  return useAppStore(selectServerName)
}

export function useProviderAccountScope(
  target: RuntimeClientTarget,
  followsSettingsHost = false
): ProviderHostScope {
  return getProviderAccountScope(target, useScopeServerName(target), followsSettingsHost)
}

export function useProviderRateLimitScope(
  target: RuntimeClientTarget,
  providerLabel: string
): ProviderHostScope {
  return getProviderRateLimitScope(target, useScopeServerName(target), providerLabel)
}

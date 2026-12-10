import { useMemo } from 'react'
import type { AutomationHostTarget } from '../automation-host-client'
import type { AutomationCreateDestinationResolution } from '../automation-create-destination'
import { useAutomationLaunchOverridesGate } from './useAutomationLaunchOverridesGate'

export function useAutomationLaunchOverridesGateState(args: {
  open: boolean
  resolution: AutomationCreateDestinationResolution
  fallbackTarget: AutomationHostTarget
}) {
  const { resolution, fallbackTarget } = args
  const environmentId =
    resolution.status === 'ready'
      ? resolution.authority.kind === 'runtime'
        ? resolution.authority.environmentId
        : null
      : fallbackTarget.kind === 'environment'
        ? fallbackTarget.environmentId
        : null
  const target = useMemo<AutomationHostTarget>(
    () => (environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }),
    [environmentId]
  )
  return {
    launchTarget: target,
    launchOverridesGate: useAutomationLaunchOverridesGate({ open: args.open, target })
  }
}

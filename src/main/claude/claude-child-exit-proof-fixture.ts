import type { PipedChildProcess } from '@quirky/process-host/process-spec'
import {
  spawnManagedProviderProcess,
  type ManagedProviderProcess
} from '../provider-process/managed-provider-process'
import { claudeChildClosePolicy, claudeChildCloseProven } from './claude-child-exit-proof-ladder'

const managedChildren = new WeakMap<object, ManagedProviderProcess>()

/** `child` stands in for the provider supervisor Claude runs under. */
export function managedChild(child: PipedChildProcess): ManagedProviderProcess {
  const existing = managedChildren.get(child)
  if (existing) {
    return existing
  }
  const managed = spawnManagedProviderProcess(
    { command: 'fixture-provider', args: [] },
    {
      spawnImpl: () => child,
      platform: 'linux',
      site: 'claude-proof-fixture',
      policy: claudeChildClosePolicy,
      acceptClose: claudeChildCloseProven
    }
  )
  managedChildren.set(child, managed)
  return managed
}

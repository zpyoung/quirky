import type { PluginHostListEntry } from '../../../../preload/api-types'
import type { PluginHostService } from './PluginServiceEnvList'

export type PluginConsentDiff = {
  newCapabilityKinds: ReadonlySet<string>
  /** Services that are new or whose command or args changed. */
  changedServiceIds: ReadonlySet<string>
  /** Env patterns, per service id, that the snapshot did not include. */
  newEnvPatterns: ReadonlyMap<string, ReadonlySet<string>>
  hasChanges: boolean
}

type DiffInput = Pick<PluginHostListEntry, 'capabilities' | 'consentSnapshot'> & {
  services?: PluginHostService[]
}

/** What changed since the user last approved; null when there is no snapshot to compare with. */
export function diffPluginConsent(plugin: DiffInput): PluginConsentDiff | null {
  const snapshot = plugin.consentSnapshot
  if (!snapshot) {
    return null
  }
  const approvedKinds = new Set(snapshot.capabilities)
  const newCapabilityKinds = new Set(
    plugin.capabilities.map((c) => c.kind).filter((kind) => !approvedKinds.has(kind))
  )
  const changedServiceIds = new Set<string>()
  const newEnvPatterns = new Map<string, ReadonlySet<string>>()
  for (const service of plugin.services ?? []) {
    const approved = snapshot.services.find((entry) => entry.id === service.id)
    if (
      !approved ||
      approved.command !== service.command ||
      approved.args.length !== service.args.length ||
      approved.args.some((arg, index) => arg !== service.args[index])
    ) {
      changedServiceIds.add(service.id)
    }
    const approvedPatterns = new Set(approved?.env ?? [])
    const added = new Set(
      service.env.map((entry) => entry.pattern).filter((pattern) => !approvedPatterns.has(pattern))
    )
    if (added.size > 0) {
      newEnvPatterns.set(service.id, added)
    }
  }
  return {
    newCapabilityKinds,
    changedServiceIds,
    newEnvPatterns,
    hasChanges: newCapabilityKinds.size > 0 || changedServiceIds.size > 0 || newEnvPatterns.size > 0
  }
}

import {
  listInstalledServeServiceUnits,
  removeServeServiceUnit,
  runServeServiceManager
} from '../../shared/serve-service-unit-removal'
import type {
  QuirkyUninstallPlan,
  QuirkyUninstallSimpleEntry
} from '../../shared/uninstall/quirky-uninstall-types'
import type { QuirkyUninstallHost } from './quirky-uninstall-cleanup'
import { quirkyUninstallErrorText as errorText } from './quirky-uninstall-error-text'

export async function serviceEntry(
  host: QuirkyUninstallHost
): Promise<QuirkyUninstallSimpleEntry | null> {
  const units = await listInstalledServeServiceUnits(host.homeDir)
  return units.length === 0
    ? null
    : { location: units.map((unit) => unit.name).join(', '), state: 'present', detail: null }
}

export async function runBackgroundService(
  plan: QuirkyUninstallPlan,
  host: QuirkyUninstallHost
): Promise<QuirkyUninstallSimpleEntry | null> {
  const entry = plan.backgroundService
  if (!entry || entry.state === 'removed') {
    return entry
  }
  const run = host.runServiceManager ?? runServeServiceManager
  try {
    for (const unit of await listInstalledServeServiceUnits(host.homeDir)) {
      await removeServeServiceUnit(unit, run, host.uid)
    }
  } catch (error) {
    return { ...entry, state: 'error', detail: errorText(error) }
  }
  const left = await listInstalledServeServiceUnits(host.homeDir)
  return left.length === 0
    ? { ...entry, state: 'removed', detail: null }
    : { ...entry, state: 'error', detail: `Still installed: ${left.map((u) => u.name).join(', ')}` }
}

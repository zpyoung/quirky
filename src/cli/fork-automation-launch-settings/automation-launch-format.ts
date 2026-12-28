import { normalizeAutomationLaunchOverrides } from '../../shared/fork-automation-launch-settings/automation-launch-overrides-migration'
import {
  findCatalogModel,
  findCatalogOption,
  getAgentSessionOptionCatalog
} from '../../shared/agent-session-option-catalog'
import type { Automation } from '../../shared/automations-types'
import { formatCliAgentId } from '../agent-launch-request'

/** Format persisted automation launch overrides for human-readable CLI output. */
export function formatAutomationLaunchOverrides(
  automation: Pick<Automation, 'agentId' | 'launchOverrides'>
): string | null {
  const overrides = normalizeAutomationLaunchOverrides(automation.launchOverrides)
  if (!overrides) {
    return null
  }
  const parts: string[] = [formatCliAgentId(automation.agentId)]
  const catalog = getAgentSessionOptionCatalog(automation.agentId)
  const model = catalog && overrides.model ? findCatalogModel(catalog, overrides.model) : undefined
  if (overrides.model) {
    parts.push(model?.label ?? overrides.model)
  }
  for (const [id, value] of Object.entries(overrides.optionValues ?? {})) {
    const option =
      (catalog && findCatalogOption(model, id)) ??
      (!model ? catalog?.unknownModelOptions?.find((candidate) => candidate.id === id) : undefined)
    const label = option?.label ?? id
    parts.push(value === true ? label : `${label}: ${value === false ? 'Off' : value}`)
  }
  return parts.join(' · ')
}

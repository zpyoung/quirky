// What a consult calls the chat that asked: its model's short name, as "asked by Opus" and "Opus
// wants to consult again" read. Pure: no platform imports.

import { getAgentSessionOptionCatalog } from '../agent-session-option-catalog'
import { switchItemAgentLabel } from '../agent-session-switch-item'
import { shortModelName } from './consult-peer-card-facts'

/**
 * The lead's model by its catalog label (`opus` and `claude-opus-5-5` both read "Opus"), else its
 * short model id, else the harness label when the model is unknown.
 */
export function consultLeadLabel(provider: string, model: string | undefined): string {
  if (!model) {
    return switchItemAgentLabel(provider)
  }
  const short = shortModelName(model)
  const models = getAgentSessionOptionCatalog(provider)?.models ?? []
  const exact = models.find((entry) => entry.id === model || entry.id === short)
  if (exact) {
    return exact.label
  }
  // a dated id names its family alias as one dash-separated word, as claude-sonnet-5-5 does sonnet
  const words = short.split('-')
  const family = models.find((entry) => !entry.id.includes('-') && words.includes(entry.id))
  return family?.label ?? short
}

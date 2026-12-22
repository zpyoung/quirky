import { translate } from '@/i18n/i18n'
import type { ComposerHarnessRow, ComposerPluginAgent } from './composer-types'

/** The small line under a harness: where it stands, else what a switch to it starts on. */
export function harnessRowSummary(row: ComposerHarnessRow): string | null {
  if (row.isCurrent) {
    return translate('components.chat.composer.harnessCurrent', 'current')
  }
  if (row.unavailableReason !== null) {
    return row.unavailableReason
  }
  const pluginModels = row.plugin ? pluginAgentModelsSummary(row.plugin.models) : null
  if (pluginModels !== null) {
    return pluginModels
  }
  return row.usedHere
    ? translate('components.chat.composer.harnessLastUsedHere', 'last used in this chat')
    : row.startsOn
}

/** The words for a plugin agent's model list while it has no models to start on. */
export function pluginAgentModelsSummary(models: ComposerPluginAgent['models']): string | null {
  switch (models) {
    case 'loading':
      return translate('components.chat.pluginAgent.checking', 'checking…')
    case 'signed-out':
      return translate('components.chat.pluginAgent.noModels', 'no models yet')
    case 'unasked':
    case 'listed':
      return null
  }
}

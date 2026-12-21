import type { PluginHostListEntry } from '../../../../preload/api-types'
import type {
  PluginApprovalRow,
  PluginApprovalState
} from '../../../../shared/plugins/plugin-approval'
import { translate } from '@/i18n/i18n'

/** Escapes invisible and direction-changing characters, so a value reads as what it is. */
export function readableValue(value: string): string {
  return value.replace(
    /[\p{C}\u2028\u2029]/gu,
    (character) => `\\u${character.codePointAt(0)!.toString(16).padStart(4, '0')}`
  )
}

/** A command line with every word that could read as more or less than one word quoted. */
export function readableCommand(words: readonly string[]): string {
  return readableValue(
    words.map((word) => (/^[^\s"'\\\p{C}]+$/u.test(word) ? word : JSON.stringify(word))).join(' ')
  )
}

export function pluginApprovalStateLabel(state: PluginApprovalState): string {
  switch (state) {
    case 'approved':
      return translate('auto.components.settings.PluginApproval.allowed', 'Allowed')
    case 'pending':
      return translate('auto.components.settings.PluginApproval.waiting', 'Waiting')
    case 'declined':
      return translate('auto.components.settings.PluginApproval.declined', 'Declined')
    case 'changed':
      return translate('auto.components.settings.PluginApproval.changed', 'Changed')
  }
}

function pluginOrigin(plugin: PluginHostListEntry | undefined): string | null {
  if (plugin?.isDev) {
    return translate(
      'auto.components.settings.PluginApproval.fromLinkedFolder',
      'run from a folder you linked'
    )
  }
  switch (plugin?.source?.kind) {
    case 'git':
      return translate(
        'auto.components.settings.PluginApproval.fromGit',
        'installed from a Git repository'
      )
    case 'marketplace':
      return translate(
        'auto.components.settings.PluginApproval.fromMarketplace',
        'installed from a marketplace'
      )
    case 'local-path':
      return translate(
        'auto.components.settings.PluginApproval.fromFolder',
        'installed from a local folder'
      )
    case 'bundled':
      return translate('auto.components.settings.PluginApproval.bundled', 'bundled with Quirky')
    case undefined:
      return null
  }
}

export function pluginApprovalSubtitle(
  row: PluginApprovalRow,
  plugin: PluginHostListEntry | undefined
): string {
  const name = translate(
    'auto.components.settings.PluginApproval.subtitle',
    '{{value0}} plugin {{value1}}',
    { value0: row.pluginName, value1: row.pluginVersion }
  )
  const origin = pluginOrigin(plugin)
  return origin ? `${name}, ${origin}` : name
}

export function pluginApprovalErrorMessage(cause: unknown, gone: boolean): string {
  if (gone) {
    return translate(
      'auto.components.settings.PluginApproval.errorGone',
      'Your choice wasn’t saved because the plugin was turned off, removed or no longer declares this.'
    )
  }
  const detail = String(cause)
  if (detail.includes('plugin_approval_stale')) {
    return translate(
      'auto.components.settings.PluginApproval.errorStale',
      'Your choice wasn’t saved because the plugin changed while this was open. Review it again.'
    )
  }
  if (detail.includes('plugin_approval_unavailable')) {
    return translate(
      'auto.components.settings.PluginApproval.errorUnavailable',
      'Your choice wasn’t saved because this can’t be allowed right now.'
    )
  }
  return translate(
    'auto.components.settings.PluginApproval.errorFailed',
    'Your choice wasn’t saved. Try again.'
  )
}

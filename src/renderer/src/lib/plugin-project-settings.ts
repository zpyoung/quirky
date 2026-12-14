import type { PluginHostListEntry } from '../../../preload/api-types'
import type { PluginSlot } from '../../../shared/plugins/plugin-manifest'
import type { Repo } from '../../../shared/repo-types'
import { localProjectKey } from './plugin-project-menu'

export function projectSettingEntry(
  plugin: PluginHostListEntry,
  slot: PluginSlot,
  language: string
) {
  const title =
    Object.entries(slot.translations ?? {}).find(
      ([lang]) => lang === language.split('-')[0]
    )?.[1] ?? slot.title
  return {
    title,
    keywords: [plugin.name, slot.title, ...(slot.keywords ?? [])],
    targetSectionId: `plugin-setting-${plugin.pluginKey}-${slot.id}`
  }
}

export function projectSettingEntries(
  repo: Repo,
  plugins: readonly PluginHostListEntry[],
  language: string
) {
  const key = localProjectKey(repo)
  if (!key) {
    return []
  }
  return plugins.flatMap((plugin) => {
    if (
      !plugin.generation ||
      !['idle', 'running'].includes(plugin.status) ||
      plugin.needsReconsent ||
      !plugin.projectScopes?.includes(key)
    ) {
      return []
    }
    return (plugin.slots ?? [])
      .filter((slot) => slot.location === 'projectSettings')
      .map((slot) => projectSettingEntry(plugin, slot, language))
  })
}

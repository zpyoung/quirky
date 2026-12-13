import { randomUUID } from 'node:crypto'
import type { PluginChangeEvent } from '../../shared/plugins/plugin-change-event'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

export class PluginGenerations {
  private active = new Map<string, ValidDiscoveredPlugin>()

  reconcile(approved: readonly ValidDiscoveredPlugin[]): PluginChangeEvent[] {
    const changes: PluginChangeEvent[] = []
    const next = new Map<string, ValidDiscoveredPlugin>()
    for (const plugin of approved) {
      const { pluginKey, revision } = plugin
      const previous = this.active.get(pluginKey)
      next.set(pluginKey, plugin)
      if (
        previous &&
        previous.rootDir === plugin.rootDir &&
        previous.revision === revision &&
        previous.consentFingerprint === plugin.consentFingerprint
      ) {
        plugin.generation = previous.generation
        continue
      }
      if (!plugin.generation || previous === plugin || !previous) {
        plugin.generation = randomUUID()
      }
      const changedPanelIds = new Set([
        ...(previous?.panelRevisions?.keys() ?? []),
        ...(plugin.panelRevisions?.keys() ?? [])
      ])
      changes.push({
        contentPacksChanged: true,
        pluginKey,
        revision,
        generation: plugin.generation,
        reason: previous ? 'reload' : 'activation',
        changedPanelIds:
          plugin.isDev && previous?.isDev
            ? [...changedPanelIds].filter(
                (id) => previous.panelRevisions?.get(id) !== plugin.panelRevisions?.get(id)
              )
            : plugin.manifest.contributes.panels.map((panel) => panel.id)
      })
    }
    this.active = next
    return changes
  }
}

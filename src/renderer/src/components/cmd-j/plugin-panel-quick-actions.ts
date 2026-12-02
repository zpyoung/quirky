import { PanelTop } from 'lucide-react'
import type { ActivePluginPanel } from '@/store/plugin-panels'
import { ensurePluginTab } from '@/lib/ensure-plugin-tab'
import { translate } from '@/i18n/i18n'
import type { CmdJQuickAction } from './quick-actions'

/** One "<Plugin>: Open <panel>" entry per main-location panel; sidebar panels already have their activity item. */
export function buildPluginPanelQuickActions(
  panels: readonly ActivePluginPanel[]
): CmdJQuickAction[] {
  return panels
    .filter((panel) => panel.location === 'main')
    .map((panel) => {
      const title = translate(
        'auto.components.cmd.j.pluginPanelQuickActions.title',
        '{{value0}}: Open {{value1}}',
        { value0: panel.pluginName, value1: panel.title }
      )
      return {
        id: `plugin-panel:${panel.tabKey}`,
        kind: 'action',
        title,
        description: translate(
          'auto.components.cmd.j.pluginPanelQuickActions.description',
          '{{value0}} plugin panel',
          { value0: panel.pluginName }
        ),
        icon: PanelTop,
        verbKeywords: [
          title,
          panel.pluginName,
          panel.title,
          translate('auto.components.cmd.j.pluginPanelQuickActions.keyword', 'plugin panel')
        ],
        isAvailable: (context) =>
          context.activeWorktreeId
            ? { available: true }
            : { available: false, reason: 'no-active-workspace' },
        run: async (context) => {
          if (!context.activeWorktreeId) {
            return { status: 'unavailable', reason: 'no-active-workspace' }
          }
          ensurePluginTab(context.activeWorktreeId, panel.tabKey)
          return { status: 'ok' }
        }
      }
    })
}

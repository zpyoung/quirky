import markup from '../../../plugins/code-intelligence/src/ui/explorer.html?raw'
import styles from '../../../plugins/code-intelligence/src/ui/explorer.css?inline'
import script from '../../../plugins/code-intelligence/src/ui/explorer.js?inline'
import type { PanelSlotTarget } from '@/lib/plugin-panel-navigation'
import { PANEL_PUSH_TYPE } from '../../../src/shared/plugins/plugin-panel-session-wire'
import { createPluginPanelRender } from '../plugin-panel'
import { createExplorerData, explorerRestore, type ExplorerScreen } from './SystemExplorer-data'

export type ExplorerArgs = { screen: ExplorerScreen; target?: PanelSlotTarget }

export const renderExplorer = createPluginPanelRender<ExplorerArgs>({
  title: 'System Explorer',
  content: `<style>${styles}</style>${markup}<script>${script}</script>`,
  createSession(environment, { screen, target }) {
    const { project, commands } = createExplorerData(environment, screen, target)
    const restore = explorerRestore(screen, project)
    return {
      async callPanelAction({ action, params }) {
        const value = action === 'commands.invoke' ? commands(params) : null
        return value
          ? { ok: true, value }
          : { ok: false, code: 'unavailable', error: 'Code Intelligence is unavailable.' }
      },
      onLoad(panelWindow) {
        if (target) {
          panelWindow.postMessage(
            { type: PANEL_PUSH_TYPE, pushes: [{ ...target, kind: 'panel-slot' }] },
            '*'
          )
        } else if (restore) {
          panelWindow.postMessage({ type: 'quirky.view.restore', version: 1, value: restore }, '*')
        }
      }
    }
  }
})

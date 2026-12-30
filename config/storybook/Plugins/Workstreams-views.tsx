import markup from '../../../plugins/workstreams/src/ui/workstreams.html?raw'
import styles from '../../../plugins/workstreams/src/ui/workstreams.css?inline'
import script from '../../../plugins/workstreams/src/ui/workstreams.js?inline'
import { commandsInvokeParams } from '../../../src/shared/plugins/plugin-host-api'
import { PANEL_PUSH_TYPE } from '../../../src/shared/plugins/plugin-panel-session-wire'
import { PLUGIN_APPROVAL_SLOT, type PanelSlotTarget } from '@/lib/plugin-panel-navigation'
import { createPluginPanelRender } from '../plugin-panel'
import {
  createWorkstreamsData,
  decisionId,
  projectKey,
  workstreamId,
  type Scenario
} from './Workstreams-data'

export type WorkstreamsArgs = { scenario: Scenario; target?: PanelSlotTarget }
export const workstreamsTitle = 'Workstreams'

export const renderWorkstreams = createPluginPanelRender<WorkstreamsArgs>({
  title: workstreamsTitle,
  content: `<style>${styles}</style>${markup}<script>${script}</script>`,
  createSession(environment, { scenario, target }) {
    const { invoke, initiallySelected } = createWorkstreamsData(environment, scenario)
    const tab =
      scenario === 'archive'
        ? 'archive'
        : scenario === 'decisions' || scenario === 'approval-refused'
          ? 'decisions'
          : 'active'
    const destination =
      target ??
      (scenario === 'approval'
        ? { slotId: PLUGIN_APPROVAL_SLOT, projectKey, resourceId: `${decisionId}:g2` }
        : scenario === 'resource-target'
          ? {
              slotId: 'workstreams-workspace',
              projectKey,
              resourceId: `workstream:${workstreamId}`
            }
          : undefined)

    return {
      async callPanelAction({ action, params }) {
        if (action === 'agentSessions.open') {
          return { ok: true, value: false }
        }
        if (action !== 'commands.invoke') {
          return { ok: false, code: 'unavailable', error: 'This action requires the desktop host.' }
        }
        const { id, args } = commandsInvokeParams.parse(params)
        return { ok: true, value: { result: await invoke(id, args) } }
      },
      onLoad(panelWindow) {
        if (tab !== 'active' || initiallySelected) {
          panelWindow.postMessage(
            {
              type: 'quirky.view.restore',
              version: 1,
              value: { tab, ...(initiallySelected && { selectedId: initiallySelected }) }
            },
            '*'
          )
        }
        if (destination) {
          panelWindow.postMessage(
            {
              type: PANEL_PUSH_TYPE,
              pushes: [{ kind: 'panel-slot', ...destination }]
            },
            '*'
          )
        }
      }
    }
  }
})

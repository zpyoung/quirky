import markup from '../../../plugins/pipelines/src/ui/pipelines.html?raw'
import styles from '../../../plugins/pipelines/src/ui/pipelines.css?inline'
import detailStyles from '../../../plugins/pipelines/src/ui/run-detail.css?inline'
import script from '../../../plugins/pipelines/src/ui/pipelines.js?inline'
import { PANEL_PUSH_TYPE } from '../../../src/shared/plugins/plugin-panel-session-wire'
import type { PanelSlotTarget } from '@/lib/plugin-panel-navigation'
import { createPluginPanelRender } from '../plugin-panel'
import {
  createPipelineData,
  pipelineProject,
  pipelineRun,
  type PipelineScreen
} from './Pipelines-data'

export type PipelineArgs = { screen: PipelineScreen; slot?: PanelSlotTarget }

export const renderPipelinesPanel = createPluginPanelRender<PipelineArgs>({
  title: 'Pipelines',
  content: `<style>${styles}\n${detailStyles}</style>${markup}<script>${script}</script>`,
  createSession(environment, { screen, slot }) {
    const session = createPipelineData(environment, screen)
    const openSlot =
      slot ??
      (screen.startsWith('launch')
        ? {
            slotId: 'workspace-run-pipeline',
            projectKey: pipelineProject,
            workspaceKey: session.workspaceId
          }
        : ['detail', 'run-access-lost', 'approval', 'handoff', 'recovery', 'recheck'].includes(
              screen
            )
          ? { slotId: 'record', projectKey: pipelineProject, resourceId: `run:${pipelineRun}` }
          : null)
    return {
      callPanelAction: ({ action, params }) => session.callPanelAction({ action, params }),
      onLoad(frame) {
        if (openSlot) {
          frame.postMessage(
            { type: PANEL_PUSH_TYPE, pushes: [{ kind: 'panel-slot', ...openSlot }] },
            '*'
          )
          return
        }
        if (!['library', 'history', 'history-empty', 'settings', 'replay'].includes(screen)) {
          return
        }
        frame.postMessage(
          {
            type: 'quirky.view.restore',
            version: 1,
            value: {
              projectKey: pipelineProject,
              tab: screen.startsWith('history')
                ? 'history'
                : ['settings', 'replay'].includes(screen)
                  ? 'settings'
                  : 'library',
              selectedId: screen === 'library' ? 'docs' : 'feature'
            }
          },
          '*'
        )
      }
    }
  }
})

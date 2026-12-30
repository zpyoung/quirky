import markup from '../../../plugins/ownership/src/ui/ownership.html?raw'
import styles from '../../../plugins/ownership/src/ui/ownership.css?inline'
import script from '../../../plugins/ownership/src/ui/ownership.js?inline'
import { createPluginPanelRender } from '../plugin-panel'
import {
  createOwnershipSession,
  ownershipChangeId,
  ownershipProjects,
  type OwnershipScreen
} from './Ownership-data'

export type OwnershipArgs = { screen: OwnershipScreen }

export const ownershipDocs =
  'Ownership is an optional first-party plugin, installed separately. This preview uses the shipped panel with local project data; it does not contact owner agents, Workstreams, or a desktop host.'

export const renderOwnershipPanel = createPluginPanelRender<OwnershipArgs>({
  title: 'Ownership',
  content: `<style>${styles}</style>${markup}<script>${script}</script>`,
  createSession(environment, { screen }) {
    const session = createOwnershipSession(environment, screen)
    if (screen !== 'detail' && screen !== 'unverified') {
      return session
    }
    return {
      ...session,
      onLoad(panelWindow) {
        panelWindow.postMessage(
          {
            type: 'quirky.view.restore',
            version: 1,
            value: {
              projectKey:
                ownershipProjects[environment.workspace === 'folder' ? 'folder' : 'project'],
              changeId: ownershipChangeId
            }
          },
          '*'
        )
      }
    }
  }
})

export function OwnershipPanelPreview({
  screen,
  id,
  globals
}: OwnershipArgs & { id: string; globals: Record<string, unknown> }) {
  return renderOwnershipPanel({ screen }, { id, globals })
}

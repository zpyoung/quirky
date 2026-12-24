import { useAppStore } from '@/store'
import { usePluginApprovalRequest } from './plugin-approval-request'

/** Takes the person to the plugin's permission review on the Plugins page; enabling never skips it. */
export function openPluginReview(pluginKey: string): void {
  usePluginApprovalRequest.setState({ consentPluginKey: pluginKey })
  const { openSettingsPage, openSettingsTarget } = useAppStore.getState()
  openSettingsPage()
  openSettingsTarget({ pane: 'plugins', repoId: null, sectionId: 'plugins' })
}

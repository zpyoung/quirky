import { translate } from '@/i18n/i18n'

export function pluginCapabilityDescription(
  kind: string,
  fallback: string,
  pluginApi?: number
): string {
  if (pluginApi === 2) {
    switch (kind) {
      case 'pipelines:read':
        return translate(
          'auto.components.settings.PluginConsentDialog.capability.pipelineRead',
          'Read pipeline history, stage diagnostics and costs for the approved project'
        )
      case 'events:subscribe':
        return translate(
          'auto.components.settings.PluginConsentDialog.capability.pipelineEvents',
          'Receive changes to pipeline runs for the approved project'
        )
      case 'panel:invoke':
        return translate(
          'auto.components.settings.PluginConsentDialog.capability.panelRead',
          'Let panels call declared commands and receive updates'
        )
      case 'storage':
        return translate(
          'auto.components.settings.PluginConsentDialog.capability.storageRead',
          'Read and save data in the plugin’s own storage folder'
        )
    }
  }
  switch (kind) {
    case 'workspace:read':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.workspaceRead',
        'Read the name, branch, and terminal list of your focused worktree'
      )
    case 'project:visibility':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.projectVisibility',
        'Hide or show projects on this host'
      )
    case 'terminal:send':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.terminalSend',
        'Type text into a terminal you can see (always a specific terminal)'
      )
    case 'notifications:show':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.notificationsShow',
        'Show desktop notifications labeled with the plugin name'
      )
    case 'storage':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.storage',
        "Store data in the plugin's own storage folder"
      )
    case 'secrets':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.secrets',
        "Store and read secrets in the plugin's own encrypted vault"
      )
    case 'events:subscribe':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.eventsSubscribe',
        'Get notified when worktrees are created or removed and when agent status changes'
      )
    case 'settings:own':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.settingsOwn',
        "Read and change the plugin's own settings"
      )
    case 'panel:invoke':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.panelInvoke',
        "Let the plugin's panels run its own commands, open its panels, and receive its updates"
      )
    case 'service':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.service',
        'Run its declared background programs on your computer and talk to them'
      )
    case 'browser:open':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.browserOpen',
        'Open web pages in browser tabs in Quirky'
      )
    case 'shell:openExternal':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.shellOpenExternal',
        'Open links in your default browser or other apps'
      )
    default:
      return fallback
  }
}

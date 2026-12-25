import { translate } from '@/i18n/i18n'

export function pluginCapabilityDescription(
  kind: string,
  fallback: string,
  pluginApi?: number
): string {
  if (pluginApi === 2) {
    switch (kind) {
      case 'records:own':
        return translate(
          'auto.components.settings.PluginWorkflows.records',
          'Read and write private project records'
        )
      case 'jobs:own':
        return translate(
          'auto.components.settings.PluginWorkflows.jobs',
          'Schedule background work on this host'
        )
      case 'agents:read':
        return translate(
          'auto.components.settings.PluginWorkflows.sessions',
          'Read completed sessions and receive completion events for this project'
        )
      case 'agents:launch':
        return translate(
          'auto.components.settings.PluginWorkflows.launch',
          'Start agent reviews in this project. Provider charges may apply.'
        )
      case 'agents:message':
        return translate(
          'auto.components.settings.PluginWorkflows.message',
          'Send instructions to agents started by this plugin'
        )
      case 'plugins:call':
        return translate(
          'auto.components.settings.PluginWorkflows.calls',
          'Call approved read-only exports of other plugins'
        )
      case 'events:subscribe':
        return translate(
          'auto.components.settings.PluginWorkflows.events',
          'Receive events declared for this project'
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
    case 'agentHarness:run':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.agentHarnessRun',
        'Add a chat agent that runs a program on this computer, once you allow it'
      )
    case 'chatView:appCode':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.chatViewAppCode',
        'Add a chat view that runs as Quirky app code with full access, once you allow it'
      )
    case 'loopHistory:read':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.loopHistoryRead',
        'Read what loops did, how they ended, which agent and model they used and what they cost in approved projects, including loops that ran earlier'
      )
    case 'approvedRequirements:read':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.approvedRequirementsRead',
        'Read the requirements you approved for objectives in approved projects. They can contain the whole brief or plan you gave. It also sees what independent reviews said about them, but not their evidence. It never sees a proposal you haven’t approved, and can’t change or approve anything'
      )
    case 'workEvidence:read':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.workEvidenceRead',
        'Read what became of the work in every chat of approved projects: which checks passed, the pull requests, how each attempt ended and, where you allow it in Observe, cost and activity. It gets no messages, prompts, commands or file names'
      )
    case 'workspaceTabs:open':
      return translate(
        'auto.components.settings.PluginConsentDialog.capability.workspaceTabsOpen',
        'Find and open files and pages, and start blank terminals, in the workspaces of approved projects when you ask. It can’t close tabs or run commands'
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

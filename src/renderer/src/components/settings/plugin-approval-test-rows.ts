import type { PluginApprovalRow } from '../../../../shared/plugins/plugin-approval'

export const agentRow: PluginApprovalRow = {
  pluginKey: 'acme.pi-bolt',
  pluginName: 'Pi-Bolt',
  pluginVersion: '1.0.0',
  subject: { kind: 'agent', id: 'pi-bolt' },
  title: 'Pi-Bolt',
  state: 'pending',
  fingerprint: 'sha256-agent-1',
  agent: {
    driver: 'pi-rpc',
    commandLine: ['pi-bolt', '--mode', 'rpc'],
    resolvedPath: '/opt/homebrew/bin/pi-bolt',
    fullAccess: true,
    sharedFolder: '/Users/me/.pi/agent'
  }
}

export const viewRow: PluginApprovalRow = {
  pluginKey: 'acme.pi-bolt',
  pluginName: 'Pi-Bolt',
  pluginVersion: '1.0.0',
  subject: { kind: 'view', id: 'chat' },
  title: 'Pi-Bolt view',
  state: 'pending',
  fingerprint: 'sha256-view-1',
  view: { linked: false, defaultFor: ['pi-bolt'] }
}

export const extensionRow: PluginApprovalRow = {
  pluginKey: 'acme.pi-bolt',
  pluginName: 'Pi-Bolt',
  pluginVersion: '1.0.0',
  subject: { kind: 'extension', id: 'pi-bolt' },
  title: 'Pi-Bolt',
  state: 'pending',
  fingerprint: 'sha256-extension-1',
  extension: {
    modules: [
      { id: 'run-summary', name: 'Run summary', access: 'read', on: false },
      { id: 'edit-guard', name: 'Edit guard', access: 'write', on: false }
    ],
    allowUntested: false,
    testedVersions: []
  }
}

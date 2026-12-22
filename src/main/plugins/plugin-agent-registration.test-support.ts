import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import type { ApprovedPluginAgent } from '../../shared/plugins/plugin-approval'
import type { PluginAgentHarness } from '../../shared/plugins/plugin-agent-manifest'

export function testHarness(overrides: Partial<PluginAgentHarness> = {}): PluginAgentHarness {
  return {
    id: 'pi-bolt',
    title: 'Pi-Bolt',
    driver: 'pi-rpc',
    command: 'pi-bolt',
    args: [],
    version: { args: ['--version'], label: 'Pi-Bolt', supported: '>=1.4.0 <2.0.0' },
    install: 'brew install pi-bolt',
    ...overrides
  }
}

export function testApprovedAgent(
  overrides: Partial<ApprovedPluginAgent> = {}
): ApprovedPluginAgent {
  const harness = overrides.harness ?? testHarness()
  return {
    agent: pluginAgentId('acme.bolt', harness.id),
    pluginKey: 'acme.bolt',
    pluginName: 'Bolt',
    harness,
    rootDir: '/plugins/bolt',
    fingerprint: 'approved-1',
    resolvedPath: '/usr/local/bin/pi-bolt',
    ...overrides
  }
}

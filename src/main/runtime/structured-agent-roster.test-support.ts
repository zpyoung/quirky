import { vi } from 'vitest'
import { CLAUDE_STRUCTURED_AGENT } from '../claude/claude-structured-agent-definition'
import { pluginAgentSessionHistory } from './structured-agent-roster'
import type {
  PluginAgentPresentation,
  StructuredAgentRuntimeAdapter,
  StructuredAgentRuntimeRegistration
} from './structured-agent-runtime-registration-types'

export const TEST_PI_AGENT = 'pi-bolt-p0123456789'
export const TEST_ACP_AGENT = 'helper-pabcdef0123'

/** A plugin agent's registration over a bare adapter, which declares no capability. */
export function testPluginRegistration(
  agent: string = TEST_PI_AGENT,
  overrides: Partial<PluginAgentPresentation> = {}
): StructuredAgentRuntimeRegistration {
  const presentation: PluginAgentPresentation = {
    displayName: 'Pi-Bolt',
    plugin: { key: 'acme.bolt', name: 'Bolt' },
    driver: 'pi-rpc',
    ...overrides
  }
  return {
    definition: {
      ...CLAUDE_STRUCTURED_AGENT,
      agent,
      capabilities: { ...CLAUDE_STRUCTURED_AGENT.capabilities, compact: false, rewind: false }
    },
    presentation,
    transcriptImport: null,
    sessionHistory: pluginAgentSessionHistory(presentation.driver, () => ['pi-bolt']),
    modelCatalog: () => ({ kind: 'unavailable', reason: 'test' }),
    supportsLocation: () => true,
    resolveAccountHome: async () => ({ variable: 'HOME', path: '/home/test' }),
    createAdapter: testAdapter
  }
}

export function testAdapter(): StructuredAgentRuntimeAdapter {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double reaches only what a test reads off it.
  return { closeAll: vi.fn(async () => {}) } as unknown as StructuredAgentRuntimeAdapter
}

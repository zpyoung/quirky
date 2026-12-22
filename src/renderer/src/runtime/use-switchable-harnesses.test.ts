import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionCapabilities } from '../../../shared/agent-session-capabilities'
import type { AgentSessionRegisteredAgent } from '../../../shared/agent-session-registered-agents'
import type { HostStructuredAgentAvailability } from './host-structured-agent-availability'

vi.mock('@/store', () => ({ useAppStore: () => ({}) }))
vi.mock('@/lib/chat-provider-agents', () => ({ useHostStructuredAgentsVersion: () => 0 }))
vi.mock('./host-structured-agents', () => ({ readHostStructuredAgentsForRuntime: () => undefined }))
vi.mock('./structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapability: () => false
}))
vi.mock('./use-host-structured-agent-availability', () => ({
  useHostStructuredAgentAvailability: () => null
}))

import { buildSwitchableHarnesses, switchableHarnessReason } from './use-switchable-harnesses'

const capabilities = (rewind: boolean): AgentSessionCapabilities => ({
  rewind,
  compact: false,
  contextUsage: false,
  imagePrompts: false,
  steering: 'queue',
  approvalEnforcement: 'quirky'
})

const registered: AgentSessionRegisteredAgent[] = [
  { agent: 'claude', capabilities: capabilities(true) },
  { agent: 'codex', capabilities: capabilities(true) },
  { agent: 'pi', capabilities: capabilities(false) },
  { agent: 'omp', capabilities: capabilities(false) }
]

function received(
  rows: Record<string, { state: 'available' | 'unknown' | 'refused'; reason?: string }>
): HostStructuredAgentAvailability {
  return {
    state: 'received',
    byAgent: new Map(
      Object.entries(rows).map(([agent, row]) => [
        agent,
        row.state === 'refused'
          ? { agent, state: 'refused', ...(row.reason ? { reason: row.reason } : {}) }
          : { agent, state: row.state }
      ])
    )
  }
}

describe('switchableHarnessReason', () => {
  it('maps the host words onto the closed set and defaults to a failed check', () => {
    expect(switchableHarnessReason('agent')).toBe('not-installed')
    expect(switchableHarnessReason('not-installed')).toBe('not-installed')
    expect(switchableHarnessReason('signed-out')).toBe('signed-out')
    expect(switchableHarnessReason('not-signed-in')).toBe('signed-out')
    expect(switchableHarnessReason('not-on-host')).toBe('not-on-host')
    expect(switchableHarnessReason('something new')).toBe('check-failed')
    expect(switchableHarnessReason(undefined)).toBe('check-failed')
  })
})

describe('buildSwitchableHarnesses', () => {
  it('lists the registered agents as available with their capabilities before availability answers', () => {
    const harnesses = buildSwitchableHarnesses({ registered, availability: { state: 'pending' } })
    expect(harnesses.map((harness) => [harness.agent, harness.state, harness.reason])).toEqual([
      ['claude', 'available', null],
      ['codex', 'available', null],
      ['pi', 'available', null],
      ['omp', 'available', null]
    ])
    expect(harnesses[2]?.capabilities?.rewind).toBe(false)
  })

  it('disables an agent the host refused, with its mapped reason', () => {
    const harnesses = buildSwitchableHarnesses({
      registered,
      availability: received({
        claude: { state: 'available' },
        codex: { state: 'available' },
        pi: { state: 'refused', reason: 'signed-out' },
        omp: { state: 'refused', reason: 'agent' }
      })
    })
    expect(harnesses.map((harness) => [harness.agent, harness.state, harness.reason])).toEqual([
      ['claude', 'available', null],
      ['codex', 'available', null],
      ['pi', 'unavailable', 'signed-out'],
      ['omp', 'unavailable', 'not-installed']
    ])
  })

  it('reads an agent the snapshot is silent about as not on the host', () => {
    const harnesses = buildSwitchableHarnesses({
      registered,
      availability: received({ claude: { state: 'available' }, codex: { state: 'available' } })
    })
    expect(harnesses.find((harness) => harness.agent === 'omp')).toMatchObject({
      state: 'unavailable',
      reason: 'not-on-host'
    })
  })

  it('keeps an agent the host could not check, and a refusal with no words, as the check that failed', () => {
    const harnesses = buildSwitchableHarnesses({
      registered,
      availability: received({
        claude: { state: 'available' },
        codex: { state: 'unknown' },
        pi: { state: 'refused' },
        omp: { state: 'available' }
      })
    })
    expect(harnesses.find((harness) => harness.agent === 'codex')?.state).toBe('available')
    expect(harnesses.find((harness) => harness.agent === 'pi')).toMatchObject({
      state: 'unavailable',
      reason: 'check-failed'
    })
  })

  it('offers the two built-ins when the host has said nothing yet', () => {
    expect(
      buildSwitchableHarnesses({ registered: undefined, availability: null }).map(
        (harness) => harness.agent
      )
    ).toEqual(['claude', 'codex'])
  })

  it('leaves a disabled row for each engine on an older paired host', () => {
    const harnesses = buildSwitchableHarnesses({
      registered: undefined,
      availability: null,
      unsupportedEngines: ['kimi', 'copilot']
    })
    expect(harnesses.map(({ agent, state, reason }) => [agent, state, reason])).toEqual([
      ['claude', 'available', null],
      ['codex', 'available', null],
      ['kimi', 'unavailable', 'host-update'],
      ['copilot', 'unavailable', 'host-update']
    ])
  })

  it('puts the built-ins first whatever order the host listed', () => {
    const harnesses = buildSwitchableHarnesses({
      registered: [
        { agent: 'pi', capabilities: capabilities(false) },
        { agent: 'codex', capabilities: capabilities(true) },
        { agent: 'claude', capabilities: capabilities(true) }
      ],
      availability: null
    })
    expect(harnesses.map((harness) => harness.agent)).toEqual(['claude', 'codex', 'pi'])
  })
})

describe('agents a host reports but no longer runs', () => {
  const gone = (kind: 'plugin-off' | 'approval-needed', agent: string) =>
    [agent, { agent, state: 'refused', reason: 'agent', detail: { kind } }] as const

  it('are not switch targets once their plugin is off, and say so while they wait', () => {
    const harnesses = buildSwitchableHarnesses({
      registered,
      availability: {
        state: 'received',
        byAgent: new Map([
          gone('plugin-off', 'off-p0123456789'),
          gone('approval-needed', 'waiting-p0123456789')
        ])
      }
    })

    expect(harnesses.map(({ agent }) => agent)).not.toContain('off-p0123456789')
    expect(harnesses.find(({ agent }) => agent === 'waiting-p0123456789')).toMatchObject({
      state: 'unavailable',
      pluginStatus: { kind: 'approval-needed' }
    })
  })
})

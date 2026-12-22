import { describe, expect, it } from 'vitest'
import { decodeAgentSessionAgentsResult } from './agent-session-registered-agents'

const CODEX = {
  agent: 'codex',
  capabilities: {
    rewind: true,
    compact: true,
    contextUsage: false,
    imagePrompts: true,
    steering: 'inject',
    approvalEnforcement: 'provider'
  }
}

describe('decodeAgentSessionAgentsResult', () => {
  it('reads every well-formed agent', () => {
    expect(decodeAgentSessionAgentsResult({ agents: [CODEX] })).toEqual([CODEX])
  })

  it('drops a row it cannot read and keeps the rest', () => {
    expect(
      decodeAgentSessionAgentsResult({
        agents: [
          { agent: 'not an id!', capabilities: CODEX.capabilities },
          { agent: 'grok' },
          { agent: 'opencode', capabilities: { ...CODEX.capabilities, rewind: 'yes' } },
          CODEX
        ]
      })
    ).toEqual([CODEX])
  })

  it('degrades an arm or flag a newer host adds to the one that claims least', () => {
    expect(
      decodeAgentSessionAgentsResult({
        agents: [
          {
            agent: 'grok',
            capabilities: {
              steering: 'interrupt',
              approvalEnforcement: 'sandbox',
              someLaterCapability: true
            }
          }
        ]
      })
    ).toEqual([
      {
        agent: 'grok',
        capabilities: {
          rewind: false,
          compact: false,
          contextUsage: false,
          imagePrompts: false,
          steering: 'queue',
          approvalEnforcement: 'quirky'
        }
      }
    ])
  })

  it('keeps the first row of a repeated agent', () => {
    const later = { ...CODEX, capabilities: { ...CODEX.capabilities, rewind: false } }
    expect(decodeAgentSessionAgentsResult({ agents: [CODEX, later] })).toEqual([CODEX])
  })

  it('reads what a plugin agent row adds', () => {
    const row = {
      ...CODEX,
      agent: 'pi-bolt-p0123456789',
      displayName: 'Pi-Bolt',
      icon: 'data:image/svg+xml;base64,PHN2Zy8+',
      plugin: { key: 'opensec.pi-bolt', name: 'Pi-Bolt' },
      driver: 'pi-rpc',
      fullAccessOnly: true
    }
    expect(decodeAgentSessionAgentsResult({ agents: [row] })).toEqual([row])
  })

  it('drops a plugin field it cannot read and keeps the row', () => {
    const prefix = 'data:image/png;base64,'
    const largest = `${prefix}${'a'.repeat(48 * 1024 - prefix.length)}`
    expect(decodeAgentSessionAgentsResult({ agents: [{ ...CODEX, icon: largest }] })).toEqual([
      { ...CODEX, icon: largest }
    ])
    for (const override of [
      { displayName: 'a'.repeat(41) },
      { displayName: '' },
      { icon: `${largest}a` },
      { icon: 'data:image/jpeg;base64,AAAA' },
      { icon: 'https://example.com/icon.svg' },
      { plugin: { key: 'opensec.pi-bolt' } },
      { driver: 'stdio' },
      { fullAccessOnly: false }
    ]) {
      expect(decodeAgentSessionAgentsResult({ agents: [{ ...CODEX, ...override }] })).toEqual([
        CODEX
      ])
    }
  })

  it('answers null for a reply that is not an agent list', () => {
    expect(decodeAgentSessionAgentsResult(null)).toBeNull()
    expect(decodeAgentSessionAgentsResult({})).toBeNull()
    expect(decodeAgentSessionAgentsResult({ agents: 'claude' })).toBeNull()
  })
})

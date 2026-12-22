import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isStructuredAgentId } from '../agent-session-provider-handle-encoding'
import { AGENT_TYPE_MAX_LENGTH } from '../agent-status-field-normalization'
import { TUI_AGENT_CONFIG } from '../tui-agent-config'
import { isPluginAgentId, pluginAgentHarnessId, pluginAgentId } from './plugin-agent-id'

describe('pluginAgentId', () => {
  it('is the harness id and the first ten hex digits of the plugin-scoped digest', () => {
    const digest = createHash('sha256').update('opensec.pi-bolt/pi-bolt').digest('hex')
    expect(pluginAgentId('opensec.pi-bolt', 'pi-bolt')).toBe(`pi-bolt-p${digest.slice(0, 10)}`)
    expect(pluginAgentId('other.pi-bolt', 'pi-bolt')).not.toBe(
      pluginAgentId('opensec.pi-bolt', 'pi-bolt')
    )
  })

  it('fits the structured agent id and agent type limits at the longest harness id', () => {
    const id = pluginAgentId('publisher.plugin', `a${'b'.repeat(26)}`)
    expect(id.length).toBeLessThanOrEqual(AGENT_TYPE_MAX_LENGTH - 1)
    expect(isStructuredAgentId(id)).toBe(true)
    expect(isPluginAgentId(id)).toBe(true)
  })
})

describe('pluginAgentHarnessId', () => {
  it('reads the harness id back out of an agent id', () => {
    for (const harnessId of ['pi-bolt', 'a-p', 'x']) {
      expect(pluginAgentHarnessId(pluginAgentId('opensec.pi-bolt', harnessId))).toBe(harnessId)
    }
  })
})

describe('isPluginAgentId', () => {
  it('rejects every other form', () => {
    for (const value of [
      'pi-bolt',
      'pi-bolt-p123456789',
      'pi-bolt-p123456789AB',
      'pi-bolt-p123456789g',
      'Pi-p0123456789',
      '1pi-p0123456789',
      'a.b-p0123456789',
      `a${'b'.repeat(27)}-p0123456789`,
      undefined,
      42
    ]) {
      expect(isPluginAgentId(value)).toBe(false)
    }
  })

  it('matches no built-in terminal agent', () => {
    const agents = Object.keys(TUI_AGENT_CONFIG)
    expect(agents.length).toBeGreaterThan(0)
    expect(agents.filter(isPluginAgentId)).toEqual([])
  })
})

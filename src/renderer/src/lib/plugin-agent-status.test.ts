import { describe, expect, it } from 'vitest'
import type { AgentSessionAgentAvailability } from '../../../shared/agent-session-agent-availability'
import {
  pluginAgentStatus,
  pluginAgentStatusReason,
  supportedVersionWords
} from './plugin-agent-status'

const AGENT = 'pi-bolt-p0123456789'
const listed = [
  {
    agent: AGENT,
    capabilities: {
      rewind: false,
      compact: false,
      contextUsage: false,
      imagePrompts: false,
      steering: 'queue' as const,
      approvalEnforcement: 'quirky' as const
    }
  }
]
const verdicts = (row: Omit<AgentSessionAgentAvailability, 'agent'>) =>
  new Map([[AGENT, { agent: AGENT, ...row }]])

describe("why a plugin's agent can't run", () => {
  it('is nothing for a built-in, for a ready agent, and before the host answers', () => {
    expect(pluginAgentStatus({ agent: 'claude', listed: [], verdicts: new Map() })).toBeNull()
    expect(
      pluginAgentStatus({ agent: AGENT, listed, verdicts: verdicts({ state: 'available' }) })
    ).toBeNull()
    expect(pluginAgentStatus({ agent: AGENT, listed: undefined, verdicts: null })).toBeNull()
  })

  it('is what the host says about it', () => {
    const status = pluginAgentStatus({
      agent: AGENT,
      listed,
      verdicts: verdicts({
        state: 'refused',
        detail: {
          kind: 'version-unsupported',
          found: '0.9.2',
          supported: '>=1.4.0 <2.0.0',
          install: 'pi-bolt update'
        }
      })
    })

    expect(status).toEqual({
      kind: 'version-unsupported',
      found: '0.9.2',
      supported: '>=1.4.0 <2.0.0',
      install: 'pi-bolt update'
    })
    expect(status && pluginAgentStatusReason(status, 'Pi-Bolt', 'This Mac')).toBe(
      'Pi-Bolt 0.9.2 on This Mac isn’t supported; this plugin needs 1.4.0 up to, but not including, 2.0.0.'
    )
    expect(supportedVersionWords('>=1.0.0')).toBe('>=1.0.0')
  })

  it('is a plugin that is off once the host no longer lists the agent', () => {
    expect(pluginAgentStatus({ agent: AGENT, listed: [], verdicts: new Map() })).toEqual({
      kind: 'plugin-off'
    })
  })
})

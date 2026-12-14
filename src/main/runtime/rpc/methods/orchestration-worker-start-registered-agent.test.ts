// Every agent the host registers for native chat starts as a native-chat worker when asked for a
// chat; an agent with no native chat is refused as a chat, and every worker that asks for none is a
// terminal.

import { describe, expect, it } from 'vitest'
import { decideAgentLaunchMode } from '../../../agent-launch/agent-launch-mode'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { STRUCTURED_AGENT_RUNTIME_REGISTRATIONS } from '../../structured-agent-runtime-registrations'
import {
  decideWorkerStartMode,
  resolveWorkerStartModeOnHost
} from './orchestration-worker-start-mode'
import { MERCURY_SUPERVISOR_AGENT } from '../../../../shared/mercury-profiles'

const REGISTERED_AGENTS = STRUCTURED_AGENT_RUNTIME_REGISTRATIONS.map(
  ({ definition }) => definition.agent
).filter(isTuiAgent)

describe('a worker for a registered native-chat agent', () => {
  it('covers every registered agent, the ACP and Pi agents included', () => {
    // only Quirky starts the Mercury supervisor, for the Avatar and Bots, so no worker runs on it
    const workerAgents = STRUCTURED_AGENT_RUNTIME_REGISTRATIONS.filter(
      ({ definition }) => definition.agent !== MERCURY_SUPERVISOR_AGENT
    )
    expect(REGISTERED_AGENTS).toHaveLength(workerAgents.length)
    expect(REGISTERED_AGENTS).not.toContain(MERCURY_SUPERVISOR_AGENT)
    expect(REGISTERED_AGENTS).toEqual(expect.arrayContaining(['grok', 'opencode', 'omp', 'pi']))
  })

  it.each(REGISTERED_AGENTS)('starts %s structured when asked for a chat', async (agent) => {
    const mode = decideWorkerStartMode({ params: { agent, surface: 'chat' } })
    expect(mode).toMatchObject({ mode: 'structured', reason: 'requested' })
    expect(decideAgentLaunchMode({ placement: { agent }, surface: 'chat' })).toMatchObject({
      mode: 'structured'
    })
    const host = { getStructuredAgentSessionCreateSupport: async () => ({ supported: true }) }
    expect(await resolveWorkerStartModeOnHost(host, mode, 'wt-1', agent)).toMatchObject({
      mode: 'structured'
    })
  })

  it('refuses a chat worker when the host refuses that agent here', async () => {
    const mode = decideWorkerStartMode({ params: { agent: 'opencode', surface: 'chat' } })
    const host = {
      getStructuredAgentSessionCreateSupport: async () => ({
        supported: false,
        reason: 'agent' as const
      })
    }
    await expect(resolveWorkerStartModeOnHost(host, mode, 'wt-1', 'opencode')).rejects.toThrow(
      "Chat can't start here: the execution host cannot create one here."
    )
  })

  it('refuses a chat worker or generic chat on the Mercury supervisor before anything is created', () => {
    expect(() =>
      decideWorkerStartMode({ params: { agent: MERCURY_SUPERVISOR_AGENT, surface: 'chat' } })
    ).toThrow("Chat can't start here: this agent has no structured session.")
    expect(() =>
      decideAgentLaunchMode({ placement: { agent: MERCURY_SUPERVISOR_AGENT }, surface: 'chat' })
    ).toThrow(/no structured session/)
  })

  it('refuses a chat worker for an agent with no native chat', () => {
    expect(() => decideWorkerStartMode({ params: { agent: 'gemini', surface: 'chat' } })).toThrow(
      "Chat can't start here: this agent has no structured session."
    )
  })

  it('starts every registered agent as a terminal worker when no chat is asked for', () => {
    for (const agent of REGISTERED_AGENTS) {
      expect(decideWorkerStartMode({ params: { agent } })).toMatchObject({
        mode: 'terminal',
        preferred: 'terminal',
        reason: 'user_default'
      })
    }
  })
})

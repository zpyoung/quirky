import { describe, expect, it } from 'vitest'
import type { AgentHookEventPayload } from './agent-hook-listener/listener-event'
import { transitionHookPresence } from './agent-hook-presence-transition'

const owner: AgentHookEventPayload = {
  paneKey: 'pane',
  connectionId: null,
  worktreeId: 'workspace',
  payload: { agentType: 'claude', state: 'working', prompt: '' },
  agentPresence: { agent: 'claude' }
}
const root = { platform: 'darwin' as const, pid: 410, startTime: 'root-start' }
const child = { platform: 'darwin' as const, pid: 420, startTime: 'child-start' }

function hooks(process = root): AgentHookEventPayload {
  return {
    ...owner,
    agentPresence: { agent: 'claude', process },
    providerSession: { key: 'session_id', id: 'conversation' }
  }
}

describe('processless Claude status owner', () => {
  it('accepts a proven live root without letting inherited child hooks change it', () => {
    const nested = transitionHookPresence(hooks(child), owner)
    expect(nested?.agentPresence?.process).toBeUndefined()
    const attributed = transitionHookPresence(hooks(), nested, true)
    expect(attributed?.agentPresence).toEqual({
      agent: 'claude',
      process: root,
      session: 'conversation',
      sessionOwner: true
    })
    const childExit = {
      ...hooks(child),
      agentPresence: { agent: 'claude', process: child, ended: true as const }
    }
    expect(transitionHookPresence(childExit, attributed)).toBeUndefined()
    const rootExit = {
      ...hooks(),
      agentPresence: { agent: 'claude', process: root, ended: true as const }
    }
    expect(transitionHookPresence(rootExit, attributed)?.agentPresence?.ended).toBe(true)
  })
})

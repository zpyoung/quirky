import { describe, expect, it } from 'vitest'
import { AgentLaunch, AgentLaunchReplay } from './agent-launch-params'
import { computeAgentLaunchFingerprint } from '../agent-launch-operation'

const TARGET = { kind: 'existing', worktree: 'id:wt-1' }
const OPERATION_ID = '1760000000000-0123456789abcdef0123456789abcdef'
const CODEX_SESSION = 'codex_9b1deb4d_3b7d_4bad_9bdd_2b0d7b3dcb6d'

describe('agent.launch with agent: chat', () => {
  it('normalizes a chat with an engine into the engine plus surface chat', () => {
    const parsed = AgentLaunch.parse({ agent: 'chat', engine: 'claude', target: TARGET })
    expect(parsed).toMatchObject({ agent: 'claude', surface: 'chat' })
    expect(parsed).not.toHaveProperty('engine')
  })

  it('leaves a chat with no engine for the host to resolve', () => {
    const parsed = AgentLaunch.parse({ agent: 'chat', target: TARGET })
    expect(parsed).toMatchObject({ agent: 'chat', surface: 'chat' })
  })

  it('reads the same launch from the engine-plus-surface form', () => {
    const provider = AgentLaunch.parse({ agent: 'chat', engine: 'claude', target: TARGET })
    const engineForm = AgentLaunch.parse({ agent: 'claude', surface: 'chat', target: TARGET })
    expect(provider).toEqual(engineForm)
    expect(computeAgentLaunchFingerprint(provider)).toBe(computeAgentLaunchFingerprint(engineForm))
  })

  it('normalizes on the replay method too, which still requires an operation id', () => {
    expect(
      AgentLaunchReplay.parse({
        agent: 'chat',
        engine: 'codex',
        target: TARGET,
        operationId: OPERATION_ID
      })
    ).toMatchObject({ agent: 'codex', surface: 'chat', operationId: OPERATION_ID })
    expect(
      AgentLaunchReplay.safeParse({ agent: 'chat', engine: 'codex', target: TARGET }).success
    ).toBe(false)
  })

  it('refuses a chat that also asks for a terminal', () => {
    expect(
      AgentLaunch.safeParse({ agent: 'chat', surface: 'terminal', target: TARGET }).success
    ).toBe(false)
    expect(
      AgentLaunch.safeParse({
        agent: 'chat',
        engine: 'claude',
        surface: 'terminal',
        target: TARGET
      }).success
    ).toBe(false)
  })

  it('refuses an engine beside an agent that is not chat', () => {
    expect(
      AgentLaunch.safeParse({ agent: 'claude', engine: 'codex', target: TARGET }).success
    ).toBe(false)
  })

  it('refuses an engine that is not an agent Quirky can launch', () => {
    expect(
      AgentLaunch.safeParse({ agent: 'chat', engine: 'not-an-agent', target: TARGET }).success
    ).toBe(false)
    expect(AgentLaunch.safeParse({ agent: 'chat', engine: 'chat', target: TARGET }).success).toBe(
      false
    )
  })

  it('still refuses an agent Quirky cannot launch', () => {
    expect(AgentLaunch.safeParse({ agent: 'not-an-agent', target: TARGET }).success).toBe(false)
  })

  it('checks a reserved session id against the engine of a chat', () => {
    expect(
      AgentLaunch.safeParse({
        agent: 'chat',
        engine: 'codex',
        sessionId: CODEX_SESSION,
        target: TARGET
      }).success
    ).toBe(true)
    expect(
      AgentLaunch.safeParse({
        agent: 'chat',
        engine: 'claude',
        sessionId: CODEX_SESSION,
        target: TARGET
      }).success
    ).toBe(false)
  })

  it('leaves the session id of an engine-less chat to be checked once the host picks one', () => {
    expect(
      AgentLaunch.safeParse({ agent: 'chat', sessionId: CODEX_SESSION, target: TARGET }).success
    ).toBe(true)
  })
})

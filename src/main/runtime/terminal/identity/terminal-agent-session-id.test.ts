import { describe, expect, it } from 'vitest'
import { terminalAgentSessionId } from './terminal-agent-session-id'

const launch = {
  connected: true,
  launchAgent: 'codex' as const,
  launchToken: 'token-1',
  incarnationId: 'incarnation-1',
  launchIncarnationId: 'incarnation-1'
}

describe('terminal agent session address', () => {
  it('names a connected pane by its verified launch and nothing a title or process could guess', () => {
    const id = terminalAgentSessionId(launch)
    expect(id).toMatch(/^pty_agent_[a-f0-9]{64}$/)
    expect(terminalAgentSessionId({ ...launch, launchAgent: 'claude' })).toBe(id)
  })

  it('changes when the process or the launch is replaced in the same pane', () => {
    const id = terminalAgentSessionId(launch)
    const replaced = { incarnationId: 'incarnation-2', launchIncarnationId: 'incarnation-2' }
    expect(terminalAgentSessionId({ ...launch, ...replaced })).not.toBe(id)
    expect(terminalAgentSessionId({ ...launch, launchToken: 'token-2' })).not.toBe(id)
  })

  it.each([
    ['no pane record', undefined],
    ['a disconnected pane', { ...launch, connected: false }],
    ['a pane Quirky did not launch an agent in', { ...launch, launchAgent: null }],
    ['a pane with no launch token', { ...launch, launchToken: null }],
    ['a pane with no incarnation', { ...launch, incarnationId: null }],
    ['a launch from an earlier process', { ...launch, incarnationId: 'incarnation-2' }]
  ])('gives %s no address', (_label, pty) => {
    expect(terminalAgentSessionId(pty)).toBeUndefined()
  })
})

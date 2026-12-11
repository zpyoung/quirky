import { describe, expect, it } from 'vitest'
import { PiRpcContextUsage } from './rpc-context-usage'
import { PiRpcMessages } from './rpc-messages'

function toolBody(events: ReturnType<PiRpcMessages['tool']>): unknown {
  const event = events[0]
  return event && 'body' in event ? event.body : undefined
}

function frame(type: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { type, toolCallId: 'call-1', toolName: 'bash', args: { command: 'ls' }, ...extra }
}

describe('Pi tool timing at host receipt', () => {
  it('closes the interval it saw start and keeps the start through updates', () => {
    const messages = new PiRpcMessages('generation', new PiRpcContextUsage())
    expect(toolBody(messages.tool(frame('tool_execution_start'), 1_000))).toMatchObject({
      timing: { startedAt: 1_000 }
    })
    expect(toolBody(messages.tool(frame('tool_execution_update'), 1_200))).toMatchObject({
      timing: { startedAt: 1_000 }
    })
    expect(
      toolBody(messages.tool(frame('tool_execution_end', { result: { content: [] } }), 1_400))
    ).toMatchObject({ state: 'completed', timing: { startedAt: 1_000, completedAt: 1_400 } })
  })

  it('invents no start for a call whose start it never saw', () => {
    const messages = new PiRpcMessages('generation', new PiRpcContextUsage())
    const body = toolBody(
      messages.tool(frame('tool_execution_end', { result: { content: [] } }), 1_400)
    )
    expect(body).toMatchObject({ state: 'completed' })
    expect(body).not.toHaveProperty('timing')
  })

  it('times a repeated call id after a reset from its own start', () => {
    const messages = new PiRpcMessages('generation', new PiRpcContextUsage())
    messages.tool(frame('tool_execution_start'), 1_000)
    messages.reset()
    messages.tool(frame('tool_execution_start'), 5_000)
    expect(
      toolBody(messages.tool(frame('tool_execution_end', { result: { content: [] } }), 5_300))
    ).toMatchObject({ timing: { startedAt: 5_000, completedAt: 5_300 } })
  })
})

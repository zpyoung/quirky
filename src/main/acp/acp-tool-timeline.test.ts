import { describe, expect, it } from 'vitest'
import type { AgentJournalToolCallItem } from '../../shared/agent-session-journal-types'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'
import { GENERIC_ACP_DIALECT } from './acp-dialects/acp-dialect'
import { AcpToolTimeline } from './acp-tool-timeline'
import type { ToolCallUpdate } from './generated/acp-protocol.generated'

function toolBody(events: ProviderTimelineEvent[]): AgentJournalToolCallItem {
  const event = events[0]
  if (!event || !('body' in event) || event.body?.kind !== 'tool-call') {
    throw new Error('Missing tool-call body')
  }
  return event.body
}

function textContent(text: string): ToolCallUpdate['content'] {
  return [{ type: 'content', content: { type: 'text', text } }]
}

describe('AcpToolTimeline', () => {
  it('keeps same-id calls on different threads apart', () => {
    const timeline = new AcpToolTimeline()
    const root = { thread: 'thread-root', turn: 'turn-root' }
    const sub = { thread: 'thread-sub', turn: 'turn-sub' }

    const rootOpen = timeline.translate(
      {
        toolCallId: 'call-1',
        title: 'Root tool',
        name: 'root_tool',
        status: 'pending',
        rawInput: { command: 'root' }
      },
      GENERIC_ACP_DIALECT,
      root,
      1000
    )
    expect(rootOpen[0]?.type).toBe('item.open')
    expect(toolBody(rootOpen)).toMatchObject({
      name: 'root_tool',
      input: { command: 'root' },
      timing: { startedAt: 1000 }
    })

    // The subagent thread reuses the call id: it opens its own call, not a root revision.
    const subOpen = timeline.translate(
      {
        toolCallId: 'call-1',
        title: 'Sub tool',
        status: 'pending',
        rawInput: { command: 'sub' }
      },
      GENERIC_ACP_DIALECT,
      sub,
      2000
    )
    expect(subOpen[0]?.type).toBe('item.open')
    expect(subOpen[0]).toMatchObject({ join: { thread: 'thread-sub' } })
    expect(toolBody(subOpen)).toMatchObject({
      name: 'Sub tool',
      input: { command: 'sub' },
      timing: { startedAt: 2000 }
    })

    timeline.translate(
      { toolCallId: 'call-1', status: 'in_progress', content: textContent('root out') },
      GENERIC_ACP_DIALECT,
      root,
      1100
    )
    timeline.translate(
      { toolCallId: 'call-1', status: 'in_progress', content: textContent('sub out') },
      GENERIC_ACP_DIALECT,
      sub,
      2100
    )

    // Partial updates supply neither input nor output: each thread keeps its own whole values.
    const rootPartial = timeline.translate(
      { toolCallId: 'call-1', status: 'in_progress' },
      GENERIC_ACP_DIALECT,
      root,
      1200
    )
    expect(rootPartial[0]?.type).toBe('item.update')
    expect(toolBody(rootPartial)).toMatchObject({
      input: { command: 'root' },
      output: { head: 'root out' },
      timing: { startedAt: 1000 }
    })

    const subPartial = timeline.translate(
      { toolCallId: 'call-1', status: 'in_progress' },
      GENERIC_ACP_DIALECT,
      sub,
      2200
    )
    expect(toolBody(subPartial)).toMatchObject({
      input: { command: 'sub' },
      output: { head: 'sub out' },
      timing: { startedAt: 2000 }
    })

    const rootClose = timeline.translate(
      { toolCallId: 'call-1', status: 'completed' },
      GENERIC_ACP_DIALECT,
      root,
      3000
    )
    expect(rootClose[0]?.type).toBe('item.close')
    expect(toolBody(rootClose)).toMatchObject({
      state: 'completed',
      input: { command: 'root' },
      output: { head: 'root out' },
      timing: { startedAt: 1000, completedAt: 3000 }
    })

    const subClose = timeline.translate(
      { toolCallId: 'call-1', status: 'completed' },
      GENERIC_ACP_DIALECT,
      sub,
      4000
    )
    expect(toolBody(subClose)).toMatchObject({
      state: 'completed',
      input: { command: 'sub' },
      output: { head: 'sub out' },
      timing: { startedAt: 2000, completedAt: 4000 }
    })

    expect(timeline.turn('call-1', 'thread-root')).toBe('turn-root')
    expect(timeline.turn('call-1', 'thread-sub')).toBe('turn-sub')
    // Unscoped, the two turns disagree: no turn is borrowed from the other thread.
    expect(timeline.turn('call-1')).toBeUndefined()

    timeline.end('turn-root')
    expect(timeline.turn('call-1', 'thread-root')).toBe('turn-root')
    expect(timeline.turn('call-1', 'thread-sub')).toBe('turn-sub')
    expect(timeline.turn('call-1')).toBeUndefined()
  })
})

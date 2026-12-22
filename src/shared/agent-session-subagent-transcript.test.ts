import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_HISTORY_MAX_LIMIT } from './agent-session-wire'
import {
  SUBAGENT_TRANSCRIPT_MAX_ROLE_LENGTH,
  subagentTranscriptFrameSchema,
  subagentTranscriptParamsSchema
} from './agent-session-subagent-transcript'

describe('subagent transcript shapes', () => {
  it('bounds the run id and takes no other parameter', () => {
    const params = { sessionId: 's', runId: 'r'.repeat(128) }
    expect(subagentTranscriptParamsSchema.parse(params)).toEqual(params)
    for (const override of [{ runId: '' }, { runId: 'r'.repeat(129) }, { extra: 1 }]) {
      expect(subagentTranscriptParamsSchema.safeParse({ ...params, ...override }).success).toBe(
        false
      )
    }
  })

  const entries = (messages: { role: string; text: string }[]) => {
    const frame = subagentTranscriptFrameSchema.parse({ type: 'entries', reset: true, messages })
    return frame.type === 'entries' ? frame.messages : []
  }

  it('cuts a long role and keeps the frame', () => {
    expect(entries([{ role: 'r'.repeat(10_000), text: 'hi' }])).toEqual([
      { role: 'r'.repeat(SUBAGENT_TRANSCRIPT_MAX_ROLE_LENGTH), text: 'hi' }
    ])
  })

  it('takes only the newest messages of an oversized frame', () => {
    const sent = Array.from({ length: AGENT_SESSION_HISTORY_MAX_LIMIT + 3 }, (_, index) => ({
      role: 'assistant',
      text: `${index}`
    }))

    expect(entries(sent)).toEqual(sent.slice(3))
  })

  it('reads the three frames and nothing else', () => {
    for (const frame of [
      { type: 'entries', reset: true, messages: [{ role: 'user', text: 'hi', at: 1 }] },
      { type: 'streaming', text: 'typing' },
      { type: 'ended', reason: 'session-closed' }
    ]) {
      expect(subagentTranscriptFrameSchema.parse(frame)).toEqual(frame)
    }
    for (const frame of [
      { type: 'entries', messages: [] },
      { type: 'ended', reason: 'lost' }
    ]) {
      expect(subagentTranscriptFrameSchema.safeParse(frame).success).toBe(false)
    }
  })
})

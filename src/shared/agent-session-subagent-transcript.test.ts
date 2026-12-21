import { describe, expect, it } from 'vitest'
import {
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

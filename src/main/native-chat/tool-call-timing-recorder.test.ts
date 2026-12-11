import { describe, expect, it } from 'vitest'
import { ToolCallTimingRecorder } from './tool-call-timing-recorder'

describe('ToolCallTimingRecorder', () => {
  it('times the same provider call id separately for each producer-scoped key', () => {
    const recorder = new ToolCallTimingRecorder()
    recorder.started('root\u0000call-1', 1_000)
    recorder.started('child\u0000call-1', 3_000)
    expect(recorder.completed('child\u0000call-1', 3_500)).toEqual({
      startedAt: 3_000,
      completedAt: 3_500
    })
    expect(recorder.completed('root\u0000call-1', 4_000)).toEqual({
      startedAt: 1_000,
      completedAt: 4_000
    })
  })

  it('gives a terminal-only call no interval', () => {
    expect(new ToolCallTimingRecorder().completed('call-1', 1_000)).toBeUndefined()
  })

  it('keeps the first start when the call is seen running again', () => {
    const recorder = new ToolCallTimingRecorder()
    recorder.started('call-1', 1_000)
    expect(recorder.started('call-1', 2_000)).toEqual({ startedAt: 1_000 })
  })
})

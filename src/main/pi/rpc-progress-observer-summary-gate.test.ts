// The summary gate on the progress observer: while observation is off, nothing is retained
// and no summary listener fires; turning back on resumes from the retained window's end.

import { describe, expect, it } from 'vitest'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { PiRpcProgressObserver } from './rpc-progress-observer'

function frame(partial: Record<string, unknown>): JsonlRpcRecord {
  return partial as JsonlRpcRecord
}

function bash(
  observer: PiRpcProgressObserver,
  id: string,
  command: string,
  failed: boolean,
  at: number
): void {
  observer.tool(
    frame({ type: 'tool_execution_start', toolCallId: id, toolName: 'bash', args: { command } }),
    at
  )
  observer.tool(
    frame({
      type: 'tool_execution_end',
      toolCallId: id,
      toolName: 'bash',
      isError: failed,
      result: { content: [{ type: 'text', text: failed ? '2 failing tests' : 'ok' }] }
    }),
    at + 1
  )
}

describe('summary gate', () => {
  it('retains nothing and calls no listener while gated off, then resumes when re-enabled', () => {
    let on = false
    const heard: number[] = []
    const observer = new PiRpcProgressObserver('session-1', {
      workspacePath: '/host/folder',
      enabled: () => on,
      onEvent: () => heard.push(1)
    })
    bash(observer, 'gated-1', 'npm test', true, 10)
    expect(observer.isEnabled()).toBe(false)
    expect(observer.events()).toEqual([])
    expect(heard).toEqual([])
    on = true
    bash(observer, 'gated-2', 'npm test', true, 20)
    expect(observer.isEnabled()).toBe(true)
    expect(observer.events()).toHaveLength(1)
    expect(heard.length).toBeGreaterThan(0)
  })
})

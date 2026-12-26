import { describe, expect, it } from 'vitest'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { PiRpcProgressObserver } from './rpc-progress-observer'

const SECRET = 'sk-secret-token-value'

function frame(partial: Record<string, unknown>): JsonlRpcRecord {
  return partial as JsonlRpcRecord
}

function bash(
  observer: PiRpcProgressObserver,
  id: string,
  command: string,
  failed: boolean,
  at: number
) {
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

describe('PiRpcProgressObserver', () => {
  it('flags identical failing commands and never keeps the command text', () => {
    const observer = new PiRpcProgressObserver('session-1')
    bash(observer, 'c1', `pnpm test ${SECRET}`, true, 1)
    bash(observer, 'c2', `pnpm test ${SECRET}`, true, 10)
    bash(observer, 'c3', `pnpm test ${SECRET}`, true, 20)
    expect(observer.findings().map(({ pattern }) => pattern)).toEqual(['identical-failure-retry'])
    expect(JSON.stringify(observer.events())).not.toContain(SECRET)
    expect(JSON.stringify(observer.findings())).not.toContain(SECRET)
  })

  it('does not flag a retry after an edit changed the source', () => {
    const observer = new PiRpcProgressObserver('session-1')
    bash(observer, 'c1', 'pnpm test', true, 1)
    bash(observer, 'c2', 'pnpm test', true, 10)
    observer.tool(
      frame({
        type: 'tool_execution_start',
        toolCallId: 'e1',
        toolName: 'edit',
        args: { path: 'src/a.ts', edits: [{ oldText: 'x', newText: 'y' }] }
      }),
      20
    )
    observer.tool(
      frame({
        type: 'tool_execution_end',
        toolCallId: 'e1',
        toolName: 'edit',
        isError: false,
        result: {
          content: [{ type: 'text', text: 'Successfully replaced 1 block(s) in src/a.ts.' }]
        }
      }),
      21
    )
    bash(observer, 'c3', 'pnpm test', true, 30)
    expect(observer.findings()).toEqual([])
  })

  it('flags unchanged rereads but not a reread after the file changed', () => {
    const observer = new PiRpcProgressObserver('session-1')
    const read = (id: string, text: string, at: number) => {
      observer.tool(
        frame({
          type: 'tool_execution_start',
          toolCallId: id,
          toolName: 'read',
          args: { path: 'src/a.ts' }
        }),
        at
      )
      observer.tool(
        frame({
          type: 'tool_execution_end',
          toolCallId: id,
          toolName: 'read',
          isError: false,
          result: { content: [{ type: 'text', text }] }
        }),
        at + 1
      )
    }
    read('r1', 'line one', 1)
    read('r2', 'line one', 10)
    read('r3', 'line one', 20)
    expect(observer.findings().map(({ pattern }) => pattern)).toEqual(['unchanged-read'])
    const changed = new PiRpcProgressObserver('session-1')
    const readChanged = (id: string, text: string, at: number) => {
      changed.tool(
        frame({
          type: 'tool_execution_start',
          toolCallId: id,
          toolName: 'read',
          args: { path: 'src/a.ts' }
        }),
        at
      )
      changed.tool(
        frame({
          type: 'tool_execution_end',
          toolCallId: id,
          toolName: 'read',
          isError: false,
          result: { content: [{ type: 'text', text }] }
        }),
        at + 1
      )
    }
    readChanged('r1', 'line one', 1)
    readChanged('r2', 'line one', 10)
    readChanged('r3', 'line two', 20)
    expect(changed.findings()).toEqual([])
  })

  it('starts a fresh window on a new user request', () => {
    const observer = new PiRpcProgressObserver('session-1')
    bash(observer, 'c1', 'pnpm test', true, 1)
    bash(observer, 'c2', 'pnpm test', true, 10)
    observer.newObjective()
    bash(observer, 'c3', 'pnpm test', true, 20)
    expect(observer.findings()).toEqual([])
  })

  it('ignores malformed frames without throwing', () => {
    const observer = new PiRpcProgressObserver('session-1')
    expect(() => observer.tool(frame({ type: 'tool_execution_start' }), 1)).not.toThrow()
    expect(observer.findings()).toEqual([])
  })
})

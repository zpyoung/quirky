import { describe, expect, it } from 'vitest'
import {
  matchProgressEvents,
  type ProgressMatchEvent
} from '../../packages/plugin-sdk/progress-matcher'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import { PiRpcProgressObserver } from './rpc-progress-observer'
import { summarizeProgress } from './rpc-progress-summary'

const COMMAND = 'a'.repeat(64)
const SIGNATURE = 'b'.repeat(64)

function failedCall(id: string, at: number, scope = 'scope-a'): ProgressMatchEvent {
  return {
    id,
    kind: 'command',
    scope,
    actor: 'agent',
    at,
    attempt: 'attempt-1',
    input: 'input-a',
    command: COMMAND,
    approach: null,
    outcome: 'failed',
    errorSignature: SIGNATURE,
    materialChange: false,
    checkDelta: 'unknown',
    costUsd: null,
    intent: null,
    phase: null
  }
}

function recoveredCall(id: string, at: number): ProgressMatchEvent {
  // Same input and command succeeding is the relevant success that recovers the
  // identical-failure finding; a source change on the same call would clear the
  // run first (mere change is not a recovery, exercised below).
  return {
    ...failedCall(id, at),
    outcome: 'succeeded',
    errorSignature: null,
    materialChange: false
  }
}

function changedCall(id: string, at: number): ProgressMatchEvent {
  return {
    ...failedCall(id, at),
    outcome: 'succeeded',
    errorSignature: null,
    input: 'input-b',
    materialChange: true
  }
}

const idle = {
  context: { windowTokens: null, usedTokens: null, cacheReadTokens: null, cacheWriteTokens: null },
  spend: { usd: null, unpricedMessages: true }
}

describe('summarizeProgress', () => {
  it('reports a recovered stall with its evidence and last meaningful change', () => {
    const events = [
      failedCall('e1', 10),
      failedCall('e2', 20),
      failedCall('e3', 30),
      recoveredCall('e4', 40),
      changedCall('e5', 50)
    ]
    const summary = summarizeProgress({
      events,
      result: matchProgressEvents(events),
      objective: 0,
      ...idle,
      capturedAt: 50
    })
    expect(summary.totals).toMatchObject({ calls: 5, failed: 3, recovered: 1 })
    expect(summary.findings[0]).toMatchObject({
      pattern: 'identical-failure-retry',
      status: 'recovered'
    })
    expect(summary.attempts[0]?.lastMeaningfulChangeAt).toBe(50)
    expect(summary.findings[0]?.evidenceEvents).toHaveLength(3)
    expect(summary.findings[0]?.evidenceEvents[0]).toMatchObject({ id: 'e1', outcome: 'failed' })
    expect(summary.findings[0]?.evidenceTotal).toBe(3)
    // No pricing is unknown, never zero.
    expect(summary.spend.usd).toBeNull()
    expect(summary.spend.unpricedMessages).toBe(true)
  })

  it('does not call a mere source change on the same command a recovery', () => {
    const events = [
      failedCall('e1', 10),
      failedCall('e2', 20),
      failedCall('e3', 30),
      { ...recoveredCall('e4', 40), materialChange: true }
    ]
    const summary = summarizeProgress({
      events,
      result: matchProgressEvents(events),
      objective: 0,
      ...idle,
      capturedAt: 50
    })
    expect(summary.totals).toMatchObject({ calls: 4, failed: 3, recovered: 0 })
    expect(summary.findings[0]?.status).not.toBe('recovered')
  })

  it('counts calls and failures over the full window while bounding attempts', () => {
    const events = Array.from({ length: 18 }, (_, index) =>
      failedCall(`e${index + 1}`, (index + 1) * 10, `scope-${index + 1}`)
    )
    const summary = summarizeProgress({
      events,
      result: matchProgressEvents(events),
      objective: 0,
      ...idle,
      capturedAt: 200
    })
    expect(summary.totals).toMatchObject({ calls: 18, failed: 18 })
    expect(summary.attempts).toHaveLength(16)
  })

  it('keeps an open stall redundant and partial coverage visible', () => {
    const events = [failedCall('e1', 10), failedCall('e2', 20), failedCall('e3', 30)]
    const summary = summarizeProgress({
      events,
      result: matchProgressEvents(events),
      objective: 0,
      ...idle,
      capturedAt: 50
    })
    expect(summary.totals.failed).toBe(3)
    expect(summary.totals.redundant).toBeGreaterThan(0)
    expect(summary.findings[0]?.status).toBe('open')
    expect(summary.attempts[0]?.lastMeaningfulChangeAt).toBeNull()
  })
})

describe('self-inspection exclusion', () => {
  function frame(partial: Record<string, unknown>): JsonlRpcRecord {
    return partial as JsonlRpcRecord
  }

  it('never lets inspection calls feed retry detectors', () => {
    const observer = new PiRpcProgressObserver('session-1', { workspacePath: '/host/folder' })
    for (const toolName of ['inspect_progress', 'inspect_cost', 'find_similar_runs']) {
      for (let index = 0; index !== 3; index += 1) {
        const id = `${toolName}-call-${index}`
        observer.tool(
          frame({ type: 'tool_execution_start', toolCallId: id, toolName, args: {} }),
          index * 10
        )
        observer.tool(
          frame({
            type: 'tool_execution_end',
            toolCallId: id,
            toolName,
            isError: true,
            result: { content: [{ type: 'text', text: 'same failure' }] }
          }),
          index * 10 + 1
        )
      }
    }
    expect(observer.events()).toEqual([])
    expect(observer.findings()).toEqual([])
  })
})

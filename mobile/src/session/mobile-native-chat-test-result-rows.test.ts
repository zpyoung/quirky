import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { selectMobileFoldedTestResults } from './mobile-native-chat-test-result-rows'

function item(
  itemId: string,
  body: AgentJournalRenderItem['body'],
  turnItemId?: string
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body,
    ...(turnItemId === undefined ? {} : { turnScope: { kind: 'turn' as const, turnItemId } })
  }
}

const test = (itemId: string, callId: string) =>
  item(itemId, { kind: 'test-result', callId, command: 'pnpm vitest run', state: 'failed' })

describe('selectMobileFoldedTestResults', () => {
  it("folds a result into its call by the call's provider id, or its item id when it has none", () => {
    const folded = selectMobileFoldedTestResults([
      item('call-1', {
        kind: 'tool-call',
        name: 'Bash',
        input: {},
        state: 'failed',
        callId: 'tu-1'
      }),
      test('t1', 'tu-1'),
      item('call-2', { kind: 'tool-call', name: 'Bash', input: {}, state: 'completed' }),
      test('t2', 'call-2'),
      test('t3', 'not-loaded')
    ])
    expect([...folded.rows]).toEqual(['t1', 't2'])
  })

  it('folds a result only into a call of its own turn when a later turn reuses the call id', () => {
    const bash = (itemId: string, turnItemId: string) =>
      item(
        itemId,
        { kind: 'tool-call', name: 'Bash', input: {}, state: 'failed', callId: 'call_0' },
        turnItemId
      )
    const result = (itemId: string, turnItemId: string) =>
      item(
        itemId,
        { kind: 'test-result', callId: 'call_0', command: 'pnpm vitest run', state: 'failed' },
        turnItemId
      )
    const folded = selectMobileFoldedTestResults([
      bash('c1', 'turn-1'),
      result('t1', 'turn-1'),
      result('t2', 'turn-2')
    ])
    expect([...folded.rows]).toEqual(['t1'])
    expect([...folded.callVerdicts.keys()]).toEqual(['c1'])
  })

  it("folds a result written after the owner's next message into its own turn's call (SC-5)", () => {
    const bash = (itemId: string, turnItemId: string) =>
      item(
        itemId,
        {
          kind: 'tool-call',
          name: 'Bash',
          input: { command: 'pytest || true' },
          state: 'completed',
          exitCode: 0,
          callId: 'toolu_1'
        },
        turnItemId
      )
    const folded = selectMobileFoldedTestResults([
      bash('c1', 'turn-1'),
      item('u2', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'and docs' }] }),
      item(
        't1',
        { kind: 'test-result', callId: 'toolu_1', command: 'pytest', state: 'failed', failed: 1 },
        'turn-1'
      ),
      bash('c2', 'turn-2')
    ])
    expect([...folded.rows]).toEqual(['t1'])
    expect([...folded.callVerdicts]).toEqual([['c1', { state: 'failed', failed: 1 }]])
  })

  it("carries a failed verdict to its call's item when the command exited 0 (SC-5)", () => {
    // `pytest || true` with one failed test: the host derives a failed verdict from the counts
    const pytest = (agentId?: string) => ({
      ...item('call-1', {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: 'pytest || true' },
        state: 'completed',
        exitCode: 0,
        callId: 'tu-1'
      }),
      ...(agentId === undefined ? {} : { agentId })
    })
    const verdict = item('t1', {
      kind: 'test-result',
      callId: 'tu-1',
      command: 'pytest || true',
      state: 'failed',
      failed: 1,
      passed: 4
    })
    expect(selectMobileFoldedTestResults([pytest(), verdict]).callVerdicts).toEqual(
      new Map([['call-1', { state: 'failed', failed: 1 }]])
    )
    // a subagent's call with the same id is not the root's result's call
    expect(selectMobileFoldedTestResults([pytest('T3'), verdict]).callVerdicts.size).toBe(0)
  })
})

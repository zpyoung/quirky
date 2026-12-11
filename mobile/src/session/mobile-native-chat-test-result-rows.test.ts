import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { selectMobileFoldedTestResults } from './mobile-native-chat-test-result-rows'

function item(itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId, revision: 1, sequence: 1, observedAt: 1, body }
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
    expect([...folded]).toEqual(['t1', 't2'])
  })
})

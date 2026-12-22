import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalAgentDataItem } from '../../../shared/agent-session-agent-data'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig,
  providerItemId,
  providerTurnItemId
} from './provider-timeline-assembler-test-support'

afterEach(closeProviderTimelineRigs)

const data = (head: string): AgentJournalAgentDataItem => ({
  kind: 'agent-data',
  key: 'status:todo',
  format: 'text',
  payload: { head, byteLength: head.length, digest: head, truncated: false }
})

describe('turn.revise', () => {
  it('marks only the open turn as the agent’s own, and keeps the mark through its end', async () => {
    const rig = await openProviderTimelineRig()
    const revise = (turn: string) =>
      rig.assembler.apply({ type: 'turn.revise', turn, startedBy: 'agent' })
    expect(revise('t1').dropped).toBe('no-turn')
    rig.assembler.apply({ type: 'turn.open', turn: 't1', at: 10 })
    const before = await rig.turn('t1')
    expect(revise('t2').dropped).toBe('turn-unknown')
    revise('t1')
    expect(await rig.turn('t1')).toEqual({ ...before, startedBy: 'agent' })
    rig.assembler.apply({ type: 'turn.end', at: 20, state: 'completed' })
    expect(revise('t1').dropped).toBe('no-turn')
    expect(await rig.turn('t1')).toMatchObject({ state: 'completed', startedBy: 'agent' })
  })
})

describe('a conversation-scoped item', () => {
  it('joins no turn and splits no message, whichever turn is open', async () => {
    const rig = await openProviderTimelineRig()
    const update = (head: string) =>
      rig.assembler.apply({
        type: 'item.update',
        item: 'agent-data:status:todo',
        scope: 'conversation',
        body: data(head)
      })
    rig.assembler.apply({ type: 'turn.open', turn: 't1', at: 10 })
    const reply = { stream: 'reply' }
    rig.assembler.apply({ type: 'text.delta', item: reply, channel: 'assistant', text: 'one ' })
    update('1')
    rig.assembler.apply({ type: 'text.delta', item: reply, channel: 'assistant', text: 'two' })
    update('2')
    const rows = await rig.rows()
    const messages = rows.filter((row) => row.body.kind === 'message')
    expect(messages).toHaveLength(1)
    expect(messages[0]?.turnScope).toEqual({
      kind: 'turn',
      turnItemId: providerTurnItemId('t1')
    })
    const saved = await rig.row(providerItemId('item', 'agent-data:status:todo'))
    expect(saved?.turnScope).toEqual(AGENT_JOURNAL_THREAD_SCOPE)
    expect(saved?.body).toEqual(data('2'))
  })
})

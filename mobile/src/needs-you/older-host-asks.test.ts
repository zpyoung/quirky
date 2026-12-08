import { describe, expect, it } from 'vitest'
import { avatarFloorPaneKey } from '../../../src/shared/avatar/avatar-floor-pane-key'
import { applyAskStreamFrame, EMPTY_ASK_REGISTRY_STATE } from '../ask/ask-registry-state'
import { olderHostAsks } from './older-host-asks'

function confirmEvent(askId: string, seq: number, paneKey: string, header: string) {
  return {
    type: 'event' as const,
    event: {
      seq,
      epoch: 'e1',
      askId,
      paneKey,
      worktreeId: null,
      status: 'registered' as const,
      origin: 'cli',
      createdAt: `2026-12-07T00:00:0${seq}.000Z`,
      spec: {
        questions: [{ id: 'allow', type: 'confirm', header, question: 'Run it?', required: true }]
      }
    }
  }
}

describe('olderHostAsks', () => {
  it("leaves out the avatar's floor holds, which the Avatar tab shows as cards", () => {
    const state = [
      confirmEvent('ask_hold', 1, avatarFloorPaneKey('sess-avatar'), 'The avatar needs you'),
      confirmEvent('ask_other', 2, 'tab-x:pane', 'Deploy?'),
      confirmEvent('ask_chat', 3, avatarFloorPaneKey('sess-other'), 'Run the migration?')
    ].reduce(applyAskStreamFrame, EMPTY_ASK_REGISTRY_STATE)

    expect(olderHostAsks('host-b', state).map((ask) => ask.askId)).toEqual([
      'ask_other',
      'ask_chat'
    ])
  })
})

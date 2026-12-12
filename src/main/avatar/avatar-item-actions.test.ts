import { describe, expect, it, vi } from 'vitest'
import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import { inboxItem } from './avatar-gate.test-fixture'
import { AvatarItemActionError } from './avatar-item-action-errors'
import { runItemAction, type AvatarItemActionRunner } from './avatar-item-actions'

const workflowOffer = inboxItem({
  kind: 'approval',
  holdKey: holdKeyOf({
    kind: 'issue-workflow',
    hostId: 'local',
    subject: { type: 'offer', offerId: 'wfo_1' }
  })
})

describe('runItemAction for a workflow approval', () => {
  it.each(['settle', 'user'] as const)(
    'refuses it as yours to the engine, never calling the host, when the avatar mode is %s',
    async (mode) => {
      const run = vi.fn<AvatarItemActionRunner>()

      const answered = runItemAction(run, workflowOffer, { optionId: 'approve' }, mode)

      await expect(answered).rejects.toBeInstanceOf(AvatarItemActionError)
      await expect(answered).rejects.toMatchObject({ reason: 'kind-is-yours' })
      expect(run).not.toHaveBeenCalled()
    }
  )
})

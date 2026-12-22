import { describe, expect, it, vi } from 'vitest'
import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import { inboxItem } from './avatar-gate.test-fixture'
import { AvatarItemActionError } from './avatar-item-action-errors'
import { runItemAction, type AvatarItemActionRunner } from './avatar-item-actions'

const holdKey = holdKeyOf({
  kind: 'plugin-approval',
  hostId: 'local',
  pluginKey: 'lab.probe',
  projectKey: 'project:p1',
  correlationId: 'corr-1'
})

describe('runItemAction for a plugin approval', () => {
  it.each([
    ['approval', 'settle'],
    ['approval', 'user'],
    ['reopened', 'settle'],
    ['reopened', 'user']
  ] as const)('refuses the %s kind in %s mode without calling the host', async (kind, mode) => {
    const run = vi.fn<AvatarItemActionRunner>()

    const answered = runItemAction(run, inboxItem({ kind, holdKey }), { optionId: 'approve' }, mode)

    await expect(answered).rejects.toBeInstanceOf(AvatarItemActionError)
    await expect(answered).rejects.toMatchObject({ reason: 'kind-is-yours' })
    expect(run).not.toHaveBeenCalled()
  })
})

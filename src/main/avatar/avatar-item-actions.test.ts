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

describe('runItemAction for a choice question', () => {
  const spec = {
    questions: [
      {
        id: 'watch',
        type: 'select',
        question: 'Which things should ShopScout watch for price drops?',
        options: [{ value: 'one_click', label: 'Ones I tap' }]
      }
    ]
  }
  const run = () =>
    vi.fn<AvatarItemActionRunner>(async (_hostId, method) =>
      method === 'ask.snapshot' ? { asks: [{ askId: 'ask_watch', spec }] } : { committed: true }
    )
  const item = inboxItem({ kind: 'ask', holdKey: 'ask:local:ask_watch' })

  // a bot's or a rule's answer runs in settle mode with no typed or approved words behind it
  it('refuses free text in settle mode and sends nothing', async () => {
    const host = run()
    await expect(
      runItemAction(host, item, { text: 'something else' }, 'settle')
    ).rejects.toMatchObject({ reason: 'answer-does-not-fit' })
    expect(host.mock.calls.map(([, method]) => method)).toEqual(['ask.snapshot'])
  })

  it('sends your own words as the answer when you typed or approved them', async () => {
    const host = run()
    await runItemAction(host, item, { text: 'only the ones I tap' }, 'settle', true)
    expect(host).toHaveBeenLastCalledWith('local', 'ask.answer', {
      askId: 'ask_watch',
      answers: { watch: { value: 'only the ones I tap', source: 'other' } },
      skipped: []
    })
  })
})

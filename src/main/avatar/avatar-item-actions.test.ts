import { describe, expect, it, vi } from 'vitest'
import { holdKeyOf } from '../../shared/avatar/avatar-hold-keys'
import { BLOCKED_OPERATION_HANDOFF_FIXTURE } from '../../shared/fork-heimdall/blocked-operation-handoff-fixture'
import { HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY } from '../../shared/fork-heimdall/capability'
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

describe('runItemAction for a loop at a cap', () => {
  const answer = async (pauseDetail?: string) => {
    const run = vi.fn<AvatarItemActionRunner>(async () => ({
      pauseReason: 'cap-cost',
      ...(pauseDetail ? { pauseDetail } : {}),
      config: { caps: { maxCostUsd: 5 } }
    }))
    const item = inboxItem({ kind: 'loop-cap', holdKey: 'loop:loop-1:cap-cost' })
    const failure = await runItemAction(run, item, { text: '2' }, 'user').then(
      () => null,
      (error: unknown) => error
    )
    return { failure, methods: run.mock.calls.map(([, method]) => method) }
  }

  it('does not raise a cost cap for unmeasured usage', async () => {
    const { failure, methods } = await answer('usage-unavailable')
    expect(failure).toMatchObject({ reason: 'cap-not-reached' })
    expect(methods).toEqual(['loops:get'])
  })

  it('raises a cost cap the loop has reached', async () => {
    expect(await answer()).toEqual({
      failure: null,
      methods: ['loops:get', 'loops:edit', 'loops:resume']
    })
  })
})

describe('runItemAction for a paused loop', () => {
  const answer = async (loop: object, mode: 'settle' | 'user') => {
    const run = vi.fn<AvatarItemActionRunner>(async () => loop)
    const item = inboxItem({ kind: 'loop-paused', holdKey: 'loop:loop-1:paused' })
    const failure = await runItemAction(run, item, { optionId: 'resume' }, mode).then(
      () => null,
      (error: unknown) => error
    )
    return { failure, resumed: run.mock.calls.some(([, method]) => method === 'loops:resume') }
  }
  const worse = { pauseReason: 'checkpoint-recovery' }

  it('leaves a question about its files to the loop, where the change can be seen', async () => {
    const asked = { ...worse, ownerDecisions: { pending: { id: 'decision-1' } } }
    for (const mode of ['settle', 'user'] as const) {
      expect(await answer(asked, mode)).toMatchObject({
        failure: { reason: 'decision-pending' },
        resumed: false
      })
    }
  })

  it('accepts a worse result only when a person does', async () => {
    expect(await answer(worse, 'settle')).toMatchObject({
      failure: { reason: 'kind-is-yours' },
      resumed: false
    })
    expect(await answer(worse, 'user')).toEqual({ failure: null, resumed: true })
    expect(await answer({ pauseReason: 'crashed' }, 'settle')).toEqual({
      failure: null,
      resumed: true
    })
  })

  it.each(['agent-did-not-stop', 'critic-rounds-used', 'critic-unavailable'])(
    'leaves a loop to a person when resuming gives their word on %s',
    async (pauseDetail) => {
      const loop = { pauseReason: 'no-progress', pauseDetail }
      expect(await answer(loop, 'settle')).toMatchObject({
        failure: { reason: 'kind-is-yours' },
        resumed: false
      })
      expect(await answer(loop, 'user')).toEqual({ failure: null, resumed: true })
    }
  )
})

describe('runItemAction for a loop paused for unmeasured usage', () => {
  it.each(['settle', 'user'] as const)(
    'does not resume it for a %s until someone says what to count',
    async (mode) => {
      const answer = async (unmeasured: object[]) => {
        const run = vi.fn<AvatarItemActionRunner>(async () => ({
          pauseReason: 'ask-before-next',
          pauseDetail: 'usage-unmeasured',
          budget: { unmeasured }
        }))
        const item = inboxItem({ kind: 'loop-paused', holdKey: 'loop:loop-1:paused' })
        return runItemAction(run, item, { optionId: 'resume' }, mode)
      }
      await expect(answer([{ operationId: 'op-1' }])).rejects.toMatchObject({
        reason: 'usage-unmeasured'
      })
      await expect(answer([])).resolves.toEqual(['loops:resume'])
    }
  )
})

describe('runItemAction for a watcher escalation on a host with guarded answers', () => {
  const operation = BLOCKED_OPERATION_HANDOFF_FIXTURE.afterTransfer
  const host = () =>
    vi.fn<AvatarItemActionRunner>(async (_hostId, method) => {
      switch (method) {
        case 'status.get':
          return { capabilities: [HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY] }
        case 'heimdall:blockedOperations':
          return { operations: [operation] }
        default:
          return { status: 'applied', operationId: 'avatar:itm_1', appliedAtMs: 1 }
      }
    })
  const item = (createdAt: number) =>
    inboxItem({
      kind: 'heimdall-escalation',
      holdKey: `heimdall:run-1:${operation.subjectId}`,
      createdAt
    })

  it('answers the occurrence that was open when the item was shown', async () => {
    const run = host()
    await runItemAction(run, item(3_000), { text: 'Use main.' }, 'user')
    expect(run).toHaveBeenLastCalledWith('local', 'heimdall:answerBlockedOperation', {
      target: { watcherId: 'run-1', connectionId: null, pairingRevision: null },
      command: expect.objectContaining({
        occurrenceId: operation.occurrenceId,
        expectedRevision: operation.revision
      })
    })
  })

  it('sends nothing for an item recorded before the waiting occurrence opened', async () => {
    const run = host()
    await expect(
      runItemAction(run, item(500), { text: 'Use main.' }, 'user')
    ).rejects.toMatchObject({ reason: 'escalation-gone' })
    expect(run.mock.calls.map(([, method]) => method)).toEqual([
      'status.get',
      'heimdall:blockedOperations'
    ])
  })
})

describe('runItemAction for a watcher escalation that only closes', () => {
  const item = inboxItem({
    kind: 'heimdall-escalation',
    holdKey: 'heimdall:run-1:esc_1',
    answerOptions: [{ id: 'dismiss', label: 'Dismiss' }]
  })

  it.each([' dismiss ', 'DISMISS'])('takes the typed label %j and calls nothing', async (text) => {
    const run = vi.fn<AvatarItemActionRunner>()

    await expect(runItemAction(run, item, { text }, 'user')).resolves.toEqual([])

    expect(run).not.toHaveBeenCalled()
  })

  it('refuses any other typed text', async () => {
    await expect(
      runItemAction(vi.fn(), item, { text: 'Dismiss it' }, 'user')
    ).rejects.toMatchObject({ reason: 'answer-does-not-fit' })
  })
})

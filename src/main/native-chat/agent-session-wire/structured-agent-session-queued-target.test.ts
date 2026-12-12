import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalApprovalItem
} from '../../../shared/agent-session-journal-types'
import { queueBatchSelection } from '../../../shared/agent-session-queue-batch'
import { SendParams } from '../../../shared/rpc-contract/structured-agent-session-params'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data'
import {
  createQueuedMessageTestRig,
  eventually,
  QUEUED_RIG_CALLER as CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/fixture/claude' }
const CLAUDE_PICK = { model: 'sonnet', effort: 'high' }
const resolveAccountHome = vi.fn(async () => CLAUDE_HOME)
let rig: QueuedMessageTestRig

beforeEach(async () => {
  resolveAccountHome.mockReset().mockResolvedValue(CLAUDE_HOME)
  rig = await createQueuedMessageTestRig({
    restartable: true,
    queuedHarnessSwitch: { resolveAccountHome, accountHomeResolves: async () => true }
  })
})
afterEach(() => rig.dispose())

async function cards() {
  const history = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!history.ok) {
    throw new Error('history refused')
  }
  return history.page.queuedMessages ?? []
}

async function pick(text: string, agent = 'claude', carried = CLAUDE_PICK) {
  const send = rig.send(text, undefined, { queuedAgent: agent, carried })
  expect(await send.result).toMatchObject({ ok: true, value: { queued: { messageId: send.id } } })
  return send.id
}

// A handoff is journalled pending before the adapter is called, so wait for that submission's own call.
async function dispatchOf(submissionId: string) {
  await eventually(() =>
    expect(rig.dispatch.mock.calls.some(([input]) => input.clientMessageId === submissionId)).toBe(
      true
    )
  )
  const input = rig.dispatch.mock.calls.find(
    ([candidate]) => candidate.clientMessageId === submissionId
  )?.[0]
  if (!input) {
    throw new Error(`missing dispatch for submission ${submissionId}`)
  }
  return input
}

it('keeps a target and choices through a text edit, moving the card and reopening', async () => {
  await rig.workingSend()
  const early = await pick('original')
  const later = await pick('second')
  const session = rig.host.collaboratorsForTests().sessions.get(SESSION)
  const fingerprint = session?.journal.queuedMessages.get(early)?.fingerprint
  if (!fingerprint) {
    throw new Error('missing queued fingerprint')
  }
  const update = { messageId: early, expectedBodyFingerprint: fingerprint, text: 'edited' }
  expect(
    await rig.host.queuedMessageUpdate(CALLER, {
      envelope: rig.envelope(update, 'agentSession.queuedMessageUpdate', hostTestOperationId()),
      ...update
    })
  ).toMatchObject({ ok: true, value: { status: 'updated' } })
  expect(
    await rig.host.queuedMessageMove({ sessionId: SESSION, messageId: later, toIndex: 0 })
  ).toEqual({ ok: true })
  await rig.restartHostProcess()
  const reopened = (await cards()).filter(
    ({ messageId }) => messageId === early || messageId === later
  )
  expect(reopened).toMatchObject([
    { messageId: later, agent: 'claude', options: CLAUDE_PICK },
    {
      messageId: early,
      agent: 'claude',
      options: CLAUDE_PICK,
      body: { blocks: [{ text: 'edited' }] }
    }
  ])
})

it('lets Send now wait for owed input and applies the picked options after the answer', async () => {
  const working = await rig.workingSend()
  const approval: AgentJournalApprovalItem = {
    kind: 'approval',
    title: 'Approve work',
    detail: 'Continue?',
    options: [{ id: 'allow', label: 'Allow' }],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
  const identity = { provider: 'codex' as const, threadId: THREAD, turnId: 'turn-live', ordinal: 1 }
  const events = rig.providerEvents()
  events.appendItem(identity, approval, { turnScope: AGENT_JOURNAL_THREAD_SCOPE })
  await rig.host.flushStreamedEvents(SESSION)
  const id = await pick('after you answer')
  expect(await rig.sendNow(id)).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  await rig.settleAccepted(working, 'done')
  expect(rig.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(resolveAccountHome).not.toHaveBeenCalled()
  expect(await rig.handoff(id)).toBeUndefined()
  events.appendItem(
    identity,
    {
      ...approval,
      resolution: {
        state: 'resolved',
        selectedOptionId: 'allow',
        resolvedBy: 'test',
        resolvedAt: Date.now()
      }
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await rig.host.flushStreamedEvents(SESSION)
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  expect(rig.store.getRecord(SESSION)).toMatchObject({
    provider: 'claude',
    accountHome: CLAUDE_HOME
  })
  expect(rig.dispatch.mock.lastCall?.[0]).toMatchObject({ executionOptions: CLAUDE_PICK })
  expect(rig.dispatch.mock.lastCall?.[0].body.blocks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ text: expect.stringContaining('after you answer') })
    ])
  )
})

it('does not hold the mutation lane during account lookup and drops a deleted pick', async () => {
  const lookup = Promise.withResolvers<typeof CLAUDE_HOME>()
  resolveAccountHome.mockReturnValueOnce(lookup.promise)
  const id = await pick('delete while looking up an account')
  try {
    await eventually(() => expect(resolveAccountHome).toHaveBeenCalledWith('claude'))
    expect(await rig.deleteQueued(id)).toMatchObject({ ok: true, value: { deleted: true } })
  } finally {
    lookup.resolve(CLAUDE_HOME)
  }
  await rig.host.flushStreamedEvents(SESSION)
  expect(rig.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(rig.dispatch).not.toHaveBeenCalled()
})

it('returns a pick when the host account lookup refuses and retries it on the chosen agent', async () => {
  resolveAccountHome.mockRejectedValueOnce(new Error('Sign in on this host'))
  const id = await pick('keep the draft')
  await eventually(async () =>
    expect(await cards()).toMatchObject([
      { messageId: id, agent: 'claude', state: 'returned', returnedReason: 'Sign in on this host' }
    ])
  )
  expect(rig.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(await rig.sendNow(id)).toMatchObject({ ok: true })
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(1))
  expect(rig.dispatch.mock.lastCall?.[0].executionOptions).toEqual(CLAUDE_PICK)
})

it('sends adjacent compatible groups in order and returns all originals of a refused group', async () => {
  const working = await rig.workingSend()
  const codexOpts = { model: 'gpt-6', effort: 'high' }
  const opusOpts = { model: 'opus', effort: 'high' }
  const first = await pick('first group a', 'codex', codexOpts)
  const firstB = await pick('first group b', 'codex', codexOpts)
  const refusedA = await pick('refused group a')
  const refusedB = await pick('refused group b')
  const differentModel = await pick('same agent, other model', 'claude', opusOpts)
  const backToCodex = await pick('not adjacent to the first group', 'codex', codexOpts)
  await rig.stop()
  await rig.settleAccepted(working, 'stopped')
  const queued = await cards()
  expect(queued).toMatchObject([
    { messageId: first, agent: 'codex', options: codexOpts },
    { messageId: firstB, agent: 'codex', options: codexOpts },
    { messageId: refusedA, agent: 'claude', options: CLAUDE_PICK },
    { messageId: refusedB, agent: 'claude', options: CLAUDE_PICK },
    { messageId: differentModel, agent: 'claude', options: opusOpts },
    { messageId: backToCodex, agent: 'codex', options: codexOpts }
  ])
  const entries = queueBatchSelection(SESSION, queued)
  if (!entries) {
    throw new Error('missing batch selection')
  }
  const batch = { entries }
  const params = {
    envelope: rig.envelope(batch, 'agentSession.queuedMessagesSendAll', hostTestOperationId()),
    ...batch
  }
  expect(await rig.host.queuedMessagesSendAll(CALLER, params)).toMatchObject({ ok: true })
  expect(await rig.host.queuedMessagesSendAll(CALLER, params)).toMatchObject({
    ok: true,
    replayed: true
  })
  await eventually(async () =>
    expect(await rig.handoff(first)).toMatchObject({
      dispatchState: 'pending',
      handedOverAt: expect.any(Number)
    })
  )
  const firstSubmission = await rig.handoffId(first)
  expect(await dispatchOf(firstSubmission)).toMatchObject({
    executionOptions: codexOpts,
    body: {
      blocks: [
        { text: 'Queued #1\n\nfirst group a' },
        { text: '\n\n---\n\nQueued #2\n\nfirst group b' }
      ]
    }
  })
  await rig.settleAccepted(firstSubmission, 'first group')
  await eventually(async () =>
    expect(await rig.handoff(refusedA)).toMatchObject({
      dispatchState: 'pending',
      handedOverAt: expect.any(Number)
    })
  )
  expect(rig.store.getRecord(SESSION)?.provider).toBe('claude')
  const refusedSubmission = await rig.handoffId(refusedA)
  const refusedDispatch = await dispatchOf(refusedSubmission)
  expect(refusedDispatch.executionOptions).toEqual(CLAUDE_PICK)
  // The switch to Claude owes this send a handoff in front of its words, handed over at dispatch
  // time; the journalled group itself keeps its two blocks, so only the head carries the prefix.
  const [refusedHead, refusedSecond] = refusedDispatch.body.blocks
  expect(refusedSecond).toEqual({
    type: 'text',
    text: '\n\n---\n\nQueued #2\n\nrefused group b'
  })
  expect(refusedHead?.type).toBe('text')
  if (refusedHead?.type === 'text') {
    expect(refusedHead.text.endsWith('\n\nQueued #1\n\nrefused group a')).toBe(true)
    expect(refusedHead.text).toContain('User: Queued #1\n\nfirst group a')
    expect(refusedHead.text).toContain('— switched Codex → Claude —')
  }
  expect(rig.dispatch.mock.calls.map(([input]) => input.clientMessageId)).toEqual([
    working,
    firstSubmission,
    refusedSubmission
  ])
  await rig.settleRejected(refusedSubmission, 'The provider refused this group')
  await eventually(async () =>
    expect(await cards()).toMatchObject([
      { messageId: refusedA, state: 'returned', body: { blocks: [{ text: 'refused group a' }] } },
      { messageId: refusedB, state: 'returned', body: { blocks: [{ text: 'refused group b' }] } },
      { messageId: differentModel, state: 'waiting' },
      { messageId: backToCodex, state: 'waiting' }
    ])
  )
})

it('does not accept an account path in a client pick', () => {
  const body = { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
  const params = {
    envelope: rig.envelope(
      { body, queuedAgent: 'claude' },
      'agentSession.send',
      hostTestOperationId()
    ),
    body,
    queuedAgent: 'claude'
  }
  expect(SendParams.safeParse(params).success).toBe(true)
  expect(SendParams.safeParse({ ...params, accountHome: '/client/account' }).success).toBe(false)
  expect(
    SendParams.safeParse({
      ...params,
      queuedAgent: { agent: 'claude', accountHome: '/client/account' }
    }).success
  ).toBe(false)
})

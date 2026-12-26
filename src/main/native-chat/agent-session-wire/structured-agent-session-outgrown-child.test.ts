// A child the chat outgrew is replaced before the next send: one that reported it is not signed in,
// so a sign-in made since reaches a new child, and one launched with a permission mode the chat no
// longer has, so the new mode reaches a new child.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session-failure-words'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session-mutation-envelope'
import {
  latestNativeChatUsageLimitCut,
  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
} from '../../../shared/native-chat-usage-limit-cut'
import {
  acceptedDispatch,
  createRestTestRig,
  foundRestTestChat,
  REST_TEST_CALLER as CALLER,
  REST_TEST_SESSION as SESSION,
  REST_TEST_THREAD,
  restTestSend,
  type RestTestRig
} from './structured-agent-session-rest-test-rig'
import {
  retireOutgrownStructuredAgentSessionChild,
  structuredAgentSessionChildReportedSignedOut
} from './structured-agent-session-outgrown-child'
import { claudeAndCodexDeclared } from './structured-agent-session-adapter-router-test-support'
import { structuredAgentSessionLaunchPermission } from './structured-agent-session-launch-permission'
import type { AgentChatPermissionMode } from '../../../shared/agent-chat-permission-mode'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { StructuredAgentSessionProviderChild } from './structured-agent-session-host-types'
import type {
  AgentJournalItemBody,
  AgentJournalTurnLifecycle
} from '../../../shared/agent-session-journal-types'
import type { AgentChildWorkView } from '../../../shared/agent-status-child-work-view'
import type { JournalItemLinkageVisitor } from '../agent-session-journal/journal-store-contracts'
import { AgentSessionPreSpawnError } from './structured-agent-session-adapter'

describe('a send after the agent said it is not signed in', () => {
  let rig: RestTestRig

  beforeEach(async () => {
    rig = await createRestTestRig()
  })

  afterEach(async () => {
    await rig.dispose()
  })

  const fence = () => rig.store.getRecord(SESSION)?.lease.runtimeFence ?? 1

  it('goes to a new agent, and the new agent is kept for the sends after it', async () => {
    await foundRestTestChat(rig)
    rig.adapter.dispatch.mockImplementationOnce(async () => ({
      state: 'rejected',
      ...agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), {
        surface: 'rejection'
      })
    }))
    expect((await rig.host.send(CALLER, restTestSend('signed out', fence()))).ok).toBe(true)
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    expect(rig.adapter.acquire).toHaveBeenCalledTimes(1)
    rig.adapter.closeSession.mockClear()

    expect((await rig.host.send(CALLER, restTestSend('signed in now', fence()))).ok).toBe(true)
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(3))
    expect(rig.adapter.closeSession).toHaveBeenCalledWith(SESSION)
    expect(rig.adapter.acquire).toHaveBeenCalledTimes(2)

    // The earlier child's report does not follow the new one.
    expect((await rig.host.send(CALLER, restTestSend('and again', fence()))).ok).toBe(true)
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(4))
    expect(rig.adapter.acquire).toHaveBeenCalledTimes(2)
  })

  it('keeps the agent after any other rejection', async () => {
    await foundRestTestChat(rig)
    rig.adapter.dispatch.mockImplementationOnce(async () => ({
      state: 'rejected',
      ...agentSessionFailureWords(agentSessionFailureFact('providerRejected'), {
        surface: 'rejection'
      })
    }))
    expect((await rig.host.send(CALLER, restTestSend('refused', fence()))).ok).toBe(true)
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    rig.adapter.dispatch.mockImplementation(async () => acceptedDispatch())

    expect((await rig.host.send(CALLER, restTestSend('next', fence()))).ok).toBe(true)
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(3))
    expect(rig.adapter.acquire).toHaveBeenCalledTimes(1)
  })
})

describe('a saved account moves the existing chat on the next send', () => {
  let rig: RestTestRig
  let selected: { variable: string; path: string } | null
  let usable: boolean
  const next = { variable: 'CODEX_HOME', path: '/protected/account-b/home' }

  beforeEach(async () => {
    selected = { variable: 'CODEX_HOME', path: '/home/dev/.codex' }
    usable = true
    rig = await createRestTestRig({
      chatAccounts: {
        resolve: () => selected,
        validate: async () => {
          if (!usable) {
            throw new AgentSessionPreSpawnError(new Error('No saved login'), {
              reason: 'notSignedIn'
            })
          }
        }
      }
    })
    await foundRestTestChat(rig)
  })

  afterEach(() => rig.dispose())

  it('proves a new owner for the same thread and never hands the next message to the old owner', async () => {
    const before = rig.store.getRecord(SESSION)!
    selected = next
    expect(rig.store.getRecord(SESSION)?.lease.runtimeFence).toBe(before.lease.runtimeFence)
    expect((await rig.host.send(CALLER, restTestSend('next', before.lease.runtimeFence))).ok).toBe(
      true
    )
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    const after = rig.store.getRecord(SESSION)!
    expect(after.lease.runtimeFence).toBeGreaterThan(before.lease.runtimeFence)
    expect(after.launchedAccount).toMatchObject({ fence: after.lease.runtimeFence, home: next })
    expect(after.accountHome).toEqual(before.accountHome)
    expect(after.location).toEqual(before.location)
    expect(after.providerHandleChain.at(-1)?.handle.nativeId).toBe(
      before.providerHandleChain.at(-1)?.handle.nativeId
    )
    expect(rig.adapter.dispatch.mock.lastCall?.[0].fence).toBe(after.lease.runtimeFence)
  })

  it('does not stop the old owner or deliver on it when the replacement login is missing', async () => {
    const before = rig.store.getRecord(SESSION)!
    selected = next
    usable = false
    const send = restTestSend('do not deliver on account a', before.lease.runtimeFence)
    expect((await rig.host.send(CALLER, send)).ok).toBe(true)
    await vi.waitFor(async () => {
      const history = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
      expect(
        history.ok &&
          history.page.items.some(
            ({ body }) => body.kind === 'status' && body.failure?.kind === 'notSignedIn'
          )
      ).toBe(true)
    })
    expect(rig.adapter.dispatch).toHaveBeenCalledTimes(1)
    expect(rig.store.getRecord(SESSION)?.lease).toMatchObject({
      runtimeFence: before.lease.runtimeFence,
      claimStatus: 'live'
    })
    selected = null
    expect(
      (await rig.host.send(CALLER, restTestSend('keep account a', before.lease.runtimeFence))).ok
    ).toBe(true)
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    expect(rig.adapter.dispatch.mock.lastCall?.[0].fence).toBe(before.lease.runtimeFence)
  })

  it('holds Continue for the account that hit quota, then admits one deliberate Continue after selection', async () => {
    const session = rig.host.collaboratorsForTests().sessions.get(SESSION)!
    const before = rig.store.getRecord(SESSION)!
    const fence = before.lease.runtimeFence
    const resetsAt = rig.clock.now + 60_000
    const turnIdentity = { provider: 'quirky' as const, clientMessageId: 'limited-account' }
    const turnItemId = agentJournalItemKey(turnIdentity)
    await session.journal.appendItem(
      turnIdentity,
      {
        kind: 'turn',
        turnId: 'limited-account',
        state: 'completed',
        outcome: 'failure',
        startedAt: rig.clock.now,
        completedAt: rig.clock.now
      },
      { fence, turnScope: { kind: 'thread' } }
    )
    await session.journal.appendItem(
      { ...turnIdentity, clientMessageId: 'quota' },
      {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', {
            usageLimit: { resetsAt }
          }),
          { surface: 'row' }
        )
      },
      { fence, turnScope: { kind: 'turn', turnItemId } }
    )
    const manualContinue = () => {
      const { envelope, body } = restTestSend(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE, fence)
      const fields = { body, usageLimitContinuationOfTurnItemId: turnItemId }
      return rig.host.send(CALLER, {
        ...fields,
        envelope: {
          ...envelope,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.send',
            sessionId: SESSION,
            fields
          })
        }
      })
    }
    expect(await manualContinue()).toMatchObject({
      ok: false,
      refusal: { details: { reason: 'usageLimitWaiting', resetsAt } }
    })
    selected = next
    await rig.host.flushStreamedEvents(SESSION)
    expect(rig.adapter.dispatch).toHaveBeenCalledTimes(1)
    expect(await manualContinue()).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    expect(rig.store.getRecord(SESSION)?.launchedAccount?.home).toEqual(next)
    // No submission opened that cut turn in this journal, so no continuation is derived.
    expect(rig.adapter.dispatch.mock.calls.at(-1)?.[0].objectiveContinuation).toBeUndefined()
  })

  it('derives continuation from the real opening submission when Continue is chosen', async () => {
    const session = rig.host.collaboratorsForTests().sessions.get(SESSION)!
    const record = rig.store.getRecord(SESSION)!
    const fence = record.lease.runtimeFence
    const turnIdentity = {
      provider: 'codex' as const,
      threadId: REST_TEST_THREAD,
      turnId: 'turn-positive',
      ordinal: 1
    }
    const turnItemId = agentJournalItemKey(turnIdentity)
    // Chronological provider lifecycle: the opening user row is admitted first, then
    // the mock dispatch journals the running turn mid-flight (as the lane would on
    // agent_start) before returning its accepted outcome. The opener row itself stays
    // thread-scoped, exactly as a real handover leaves it.
    rig.adapter.dispatch.mockImplementationOnce(async () => {
      await session.journal.appendItem(
        turnIdentity,
        {
          kind: 'turn',
          turnId: 'turn-positive',
          state: 'running',
          startedAt: rig.clock.now
        },
        { fence, turnScope: { kind: 'thread' } }
      )
      return acceptedDispatch()
    })
    const opening = restTestSend('do the work', fence)
    const openingId = opening.envelope.clientOperationId
    expect((await rig.host.send(CALLER, opening)).ok).toBe(true)
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(session.journal.submission(openingId)?.dispatchState).toBe('accepted')
    )
    await session.journal.appendItem(
      turnIdentity,
      {
        kind: 'turn',
        turnId: 'turn-positive',
        state: 'completed',
        outcome: 'failure',
        startedAt: rig.clock.now,
        completedAt: rig.clock.now
      },
      { fence, turnScope: { kind: 'thread' } }
    )
    await session.journal.appendItem(
      { provider: 'quirky' as const, clientMessageId: 'quota-positive' },
      {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', {
            usageLimit: { resetsAt: rig.clock.now - 1000 }
          }),
          { surface: 'row' }
        )
      },
      { fence, turnScope: { kind: 'turn', turnItemId } }
    )
    const cutSnapshot = session.journal.snapshot()
    expect(
      latestNativeChatUsageLimitCut(cutSnapshot.items, cutSnapshot.submissions)?.turnItemId
    ).toBe(turnItemId)
    const cont = restTestSend(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE, fence)
    const fields = { body: cont.body, usageLimitContinuationOfTurnItemId: turnItemId }
    expect(
      (
        await rig.host.send(CALLER, {
          ...fields,
          envelope: {
            ...cont.envelope,
            payloadFingerprint: computeAgentSessionPayloadFingerprint({
              method: 'agentSession.send',
              sessionId: SESSION,
              fields
            })
          }
        })
      ).ok
    ).toBe(true)
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(3))
    expect(session.journal.submission(cont.envelope.clientOperationId)?.continuationOf).toBe(
      openingId
    )
    expect(rig.adapter.dispatch.mock.calls.at(-1)?.[0].objectiveContinuation).toBe(true)
  })

  it('does not derive continuation after an intervening user send supersedes the cut', async () => {
    const session = rig.host.collaboratorsForTests().sessions.get(SESSION)!
    const record = rig.store.getRecord(SESSION)!
    const fence = record.lease.runtimeFence
    const turnIdentity = {
      provider: 'codex' as const,
      threadId: REST_TEST_THREAD,
      turnId: 'turn-superseded',
      ordinal: 1
    }
    const turnItemId = agentJournalItemKey(turnIdentity)
    rig.adapter.dispatch.mockImplementationOnce(async () => {
      await session.journal.appendItem(
        turnIdentity,
        {
          kind: 'turn',
          turnId: 'turn-superseded',
          state: 'running',
          startedAt: rig.clock.now
        },
        { fence, turnScope: { kind: 'thread' } }
      )
      return acceptedDispatch()
    })
    const opening = restTestSend('do the work', fence)
    const openingId = opening.envelope.clientOperationId
    expect((await rig.host.send(CALLER, opening)).ok).toBe(true)
    await vi.waitFor(() =>
      expect(session.journal.submission(openingId)?.dispatchState).toBe('accepted')
    )
    await session.journal.appendItem(
      turnIdentity,
      {
        kind: 'turn',
        turnId: 'turn-superseded',
        state: 'completed',
        outcome: 'failure',
        startedAt: rig.clock.now,
        completedAt: rig.clock.now
      },
      { fence, turnScope: { kind: 'thread' } }
    )
    await session.journal.appendItem(
      { provider: 'quirky' as const, clientMessageId: 'quota-superseded' },
      {
        kind: 'status',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', {
            usageLimit: { resetsAt: rig.clock.now - 1000 }
          }),
          { surface: 'row' }
        )
      },
      { fence, turnScope: { kind: 'turn', turnItemId } }
    )
    const intervening = restTestSend('changed mind', fence)
    expect((await rig.host.send(CALLER, intervening)).ok).toBe(true)
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(3))
    const afterChange = session.journal.snapshot()
    expect(latestNativeChatUsageLimitCut(afterChange.items, afterChange.submissions)).toBeNull()
    const cont = restTestSend(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE, fence)
    const fields = { body: cont.body, usageLimitContinuationOfTurnItemId: turnItemId }
    const refused = await rig.host.send(CALLER, {
      ...fields,
      envelope: {
        ...cont.envelope,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.send',
          sessionId: SESSION,
          fields
        })
      }
    })
    expect(refused.ok).toBe(false)
    expect(rig.adapter.dispatch).toHaveBeenCalledTimes(3)
    expect(session.journal.submission(cont.envelope.clientOperationId)).toBeUndefined()
  })

  it('does not retire or answer a pending prompt on a live turn', async () => {
    const before = rig.store.getRecord(SESSION)!
    const session = rig.host.collaboratorsForTests().sessions.get(SESSION)!
    const turn = { provider: 'quirky' as const, clientMessageId: 'asking' }
    const fence = before.lease.runtimeFence
    await session.journal.appendItem(
      turn,
      { kind: 'turn', turnId: 'asking', state: 'running' },
      {
        fence,
        turnScope: { kind: 'thread' }
      }
    )
    await session.journal.appendItem(
      { ...turn, clientMessageId: 'approval' },
      {
        kind: 'approval',
        title: 'Approve?',
        detail: null,
        options: [{ id: 'yes', label: 'Allow' }],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      },
      { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
    )
    selected = next
    await rig.host.send(CALLER, restTestSend('while waiting', fence))
    await rig.host.collaboratorsForTests().conversationDelivery.loop.wake(SESSION)
    expect(rig.store.getRecord(SESSION)?.lease.runtimeFence).toBe(fence)
    expect(
      session.journal.itemBody(agentJournalItemKey({ ...turn, clientMessageId: 'approval' }))
    ).toMatchObject({ resolution: { state: 'pending' } })
  })
})

type Row = { itemId: string; fence: number; agentId?: string; body: AgentJournalItemBody }

const statusRow = (
  fence: number,
  kind: 'notSignedIn' | 'providerExited',
  agentId?: string
): Row => ({
  itemId: `status-${fence}-${kind}-${agentId ?? 'root'}`,
  fence,
  ...(agentId ? { agentId } : {}),
  body: {
    kind: 'status',
    ...agentSessionFailureWords(agentSessionFailureFact(kind), { surface: 'row' })
  }
})
const rejected = (fence: number) => ({
  fence,
  dispatchState: 'rejected' as const,
  rejection: agentSessionFailureFact('notSignedIn')
})
const childAt = (
  overrides: Partial<StructuredAgentSessionProviderChild> = {}
): StructuredAgentSessionProviderChild => ({
  generation: 'generation-2',
  fence: 2,
  phase: 'ready',
  ...overrides
})
const conversation = (
  input: {
    child?: StructuredAgentSessionProviderChild | null
    items?: Row[]
    submissions?: ReturnType<typeof rejected>[]
    newestTurnEndedAt?: number
  } = {}
) => {
  const items = input.items ?? []
  return {
    child: input.child === undefined ? childAt() : input.child,
    journal: {
      submissions: () => input.submissions ?? [],
      visitItems: (visit: (itemId: string, sequence: number, body: AgentJournalItemBody) => void) =>
        items.forEach((item, index) => visit(item.itemId, index, item.body)),
      visitItemsWithLinkage: (visit: JournalItemLinkageVisitor) =>
        items.forEach((item, index) =>
          visit(item.itemId, index, item.body, item.agentId ? { agentId: item.agentId } : {})
        ),
      itemFence: (itemId: string) => items.find((item) => item.itemId === itemId)?.fence,
      newestTurn: (): AgentJournalTurnLifecycle | null =>
        input.newestTurnEndedAt === undefined
          ? null
          : { turnId: 'turn-0', state: 'completed', completedAt: input.newestTurnEndedAt }
    }
  }
}

describe('structuredAgentSessionChildReportedSignedOut', () => {
  const reported = (input: Parameters<typeof conversation>[0]) =>
    structuredAgentSessionChildReportedSignedOut(conversation(input))

  it('reads a not-signed-in row the running child wrote', () => {
    expect(reported({ items: [statusRow(2, 'notSignedIn')] })).toBe(true)
  })

  it('ignores one an earlier child or a subagent wrote, and any other failure', () => {
    expect(reported({ items: [statusRow(1, 'notSignedIn')] })).toBe(false)
    expect(reported({ items: [statusRow(2, 'notSignedIn', 'subagent-1')] })).toBe(false)
    expect(reported({ items: [statusRow(2, 'providerExited')] })).toBe(false)
  })

  it('reads a send rejected as not signed in at this child, not at an earlier one', () => {
    expect(reported({ submissions: [rejected(2)] })).toBe(true)
    expect(reported({ submissions: [rejected(1)] })).toBe(false)
  })

  it('leaves a child that is starting, closing, or absent', () => {
    const items = [statusRow(2, 'notSignedIn')]
    expect(reported({ items, child: childAt({ phase: 'starting' }) })).toBe(false)
    expect(reported({ items, child: null })).toBe(false)
  })
})

describe('retireOutgrownStructuredAgentSessionChild', () => {
  const liveChildWork: AgentChildWorkView = {
    id: 'subagent-1',
    kind: 'agent',
    state: 'working',
    membership: 'live',
    firstObservedAt: 0,
    observedAt: 0,
    stoppable: false,
    invocation: { invocationId: 'spawn-subagent-1', generation: 1 }
  }
  const idle: Parameters<typeof retireOutgrownStructuredAgentSessionChild>[2]['work'] = {
    currentWork: () => ({ activeTurnId: () => null, hasActionablePrompt: () => false }),
    childWork: () => [],
    childWorkOpen: () => false,
    hasOpenDispatch: () => false,
    providerHoldsDispatch: () => false
  }
  const owing = (turnId: string | null, prompt: boolean): Partial<typeof idle> => ({
    currentWork: () => ({ activeTurnId: () => turnId, hasActionablePrompt: () => prompt })
  })
  const signedOut = { submissions: [rejected(2)] }
  const retire = async (
    input: Parameters<typeof conversation>[0],
    work: Partial<typeof idle> = {},
    stopAgent = vi.fn(async () => undefined),
    launchPermission?: () => Promise<AgentChatPermissionMode | null>
  ) => {
    const warn = vi.fn()
    await retireOutgrownStructuredAgentSessionChild('session', conversation(input), {
      work: { ...idle, ...work },
      ...(launchPermission ? { launchPermission } : {}),
      stopAgent,
      logger: { warn, error: vi.fn() }
    })
    return { stopAgent, warn }
  }

  it('stops a signed-out child that owes nothing', async () => {
    expect((await retire(signedOut)).stopAgent).toHaveBeenCalledWith('session')
  })

  it('keeps it while it owes work the idle sweep also protects', async () => {
    // A pending prompt is the shared check's too; the idle sweep's tests cover that case.
    for (const kept of [
      await retire(signedOut, owing('turn-1', false)),
      await retire(signedOut, { childWorkOpen: () => true }),
      await retire(signedOut, { hasOpenDispatch: () => true }),
      await retire(signedOut, { providerHoldsDispatch: () => true })
    ]) {
      expect(kept.stopAgent).not.toHaveBeenCalled()
    }
  })

  it('keeps it while a result that settled after the last turn may still wake it', async () => {
    const settled: AgentChildWorkView = {
      ...liveChildWork,
      state: 'done',
      membership: 'settled',
      outcome: 'succeeded',
      settledAt: 200
    }
    const after = await retire(
      { ...signedOut, newestTurnEndedAt: 100 },
      { childWork: () => [settled] }
    )
    expect(after.stopAgent).not.toHaveBeenCalled()
    const before = await retire(
      { ...signedOut, newestTurnEndedAt: 300 },
      { childWork: () => [settled] }
    )
    expect(before.stopAgent).toHaveBeenCalledWith('session')
  })

  it('stops a superseded child even while its unfinished turn reads as open work', async () => {
    for (const work of [owing('turn-1', false), owing(null, true), { childWorkOpen: () => true }]) {
      const { stopAgent } = await retire({ child: childAt({ superseded: () => true }) }, work)
      expect(stopAgent).toHaveBeenCalledWith('session')
    }
  })

  it('logs a stop that fails and lets the send go on', async () => {
    const { warn } = await retire(
      signedOut,
      {},
      vi.fn(async () => {
        throw new Error('exit not proven')
      })
    )
    expect(warn).toHaveBeenCalledWith(
      'replacing an outgrown agent failed',
      expect.objectContaining({ sessionId: 'session' })
    )
  })

  describe('a child launched with another permission mode', () => {
    const now = (mode: AgentChatPermissionMode) => vi.fn(async () => mode)
    const askChild = { child: childAt({ permissionMode: 'ask' }) }

    it('is stopped once, and one launched with the current mode is kept', async () => {
      expect(
        (await retire(askChild, {}, undefined, now('full-access'))).stopAgent
      ).toHaveBeenCalledWith('session')
      expect((await retire(askChild, {}, undefined, now('ask'))).stopAgent).not.toHaveBeenCalled()
    })

    it('is kept while it owes work, as a signed-out one is', async () => {
      for (const kept of [
        await retire(askChild, owing('turn-1', false), undefined, now('auto')),
        await retire(askChild, { childWorkOpen: () => true }, undefined, now('auto')),
        await retire(askChild, owing(null, true), undefined, now('auto'))
      ]) {
        expect(kept.stopAgent).not.toHaveBeenCalled()
      }
    })

    it('is kept while starting, or for an agent with no modes', async () => {
      const starting = { child: childAt({ permissionMode: 'ask', phase: 'starting' }) }
      expect((await retire(starting, {}, undefined, now('auto'))).stopAgent).not.toHaveBeenCalled()
      expect(
        (await retire(askChild, {}, undefined, async () => null)).stopAgent
      ).not.toHaveBeenCalled()
    })

    // The check reads the same mode a start launches with, so each start ends the restarts.
    describe('against the mode a start launches with', () => {
      // The saved catalog the probe keeps from `claude` 2.1.280: the default row folded into the
      // row it resolves to, every row but haiku listed as running auto.
      const listed = [
        { id: 'opus[1m]', isDefault: true, supportsAutoMode: true },
        { id: 'sonnet', isDefault: false, supportsAutoMode: true },
        { id: 'haiku', isDefault: false }
      ]
      const catalog = (rows: typeof listed) => ({
        read: vi.fn(async () => ({
          origin: 'probe' as const,
          fetchedAt: 1,
          models: rows.map((row) => ({ ...row, label: row.id, efforts: [] }))
        })),
        retainedLiveModelIds: vi.fn(async () => []),
        recordLiveListing: vi.fn(),
        prewarm: vi.fn(async () => undefined),
        stop: vi.fn(),
        providerStarted: vi.fn()
      })
      const launch = ({ permissionMode, ...options }: Record<string, string>, rows = listed) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch mode reads only the record's id, agent, options and mode.
        const record = {
          sessionId: 'session',
          provider: 'claude',
          options,
          permissionMode
        } as AgentSessionRecord
        return () =>
          structuredAgentSessionLaunchPermission(
            { agents: claudeAndCodexDeclared(), modelCatalog: catalog(rows) },
            record
          )
      }
      const stoppedAfterLaunch = async (
        launched: AgentChatPermissionMode,
        current: () => Promise<AgentChatPermissionMode | null>
      ) =>
        (await retire({ child: childAt({ permissionMode: launched }) }, {}, undefined, current))
          .stopAgent.mock.calls.length > 0

      it('restarts Full access or Accept edits into Ask when auto is not confirmed', async () => {
        const unconfirmed = [
          launch({ model: 'haiku', permissionMode: 'auto' }),
          launch({ permissionMode: 'auto' }, [{ id: 'opus[1m]', isDefault: true }])
        ]
        for (const autoPick of unconfirmed) {
          await expect(autoPick()).resolves.toBe('ask')
          expect(await stoppedAfterLaunch('full-access', autoPick)).toBe(true)
          expect(await stoppedAfterLaunch('accept-edits', autoPick)).toBe(true)
          expect(await stoppedAfterLaunch('ask', autoPick)).toBe(false)
        }
      })

      it('never restarts a child it just started, from an alias or a resolved id', async () => {
        const records: Record<string, string>[] = [
          { permissionMode: 'auto' },
          { model: 'default', permissionMode: 'auto' },
          { model: 'opus[1m]', permissionMode: 'auto' },
          { model: 'sonnet', permissionMode: 'auto' },
          { model: 'haiku', permissionMode: 'auto' },
          { model: 'claude-opus-5-5[1m]', permissionMode: 'auto' }
        ]
        const runsAuto = [true, true, true, true, false, false]
        for (const [index, options] of records.entries()) {
          const current = launch(options)
          const launched = await current()
          expect(launched).toBe(runsAuto[index] ? 'auto' : 'ask')
          expect(await stoppedAfterLaunch(launched!, current)).toBe(false)
        }
      })

      // A resolved id launches Ask; the start reports the listed alias, so one restart reaches auto.
      it('settles after one restart once a resolved id is reported as its alias', async () => {
        const first = await launch({ model: 'claude-opus-5-5[1m]', permissionMode: 'auto' })()
        const reported = launch({ model: 'opus[1m]', permissionMode: 'auto' })
        expect(await stoppedAfterLaunch(first!, reported)).toBe(true)
        expect(await stoppedAfterLaunch((await reported())!, reported)).toBe(false)
      })
    })

    it('never reads the mode for a child launched with none', async () => {
      const current = now('full-access')
      expect((await retire({}, {}, undefined, current)).stopAgent).not.toHaveBeenCalled()
      expect(current).not.toHaveBeenCalled()
    })
  })
})

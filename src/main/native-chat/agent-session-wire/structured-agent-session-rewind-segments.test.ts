import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session-journal-item-key'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session-mutation-envelope'
import type { AgentSessionRecordStore } from '../../runtime/agent-session-record-store'
import { openTestAgentSessionRecordStore } from '../../runtime/agent-session-record-store-test-harness'
import { StructuredAgentSessionHost } from './structured-agent-session-host'
import { buildPendingHarnessHandoff } from '../harness-switch/harness-switch-handoff-delivery'
import { segmentOfItem } from '../harness-switch/segment-attribution'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAdapter,
  StructuredAgentSessionAcquireInput
} from './structured-agent-session-adapter'
import type { StructuredAgentSessionEventSink } from './structured-agent-session-event-sink'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId,
  resetHostTestOperationIds
} from './structured-agent-session-host-test-data'
import { openTestJournalHostDatabase } from '../agent-session-journal/journal-host-database-test-support'
import { createStructuredAgentSessionLogger } from './structured-agent-session-logger'
import { activeProviderContext } from '../../../shared/agent-session-provider-context'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../shared/agent-session-provider-handle-encoding'
import { startsWhenPublished } from './structured-agent-session-instant-start.test-support'
import {
  AGENT_SESSION_SWITCH_HARNESS_METHOD,
  type AgentSessionSwitchHarnessParams
} from '../../../shared/rpc-contract/structured-agent-session-switch-params'
import { switchItemIdentity } from '../../../shared/agent-session-switch-item'
import { structuredAgentSessionPayloadFingerprint } from '../../../shared/structured-agent-session-mutation'
import { RewindCheckpointService } from '../checkpoints/rewind-checkpoint-service'
import { rewindCheckpointStorage } from '../checkpoints/rewind-checkpoint-storage'
import { expireJournalRewindUndo } from '../agent-session-journal/journal-rewind-undo'
import { openAgentSessionJournal } from '../agent-session-journal/journal-store-factory'
import { journalIdentityFor } from './structured-agent-session-attach'
import { claudeAndCodexAgents } from './structured-agent-session-adapter-router-test-support'

const caller = { callerKey: 'desktop' }
let clock = HOST_TEST_NOW
let directory: string
let store: AgentSessionRecordStore
let host: StructuredAgentSessionHost
let sink: StructuredAgentSessionEventSink
const rewind = vi.fn<NonNullable<StructuredAgentSessionAdapter['rewind']>>()
const recoverRewind = vi.fn<NonNullable<StructuredAgentSessionAdapter['recoverRewind']>>()

beforeEach(async () => {
  clock = HOST_TEST_NOW
  resetHostTestOperationIds()
  rewind.mockReset().mockResolvedValue({ ok: true })
  recoverRewind.mockReset().mockResolvedValue({ ok: true })
  directory = await mkdtemp(join(tmpdir(), 'quirky-rewind-segments-'))
  store = await openTestAgentSessionRecordStore(directory)
})
afterEach(async () => {
  await host.flushAllStreamedEvents()
  await rm(directory, { recursive: true, force: true })
})
async function params(itemId: string, epoch?: string, restoreFiles = false) {
  const expectedEpoch = epoch ?? (await host.journalSnapshot(HOST_TEST_SESSION)).cursor.epoch
  const fields = { itemId, expectedEpoch, ...(restoreFiles ? { restoreFiles } : {}) }
  return {
    ...fields,
    envelope: {
      sessionId: HOST_TEST_SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.rewind',
        sessionId: HOST_TEST_SESSION,
        fields
      })
    }
  }
}

describe('host rewind across harness segments', () => {
  const CLAUDE_SESSION = '11111111-1111-4111-8111-111111111111'
  const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' }
  const CODEX_HOME = { variable: 'CODEX_HOME', path: '/home/dev/.codex' }
  const claudeKey = (uuid: string) =>
    agentJournalItemKey({ provider: 'claude', sessionId: CLAUDE_SESSION, uuid })
  const codexKey = (turnId: string) =>
    agentJournalItemKey({
      provider: 'codex',
      threadId: HOST_TEST_THREAD,
      turnId,
      ordinal: 0
    })
  const forkForRewind = vi.fn<NonNullable<StructuredAgentSessionAdapter['forkForRewind']>>()
  const dispatch = vi.fn<StructuredAgentSessionAdapter['dispatch']>()

  /** One host over both agents. `codexRewinds` decides whether Codex declares a native rewind. */
  async function openChat(startOn: 'claude' | 'codex', codexRewinds: boolean) {
    forkForRewind.mockReset().mockImplementation(async ({ record }) => ({
      ok: true,
      fork: {
        sessionId: '22222222-2222-4222-8222-222222222222',
        sourceSessionId: CLAUDE_SESSION,
        replacesSessionId: record.providerHandleChain.at(-1)?.handle.nativeId ?? CLAUDE_SESSION,
        materialized: true
      }
    }))
    dispatch.mockReset().mockResolvedValue({ state: 'admitted' })
    const base = {
      supportsCreate: () => true,
      supportsLocation: () => true,
      acquire: async (input: StructuredAgentSessionAcquireInput) => {
        sink = input.events!
        const claude = input.identity.agent === 'claude'
        const context = activeProviderContext(store.getRecord(HOST_TEST_SESSION)!)
        // A provider never reuses the thread a fresh start left behind.
        const thread = context.pendingClear ? `${HOST_TEST_THREAD}-fresh` : HOST_TEST_THREAD
        return {
          process: {
            hostId: 'local',
            pid: 4100,
            processStartTimeMs: HOST_TEST_NOW,
            spawnToken: input.spawnToken
          },
          acquisitionGeneration: `generation-${input.fence}`,
          link: {
            linkId: `link-${input.identity.agent}-${input.fence}`,
            mintedAtFence: input.fence,
            observedAt: HOST_TEST_NOW,
            origin: store.getRecord(HOST_TEST_SESSION)?.providerHandleChain.length
              ? ('resumed' as const)
              : ('created' as const),
            handle: claude
              ? claudeProviderHandle(CLAUDE_SESSION, 'answer-2')
              : codexProviderHandle(context.head?.handle.nativeId ?? thread)
          }
        }
      },
      dispatch,
      cancelTurn: async () => ({ cancelled: false }),
      answerPrompt: async () => {},
      setOption: async () => {},
      releaseAcquisition: async () => true,
      closeSession: async () => true
    }
    const claudeAdapter = startsWhenPublished(
      { ...base, rewindSupport: () => ({ supported: true }), forkForRewind },
      () => host
    )
    const codexAdapter = startsWhenPublished(
      codexRewinds
        ? { ...base, rewindSupport: () => ({ supported: true }), rewind, recoverRewind }
        : base,
      () => host
    )
    host = new StructuredAgentSessionHost({
      agents: claudeAndCodexAgents({ claude: claudeAdapter, codex: codexAdapter }),
      logger: createStructuredAgentSessionLogger(),
      store,
      adapter: codexRewinds ? { ...claudeAdapter, rewind, recoverRewind } : claudeAdapter,
      journalDatabase: openTestJournalHostDatabase(directory),
      sharedSkills: { homeDir: directory },
      claimKeyId: 'key',
      now: () => clock,
      probeOwner: async () => ({ outcome: 'exit-observed' })
    })
    expect(
      await host.attach(
        caller,
        startOn === 'claude'
          ? hostTestAttachParams(null, {
              provider: 'claude',
              agent: 'claude',
              accountHome: CLAUDE_HOME,
              providerHandle: { kind: 'claude', sessionId: CLAUDE_SESSION, leafUuid: 'answer-2' }
            })
          : hostTestAttachParams(null)
      )
    ).toMatchObject({ ok: true })
  }

  const claudeTurn = (uuid: string, role: 'user' | 'assistant') =>
    sink.appendItem(
      { provider: 'claude', sessionId: CLAUDE_SESSION, uuid },
      { ...hostTestMessage(uuid), role },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  const codexTurn = (turnId: string, role: 'user' | 'assistant') =>
    sink.appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId, ordinal: 0 },
      { ...hostTestMessage(turnId), role },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

  async function switchTo(agent: 'claude' | 'codex') {
    const fields = { agent, interrupt: 'none' as const, carryPrompts: true }
    const call: AgentSessionSwitchHarnessParams = {
      envelope: {
        sessionId: HOST_TEST_SESSION,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: AGENT_SESSION_SWITCH_HARNESS_METHOD,
          sessionId: HOST_TEST_SESSION,
          fields
        })
      },
      ...fields
    }
    expect(
      await host.switchHarness(caller, call, {
        resolveAccountHome: async (id) => (id === 'claude' ? CLAUDE_HOME : CODEX_HOME),
        accountHomeResolves: async () => true
      })
    ).toMatchObject({ status: 'switched' })
  }

  async function texts() {
    return (await host.journalSnapshot(HOST_TEST_SESSION)).items.flatMap(({ body }) =>
      body.kind === 'message' && body.blocks[0]?.type === 'text' ? [body.blocks[0].text] : []
    )
  }

  /** A Claude chat with two turns that moved to Codex and ran two Codex turns there. */
  async function claudeThenCodex() {
    await openChat('claude', true)
    claudeTurn('prompt-1', 'user')
    claudeTurn('answer-1', 'assistant')
    claudeTurn('prompt-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('codex')
    codexTurn('codex-1', 'user')
    codexTurn('codex-1-reply', 'assistant')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
  }

  it('returns to the earlier harness through its own rewind and drops the later segment', async () => {
    await claudeThenCodex()
    const result = await host.rewind(caller, await params(claudeKey('prompt-2')))
    expect(result).toMatchObject({ ok: true })
    expect(forkForRewind).toHaveBeenCalledWith(
      expect.objectContaining({ beforeMessage: { sessionId: CLAUDE_SESSION, uuid: 'prompt-2' } })
    )
    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record.provider).toBe('claude')
    expect(record.dormantSegments ?? []).toEqual([])
    expect(record.pendingHandoff).toBeUndefined()
    expect(await texts()).toEqual(['prompt-1', 'answer-1'])
    expect(
      (await host.journalSnapshot(HOST_TEST_SESSION)).items.map((i) => i.body.kind)
    ).not.toContain('switch')
  })

  it('refuses a stale epoch before moving the chat off its harness', async () => {
    await claudeThenCodex()
    const before = store.getRecord(HOST_TEST_SESSION)!
    expect(
      await host.rewind(caller, await params(claudeKey('prompt-2'), 'old-epoch'))
    ).toMatchObject({ ok: false, refusal: { rewindReason: 'stale-epoch' } })
    expect(store.getRecord(HOST_TEST_SESSION)).toEqual(before)
  })

  it('rewinds a single-harness chat by starting fresh with only the retained history', async () => {
    await openChat('codex', false)
    codexTurn('turn-1', 'user')
    codexTurn('turn-1-reply', 'assistant')
    codexTurn('turn-2', 'user')
    codexTurn('turn-2-reply', 'assistant')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    const request = await params(codexKey('turn-2'))
    const outcome = await host.rewind(caller, request)
    expect(outcome).toMatchObject({ ok: true })
    expect(await texts()).toEqual(['turn-1', 'turn-1-reply'])
    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record.providerHandleChain).toEqual([])
    expect(record.pendingHandoff).toMatchObject({
      kind: 'full',
      untilItemId: codexKey('turn-1-reply')
    })
    expect(rewind).not.toHaveBeenCalled()
    expect(await host.rewind(caller, request)).toMatchObject({ ok: true, replayed: true })
  })

  it('undoes a portable rewind exactly once and rehydrates the full original chat', async () => {
    await openChat('codex', false)
    codexTurn('turn-1', 'user')
    codexTurn('turn-1-reply', 'assistant')
    codexTurn('turn-2', 'user')
    codexTurn('turn-2-reply', 'assistant')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    const request = await params(codexKey('turn-2'))
    expect(await host.rewind(caller, request)).toMatchObject({ ok: true })
    expect(await texts()).toEqual(['turn-1', 'turn-1-reply'])

    const sessionId = HOST_TEST_SESSION
    const operationId = request.envelope.clientOperationId
    expect(await host.undoRewind({ sessionId, action: 'status' })).toEqual({
      ok: true,
      operationId
    })
    expect(
      await host.undoRewind({ sessionId, action: 'restore', operationId: 'different-rewind' })
    ).toEqual({
      ok: false,
      reason: 'stale-epoch'
    })
    expect(await host.undoRewind({ sessionId, action: 'restore', operationId })).toEqual({
      ok: true,
      operationId
    })
    expect(await texts()).toEqual(['turn-1', 'turn-1-reply', 'turn-2', 'turn-2-reply'])
    expect(store.getRecord(sessionId)?.pendingHandoff).toMatchObject({
      untilItemId: codexKey('turn-2-reply')
    })
    expect(await host.undoRewind({ sessionId, action: 'restore', operationId })).toEqual({
      ok: false,
      reason: 'undo-unavailable'
    })
  })

  /** Sends `text` as the person does; answers its operation id once the host has it. */
  async function submit(text: string, outcome: AgentSessionDispatchOutcome): Promise<string> {
    dispatch.mockResolvedValueOnce(outcome)
    const body = hostTestMessage(text)
    const clientOperationId = hostTestOperationId()
    const sent = await host.send(caller, {
      body,
      envelope: {
        sessionId: HOST_TEST_SESSION,
        clientOperationId,
        expectedRuntimeFence: store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.send',
          sessionId: HOST_TEST_SESSION,
          fields: { body }
        })
      }
    })
    expect(sent).toMatchObject({ ok: true })
    return clientOperationId
  }

  /** Sends `text`, taken by the provider as `providerIdentity`. */
  async function send(text: string, providerIdentity: AgentJournalItemIdentity) {
    const clientOperationId = await submit(text, { state: 'accepted', providerIdentity })
    await vi.waitFor(
      async () => {
        const { submissions } = await host.journalSnapshot(HOST_TEST_SESSION)
        expect(
          submissions.find((entry) => entry.clientMessageId === clientOperationId)
        ).toMatchObject({ dispatchState: 'accepted' })
      },
      { timeout: 10_000 }
    )
  }

  async function messageId(text: string): Promise<string> {
    const { items } = await host.journalSnapshot(HOST_TEST_SESSION)
    return items.find(
      ({ body }) =>
        body.kind === 'message' && body.blocks[0]?.type === 'text' && body.blocks[0].text === text
    )!.itemId
  }

  /** `fresh`: the message ran in the Codex thread a fresh start opened. */
  const identityOf = (
    agent: 'claude' | 'codex',
    text: string,
    fresh = false
  ): AgentJournalItemIdentity =>
    agent === 'claude'
      ? { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: text }
      : {
          provider: 'codex',
          threadId: fresh ? `${HOST_TEST_THREAD}-fresh` : HOST_TEST_THREAD,
          turnId: text,
          ordinal: 0
        }

  async function undo(operationId: string) {
    expect(
      await host.undoRewind({ sessionId: HOST_TEST_SESSION, action: 'restore', operationId })
    ).toMatchObject({ ok: true })
  }

  async function gitWorkspace(): Promise<string> {
    const cwd = join(directory, 'workspace')
    await mkdir(cwd)
    const git = (...args: string[]) => promisify(execFile)('git', args, { cwd })
    await git('init', '-b', 'main')
    await git('config', 'user.name', 'Test')
    await git('config', 'user.email', 'test@example.com')
    await git('commit', '--allow-empty', '-m', 'initial')
    return cwd
  }

  /** Three sent messages, a native rewind to the last one, and its undo. */
  async function undoneNativeRewind(agent: 'claude' | 'codex') {
    await openChat(agent, true)
    for (const text of ['first', 'second', 'third']) {
      await send(text, identityOf(agent, text))
    }
    const request = await params(await messageId('third'))
    expect(await host.rewind(caller, request)).toMatchObject({ ok: true })
    expect(await texts()).toEqual(['first', 'second'])
    await undo(request.envelope.clientOperationId)
    expect(await texts()).toEqual(['first', 'second', 'third'])
  }

  /** The restored history reached the fresh conversation with the last send. */
  const handoffSent = () =>
    vi.waitFor(() => expect(store.getRecord(HOST_TEST_SESSION)?.pendingHandoff).toBeUndefined(), {
      timeout: 10_000
    })

  it.each(['claude', 'codex'] as const)(
    'rewinds an undone %s chat again before any new message',
    async (agent) => {
      await undoneNativeRewind(agent)

      expect(await host.rewind(caller, await params(await messageId('second')))).toMatchObject({
        ok: true
      })

      expect(await texts()).toEqual(['first'])
      expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({
        provider: agent,
        providerHandleChain: [],
        pendingHandoff: { kind: 'full', untilItemId: await messageId('first') }
      })
      expect(agent === 'claude' ? forkForRewind : rewind).toHaveBeenCalledOnce()
    }
  )

  it('rewinds an undone Codex chat past a message its new thread took', async () => {
    await undoneNativeRewind('codex')
    await send('later', identityOf('codex', 'later', true))
    await handoffSent()

    expect(await host.rewind(caller, await params(await messageId('second')))).toMatchObject({
      ok: true
    })

    expect(await texts()).toEqual(['first'])
    expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({
      providerHandleChain: [],
      pendingHandoff: { kind: 'full', untilItemId: await messageId('first') }
    })
    expect(rewind).toHaveBeenCalledOnce()
  })

  it('forks an undone Claude chat from its original conversation once a new message ran', async () => {
    await undoneNativeRewind('claude')
    await send('later', identityOf('claude', 'later'))
    await handoffSent()

    expect(await host.rewind(caller, await params(await messageId('second')))).toMatchObject({
      ok: true
    })

    expect(await texts()).toEqual(['first'])
    expect(forkForRewind).toHaveBeenLastCalledWith(
      expect.objectContaining({ beforeMessage: { sessionId: CLAUDE_SESSION, uuid: 'second' } })
    )
  })

  it.each([
    { agent: 'claude', commands: [] },
    { agent: 'claude', commands: ['/status'] },
    { agent: 'codex', commands: [] }
  ] as const)(
    'hands $agent the kept history again when the message that carried it is rewound, after $commands',
    async ({ agent, commands }) => {
      await undoneNativeRewind(agent)
      expect(await host.rewind(caller, await params(await messageId('second')))).toMatchObject({
        ok: true
      })
      for (const text of [...commands, 'second again']) {
        await send(text, identityOf(agent, text, true))
      }
      await handoffSent()

      expect(
        await host.rewind(caller, await params(await messageId('second again')))
      ).toMatchObject({ ok: true })

      expect(await texts()).toEqual(['first', ...commands])
      expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({
        providerHandleChain: [],
        pendingHandoff: { kind: 'full', untilItemId: await messageId(commands[0] ?? 'first') }
      })
      expect(agent === 'claude' ? forkForRewind : rewind).toHaveBeenCalledOnce()
    }
  )

  it('cuts natively at a message after the one that carried the history', async () => {
    await undoneNativeRewind('codex')
    for (const text of ['fourth', 'fifth']) {
      await send(text, identityOf('codex', text, true))
    }
    await handoffSent()

    expect(await host.rewind(caller, await params(await messageId('fifth')))).toMatchObject({
      ok: true
    })

    expect(await texts()).toEqual(['first', 'second', 'third', 'fourth'])
    expect(rewind).toHaveBeenLastCalledWith(expect.objectContaining({ beforeTurnId: 'fifth' }))
    expect(store.getRecord(HOST_TEST_SESSION)?.pendingHandoff).toBeUndefined()
  })

  it('hands over the earlier harness history again when the first message after a switch is rewound', async () => {
    await openChat('claude', true)
    await send('first', identityOf('claude', 'first'))
    await switchTo('codex')
    await send('second', identityOf('codex', 'second', true))
    await handoffSent()

    expect(await host.rewind(caller, await params(await messageId('second')))).toMatchObject({
      ok: true
    })

    expect(await texts()).toEqual(['first'])
    expect(rewind).not.toHaveBeenCalled()
    expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({
      provider: 'codex',
      providerHandleChain: [],
      pendingHandoff: { kind: 'full', untilItemId: await messageId('first') }
    })
  })

  it('forks a resumed Claude conversation that missed nothing while the chat was on Codex', async () => {
    await openChat('claude', true)
    await send('first', identityOf('claude', 'first'))
    await switchTo('codex')
    await switchTo('claude')
    await send('second', identityOf('claude', 'second'))
    await handoffSent()

    expect(await host.rewind(caller, await params(await messageId('second')))).toMatchObject({
      ok: true
    })

    expect(await texts()).toEqual(['first'])
    expect(forkForRewind).toHaveBeenCalledWith(
      expect.objectContaining({ beforeMessage: { sessionId: CLAUDE_SESSION, uuid: 'second' } })
    )
  })

  async function rewindTo(text: string) {
    expect(await host.rewind(caller, await params(await messageId(text)))).toMatchObject({
      ok: true
    })
  }

  /** The next message takes the history of `first`; the one after it does not. */
  async function expectHistoryOwedOnce(agent: 'claude' | 'codex') {
    const dispatched = () => JSON.stringify(dispatch.mock.calls.at(-1)?.[0].body)
    await send('next', identityOf(agent, 'next', true))
    await handoffSent()
    expect(dispatched()).toContain('first')
    await send('after', identityOf(agent, 'after', true))
    expect(dispatched()).not.toContain('first')
  }

  /** The agent refuses a send it had admitted, so what the send carried is owed again. */
  async function refuseLate(clientMessageId: string) {
    await host.settleLateDispatch({
      sessionId: HOST_TEST_SESSION,
      clientMessageId,
      state: 'rejected',
      ...agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), { surface: 'rejection' })
    })
    expect(store.getRecord(HOST_TEST_SESSION)?.pendingHandoff).toBeDefined()
  }

  /** The other agent's `first`, then `agent` runs `quick` without the handoff: the message sent
   *  ahead of it carried that and was refused only afterwards. */
  async function quickSendWithoutHandoff(agent: 'claude' | 'codex') {
    const other = agent === 'claude' ? 'codex' : 'claude'
    await openChat(other, true)
    await send('first', identityOf(other, 'first'))
    await switchTo(agent)
    const refused = await submit('refused', { state: 'admitted' })
    await handoffSent()
    const turn = (state: 'running' | 'completed') => {
      sink.appendItem(
        { provider: 'quirky', clientMessageId: 'turn-1' },
        {
          kind: 'turn',
          turnId: 'turn-1',
          state,
          startedAt: HOST_TEST_NOW,
          userItemId: agentJournalSubmissionKey(refused)
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      return host.flushStreamedEvents(HOST_TEST_SESSION)
    }
    await turn('running')
    await send('quick', identityOf(agent, 'quick', true))
    await refuseLate(refused)
    await turn('completed')
  }

  it.each([{ undone: false }, { undone: true }])(
    'owes the history once after a rewind to a command its agent ran without it (undone: $undone)',
    async ({ undone }) => {
      await openChat('codex', true)
      await send('first', identityOf('codex', 'first'))
      await switchTo('claude')
      const refused = await submit('refused', { state: 'admitted' })
      await handoffSent()
      await refuseLate(refused)
      await send('/review', identityOf('claude', '/review'))
      await switchTo('codex')

      const request = await params(await messageId('/review'))
      expect(await host.rewind(caller, request)).toMatchObject({ ok: true })

      expect(await texts()).toEqual(['first'])
      expect(forkForRewind).not.toHaveBeenCalled()
      expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({
        provider: 'claude',
        providerHandleChain: [],
        pendingHandoff: { kind: 'full', untilItemId: await messageId('first') }
      })
      if (undone) {
        await undo(request.envelope.clientOperationId)
        expect(await texts()).toEqual(['first', '/review'])
        expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({
          provider: 'codex',
          pendingHandoff: { kind: 'full', untilItemId: await messageId('/review') }
        })
      }

      const agent = undone ? 'codex' : 'claude'
      await expectHistoryOwedOnce(agent)
    }
  )

  it.each(['claude', 'codex'] as const)(
    'hands %s the history again when the later message that carried it is rewound',
    async (agent) => {
      await quickSendWithoutHandoff(agent)
      await send('third', identityOf(agent, 'third', true))
      await handoffSent()
      await send('fourth', identityOf(agent, 'fourth', true))
      const nativeRewind = agent === 'claude' ? forkForRewind : rewind

      await rewindTo('fourth')
      expect(await texts()).toEqual(['first', 'quick', 'third'])
      expect(nativeRewind).toHaveBeenCalledOnce()

      // That cut dropped the refused message and gave the rest the provider's keys.
      await rewindTo('third')
      expect(await texts()).toEqual(['first', 'quick'])
      expect(nativeRewind).toHaveBeenCalledOnce()
      expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({
        provider: agent,
        providerHandleChain: [],
        pendingHandoff: { kind: 'full', untilItemId: await messageId('quick') }
      })
    }
  )

  it.each(['claude', 'codex'] as const)(
    'hands %s the history again at a message kept from before the rewound one that carried it',
    async (agent) => {
      await quickSendWithoutHandoff(agent)
      await send('/review', identityOf(agent, '/review', true))
      await send('third', identityOf(agent, 'third', true))
      await handoffSent()
      await rewindTo('third')
      expect(await texts()).toEqual(['first', 'quick', '/review'])
      await send('third again', identityOf(agent, 'third again', true))
      await handoffSent()

      await rewindTo('/review')

      expect(await texts()).toEqual(['first', 'quick'])
      expect(agent === 'claude' ? forkForRewind : rewind).not.toHaveBeenCalled()
      expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({
        provider: agent,
        providerHandleChain: [],
        pendingHandoff: { kind: 'full', untilItemId: await messageId('quick') }
      })
      await expectHistoryOwedOnce(agent)
    }
  )

  it('takes the first message as the one that carried the history on a row an older host wrote', async () => {
    await openChat('claude', true)
    await send('first', identityOf('claude', 'first'))
    await switchTo('codex')
    await send('second', identityOf('codex', 'second', true))
    await handoffSent()
    await send('third', identityOf('codex', 'third', true))
    const { items } = await host.journalSnapshot(HOST_TEST_SESSION)
    const row = items.find(({ body }) => body.kind === 'switch')?.body
    if (row?.kind !== 'switch' || row.handoff.state !== 'sent') {
      throw new Error('the switch row does not say its handoff was sent')
    }
    const { carriedBy: _carriedBy, ...handoff } = row.handoff
    sink.appendItem(
      switchItemIdentity(1),
      { ...row, handoff },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await host.flushStreamedEvents(HOST_TEST_SESSION)

    await rewindTo('third')
    expect(rewind).toHaveBeenCalledOnce()
    await rewindTo('second')

    expect(rewind).toHaveBeenCalledOnce()
    expect(await texts()).toEqual(['first'])
    expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({
      providerHandleChain: [],
      pendingHandoff: { kind: 'full', untilItemId: await messageId('first') }
    })
  })

  it('hands over what a resumed conversation still lacked when it was left', async () => {
    await quickSendWithoutHandoff('claude')
    await switchTo('codex')
    await switchTo('claude')
    await send('second', identityOf('claude', 'second'))
    await handoffSent()

    await rewindTo('second')

    expect(await texts()).toEqual(['first', 'quick'])
    expect(forkForRewind).not.toHaveBeenCalled()
    expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({
      provider: 'claude',
      providerHandleChain: [],
      pendingHandoff: { kind: 'full', untilItemId: await messageId('quick') }
    })
  })

  it.each([
    { agent: 'claude', linkedByRewind: true },
    { agent: 'claude', linkedByRewind: false },
    { agent: 'codex', linkedByRewind: true },
    { agent: 'codex', linkedByRewind: false }
  ] as const)(
    'restores $agent files again after an undo (snapshots linked by the rewind: $linkedByRewind)',
    async ({ agent, linkedByRewind }) => {
      await openChat(agent, true)
      const cwd = await gitWorkspace()
      await store.pinLaunchDirectory(HOST_TEST_SESSION, cwd)
      const file = join(cwd, 'work.txt')
      for (const text of ['first', 'second', 'third']) {
        clock += 1
        await writeFile(file, `before the ${text} turn`)
        await send(text, identityOf(agent, text))
      }
      await writeFile(file, 'after every turn')
      const request = await params(await messageId('third'), undefined, true)
      expect(await host.rewind(caller, request)).toMatchObject({
        ok: true,
        value: { filesRestored: true }
      })
      expect(await readFile(file, 'utf8')).toBe('before the third turn')
      if (!linkedByRewind) {
        // As a build from before checkpoints kept their link left them.
        openTestJournalHostDatabase(directory).db.exec(
          'UPDATE journal_rewind_checkpoints SET provider_item_id = NULL'
        )
      }
      await undo(request.envelope.clientOperationId)
      expect(await readFile(file, 'utf8')).toBe('after every turn')

      expect(
        await host.rewind(caller, await params(await messageId('second'), undefined, true))
      ).toMatchObject({ ok: true, value: { filesRestored: true } })

      expect(await readFile(file, 'utf8')).toBe('before the second turn')
      expect(await texts()).toEqual(['first'])
      expect(
        await host.rewindCheckpoints.checkRewindCheckpoint(
          HOST_TEST_SESSION,
          await messageId('first')
        )
      ).toEqual({ canRestoreFiles: true })
    }
  )

  it('refuses a message behind a clear instead of starting fresh there', async () => {
    await openChat('claude', true)
    claudeTurn('prompt-1', 'user')
    claudeTurn('answer-1', 'assistant')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    const fields = { command: 'clear' as const }
    expect(
      await host.conversationCommand(caller, {
        ...fields,
        envelope: {
          sessionId: HOST_TEST_SESSION,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.conversationCommand',
            sessionId: HOST_TEST_SESSION,
            fields
          })
        }
      })
    ).toMatchObject({ ok: true })

    expect(await host.rewind(caller, await params(claudeKey('prompt-1')))).toMatchObject({
      ok: false,
      refusal: { rewindReason: 'invalid-target' }
    })
    expect(await texts()).toEqual(['prompt-1', 'answer-1'])
  })

  it.each(['undo', 'expire'] as const)('retains workspace checkpoints until %s', async (mode) => {
    await openChat('codex', false)
    const sessionId = HOST_TEST_SESSION
    const itemId = codexKey('turn-2')
    const cwd = await gitWorkspace()
    const file = join(cwd, 'work.txt')
    await writeFile(file, 'before the turn')
    const database = openTestJournalHostDatabase(directory)
    const storage = rewindCheckpointStorage(database)
    const checkpoints = new RewindCheckpointService(storage, createStructuredAgentSessionLogger())
    await checkpoints.captureTurnBaseline({ sessionId, itemId, cwd })
    await writeFile(file, 'after the turn')
    codexTurn('turn-1', 'user')
    codexTurn('turn-2', 'user')
    codexTurn('turn-2-reply', 'assistant')
    await host.flushStreamedEvents(sessionId)
    const request = await params(itemId, undefined, true)
    const action = {
      sessionId,
      action: 'restore' as const,
      operationId: request.envelope.clientOperationId
    }
    expect(await host.rewind(caller, request)).toMatchObject({
      ok: true,
      value: { filesRestored: true }
    })
    expect(await readFile(file, 'utf8')).toBe('before the turn')
    expect((await storage.read({ kind: 'lookup', sessionId, itemId }))?.status).toBe('ready')
    if (mode === 'expire') {
      expect(expireJournalRewindUndo(database, sessionId)).toBe(false)
      const journal = await openAgentSessionJournal({
        identity: journalIdentityFor(store.getRecord(sessionId)!, hostTestAttachParams(null)),
        database
      })
      try {
        await journal.appendItem(
          { provider: 'quirky', clientMessageId: 'later-work' },
          hostTestMessage('later work'),
          {
            fence: store.getRecord(sessionId)!.lease.runtimeFence,
            turnScope: AGENT_JOURNAL_THREAD_SCOPE
          }
        )
      } finally {
        await journal.close()
      }
      expect(expireJournalRewindUndo(database, sessionId)).toBe(true)
      await checkpoints.drainDeletingCheckpoints()
      expect(await storage.read({ kind: 'list-session', sessionId })).toEqual([])
      expect(await host.undoRewind(action)).toEqual({ ok: false, reason: 'undo-unavailable' })
      expect(await readFile(file, 'utf8')).toBe('before the turn')
      return
    }
    database.db.exec(`CREATE TRIGGER reject_undo_cut BEFORE INSERT ON journal_rows
      WHEN json_extract(NEW.row_json, '$.reason') = 'handle_forked'
      BEGIN SELECT RAISE(ABORT, 'journal unavailable'); END`)
    try {
      expect(await host.undoRewind(action)).toEqual({ ok: false, reason: 'file-restore-failed' })
      expect(await readFile(file, 'utf8')).toBe('before the turn')
      expect(await texts()).toEqual(['turn-1'])
    } finally {
      database.db.exec('DROP TRIGGER reject_undo_cut')
    }
    expect(await host.undoRewind(action)).toMatchObject({ ok: true })
    expect(await readFile(file, 'utf8')).toBe('after the turn')
    expect(await texts()).toEqual(['turn-1', 'turn-2', 'turn-2-reply'])
    expect((await storage.read({ kind: 'lookup', sessionId, itemId }))?.status).toBe('ready')
  })

  it('retains the original handle and transcript when the portable cut cannot commit', async () => {
    await openChat('codex', false)
    codexTurn('turn-1', 'user')
    codexTurn('turn-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    const previous = store.getRecord(HOST_TEST_SESSION)!.providerHandleChain
    const db = openTestJournalHostDatabase(directory).db
    db.exec(`CREATE TRIGGER reject_portable_cut BEFORE INSERT ON journal_rows
              WHEN json_extract(NEW.row_json, '$.reason') = 'handle_forked'
              BEGIN SELECT RAISE(ABORT, 'journal unavailable'); END`)
    try {
      await expect(host.rewind(caller, await params(codexKey('turn-2')))).rejects.toThrow(
        'journal unavailable'
      )
    } finally {
      db.exec('DROP TRIGGER reject_portable_cut')
    }
    expect(await texts()).toEqual(['turn-1', 'turn-2'])
    expect(store.getRecord(HOST_TEST_SESSION)!.providerHandleChain).toEqual(previous)
  })

  it('starts a harness without native rewind fresh, owed the history up to the turn', async () => {
    await openChat('codex', false)
    codexTurn('turn-1', 'user')
    codexTurn('turn-1-reply', 'assistant')
    codexTurn('turn-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('claude')
    claudeTurn('claude-1', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    const originalSegment = store.getRecord(HOST_TEST_SESSION)!.dormantSegments![0]!.segmentId

    const result = await host.rewind(caller, await params(codexKey('turn-2')))

    expect(result).toMatchObject({ ok: true })
    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record).toMatchObject({ provider: 'codex', liveSegmentId: originalSegment })
    expect(record.providerHandleChain).toEqual([])
    expect(record.dormantSegments ?? []).toEqual([])
    const { items } = await host.journalSnapshot(HOST_TEST_SESSION)
    expect(await texts()).toEqual(['turn-1', 'turn-1-reply'])
    const row = items.at(-1)
    expect(row?.body).toMatchObject({
      kind: 'switch',
      origin: 'rewind',
      toAgent: 'codex',
      handoff: { state: 'pending' }
    })
    expect(record.pendingHandoff).toEqual({
      switchItemId: row?.itemId,
      kind: 'full',
      sinceItemId: null,
      untilItemId: codexKey('turn-1-reply'),
      carriedPrompts: [],
      planDraft: null
    })
  })

  it('keeps the turns a fresh rewind retains on the harness it returned to', async () => {
    await openChat('codex', false)
    codexTurn('turn-1', 'user')
    codexTurn('turn-1-reply', 'assistant')
    codexTurn('turn-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('claude')
    claudeTurn('claude-1', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)

    expect(await host.rewind(caller, await params(codexKey('turn-2')))).toMatchObject({ ok: true })

    const record = store.getRecord(HOST_TEST_SESSION)!
    const { items } = await host.journalSnapshot(HOST_TEST_SESSION)
    expect(items.at(-1)?.body).toMatchObject({
      kind: 'switch',
      fromAgent: 'codex',
      toAgent: 'codex',
      fromSegmentId: record.liveSegmentId,
      toSegmentId: record.liveSegmentId
    })
    expect(segmentOfItem(items, record, codexKey('turn-1-reply'))).toMatchObject({
      agent: 'codex',
      live: true
    })
    const handoff = buildPendingHarnessHandoff({
      items,
      pending: record.pendingHandoff!,
      agent: 'codex',
      model: undefined,
      transcriptPath: '/tmp/full.md'
    })
    expect(handoff.text).toContain('Codex: turn-1-reply')
    expect(handoff.text).not.toContain('Claude:')
  })

  it('drops a dormant segment of the target harness that started after the target turn', async () => {
    await openChat('claude', true)
    claudeTurn('prompt-1', 'user')
    claudeTurn('answer-1', 'assistant')
    claudeTurn('prompt-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('codex')
    codexTurn('codex-1', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('claude')
    claudeTurn('prompt-3', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({ provider: 'claude' })
    expect(
      store.getRecord(HOST_TEST_SESSION)!.dormantSegments?.map((segment) => segment.provider)
    ).toEqual(['codex'])

    expect(await host.rewind(caller, await params(claudeKey('prompt-2')))).toMatchObject({
      ok: true
    })

    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record.provider).toBe('claude')
    expect(record.dormantSegments ?? []).toEqual([])
    expect(record.pendingHandoff).toBeUndefined()
    expect(await texts()).toEqual(['prompt-1', 'answer-1'])
    expect(
      (await host.journalSnapshot(HOST_TEST_SESSION)).items.map((i) => i.body.kind)
    ).not.toContain('switch')
  })

  it('leaves the chat on its segments and its journal untouched when the target harness refuses', async () => {
    await claudeThenCodex()
    const before = store.getRecord(HOST_TEST_SESSION)!
    const journalBefore = (await host.journalSnapshot(HOST_TEST_SESSION)).items
    forkForRewind.mockResolvedValueOnce({ ok: false, reason: 'provider-refused' })

    expect(await host.rewind(caller, await params(claudeKey('prompt-2')))).toMatchObject({
      ok: false
    })

    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record).toMatchObject({
      provider: before.provider,
      liveSegmentId: before.liveSegmentId,
      accountHome: before.accountHome
    })
    expect(record.providerHandleChain).toEqual(before.providerHandleChain)
    expect(record.dormantSegments).toEqual(before.dormantSegments)
    expect(record.pendingHandoff).toEqual(before.pendingHandoff)
    expect((await host.journalSnapshot(HOST_TEST_SESSION)).items).toEqual(journalBefore)
  })

  it('puts a chat back on its segments when the journal cut of a fresh rewind fails', async () => {
    await openChat('codex', false)
    codexTurn('turn-1', 'user')
    codexTurn('turn-1-reply', 'assistant')
    codexTurn('turn-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('claude')
    claudeTurn('claude-1', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    const before = store.getRecord(HOST_TEST_SESSION)!
    const journalBefore = (await host.journalSnapshot(HOST_TEST_SESSION)).items
    const cut = vi
      .spyOn(AgentSessionJournal.prototype, 'replaceEpochItems')
      .mockRejectedValueOnce(new Error('journal cut failed'))

    const outcome = await host.rewind(caller, await params(codexKey('turn-2'))).catch(() => null)
    expect(cut).toHaveBeenCalledOnce()
    cut.mockRestore()

    expect(outcome?.ok ?? false).toBe(false)
    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record).toMatchObject({
      provider: 'claude',
      liveSegmentId: before.liveSegmentId
    })
    expect(record.providerHandleChain).toEqual(before.providerHandleChain)
    expect(record.dormantSegments).toEqual(before.dormantSegments)
    expect(record.pendingHandoff).toEqual(before.pendingHandoff)
    expect((await host.journalSnapshot(HOST_TEST_SESSION)).items).toEqual(journalBefore)
  })

  it('rewinds a native harness through its own rewind when the target is on its segment', async () => {
    await openChat('codex', true)
    codexTurn('turn-1', 'user')
    codexTurn('turn-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('claude')
    claudeTurn('claude-1', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    expect(await host.rewind(caller, await params(codexKey('turn-2')))).toMatchObject({ ok: true })
    expect(rewind).toHaveBeenCalledOnce()
    expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({ provider: 'codex' })
    expect(store.getRecord(HOST_TEST_SESSION)?.dormantSegments ?? []).toEqual([])
    expect(await texts()).toEqual(['turn-1'])
  })
})

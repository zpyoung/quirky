// Switching a chat's harness against the real host, record store and journal; the adapter is the
// one double. The chat starts on Claude, as in the scenarios.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../shared/agent-session-provider-handle-encoding'
import { switchItemIdentity } from '../../../shared/agent-session-switch-item'
import { structuredAgentSessionPayloadFingerprint } from '../../../shared/structured-agent-session-mutation'
import {
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../shared/protocol-version'
import { KIMI_COPILOT_CHAT_CAPABILITY } from '../../../shared/structured-agent-session-surface-capabilities'
import {
  AGENT_SESSION_SWITCH_HARNESS_METHOD,
  type AgentSessionSwitchHarnessParams
} from '../../../shared/rpc-contract/structured-agent-session-switch-params'
import {
  ACP_HANDLE_TRANSPORT,
  acpStructuredAgentDefinition
} from '../../acp/acp-structured-agent-definitions'
import { COPILOT_LAUNCH_SPEC } from '../../copilot/copilot-acp-launch-spec'
import { KIMI_LAUNCH_SPEC } from '../../kimi/kimi-acp-launch-spec'
import type { RpcContext } from '../../runtime/rpc/core'
import { STRUCTURED_AGENT_SESSION_SWITCH_METHODS } from '../../runtime/rpc/methods/structured-agent-session-switch'
import type { AgentSessionRecordStore } from '../../runtime/agent-session-record-store'
import { openTestAgentSessionRecordStore } from '../../runtime/agent-session-record-store-test-harness'
import { openTestJournalHostDatabase } from '../agent-session-journal/journal-host-database-test-support'
import { AgentSessionJournal } from '../agent-session-journal/journal-store'
import {
  AgentSessionAcquisitionRefusal,
  type StructuredAgentSessionAdapter
} from '../agent-session-wire/structured-agent-session-adapter'
import { StructuredAgentRegistry } from '../agent-session-wire/structured-agent-registry'
import {
  claudeAndCodexDeclared,
  structuredAgentsDeclaringNothing
} from '../agent-session-wire/structured-agent-session-adapter-router-test-support'
import type { StructuredAgentSessionEventSink } from '../agent-session-wire/structured-agent-session-event-sink'
import { StructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-host'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId,
  resetHostTestOperationIds
} from '../agent-session-wire/structured-agent-session-host-test-data'
import { setStructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-registry'
import { recordingStructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger-test-support'
import type { HarnessSwitchPorts } from './harness-switch-operation'

const CALLER = { callerKey: 'client-1' }
const CLAUDE_SESSION = '33333333-3333-4333-8333-333333333333'
const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' }
const CODEX_HOME = { variable: 'CODEX_HOME', path: '/home/dev/.codex' }
const NEW_CODEX_HOME = { variable: 'CODEX_HOME', path: '/home/dev/.codex-work' }

let root: string
let store: AgentSessionRecordStore
let host: StructuredAgentSessionHost
let events: StructuredAgentSessionEventSink | undefined
let acquired: string[]
let log: ReturnType<typeof recordingStructuredAgentSessionLogger>
let failStart: { agent: string; error: Error; resumedOnly?: true } | null
let holdStart: { agent: string; release: Promise<void> } | null
let holdOpen: Promise<void> | null
let dispatch: Mock<StructuredAgentSessionAdapter['dispatch']>
let closeSession: Mock<NonNullable<StructuredAgentSessionAdapter['closeSession']>>
let ports: {
  resolveAccountHome: Mock<HarnessSwitchPorts['resolveAccountHome']>
  accountHomeResolves: Mock<HarnessSwitchPorts['accountHomeResolves']>
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-harness-switch-'))
  resetHostTestOperationIds()
  events = undefined
  acquired = []
  log = recordingStructuredAgentSessionLogger()
  failStart = null
  holdStart = null
  holdOpen = null
  dispatch = vi.fn(async () => ({ state: 'admitted' as const }))
  closeSession = vi.fn(async () => true)
  ports = {
    resolveAccountHome: vi.fn(async (agent: string) =>
      agent === 'claude' ? CLAUDE_HOME : CODEX_HOME
    ),
    accountHomeResolves: vi.fn(async () => true)
  }
  store = await openTestAgentSessionRecordStore(root)
  host = new StructuredAgentSessionHost({
    agents: new StructuredAgentRegistry([
      ...claudeAndCodexDeclared().registrations(),
      ...structuredAgentsDeclaringNothing(
        [KIMI_LAUNCH_SPEC, COPILOT_LAUNCH_SPEC].map(acpStructuredAgentDefinition)
      ).registrations()
    ]),
    logger: log.logger,
    store,
    adapter: {
      acquire: async ({ identity, fence, spawnToken, events: sink }) => {
        if (holdStart?.agent === identity.agent) {
          await holdStart.release
        }
        const resuming = (store.getRecord(identity.sessionId)?.providerHandleChain.length ?? 0) > 0
        if (failStart?.agent === identity.agent && (!failStart.resumedOnly || resuming)) {
          throw failStart.error
        }
        acquired.push(identity.agent)
        events = sink
        return {
          process: {
            hostId: 'local',
            pid: 4000 + acquired.length,
            processStartTimeMs: 1_700_000_000_000,
            spawnToken
          },
          acquisitionGeneration: `generation-${acquired.length}`,
          link: {
            linkId: `link-${identity.agent}-${fence}`,
            handle:
              identity.agent === 'claude'
                ? claudeProviderHandle(CLAUDE_SESSION, 'leaf-1')
                : identity.agent === 'codex'
                  ? codexProviderHandle(THREAD)
                  : { transport: ACP_HANDLE_TRANSPORT, agent: identity.agent, nativeId: THREAD },
            origin: store.getRecord(identity.sessionId)?.providerHandleChain.length
              ? ('resumed' as const)
              : ('created' as const),
            mintedAtFence: fence,
            observedAt: NOW
          }
        }
      },
      open: async () => {
        await holdOpen
        return { reportedOptions: { model: '' } }
      },
      dispatch,
      closeSession,
      acknowledgeSessionRelease: vi.fn(),
      releaseAcquisition: vi.fn(async () => true),
      cancelTurn: vi.fn(async () => ({ cancelled: true })),
      answerPrompt: vi.fn(async () => undefined),
      setOption: vi.fn(async () => undefined)
    },
    journalDatabase: openTestJournalHostDatabase(root),
    claimKeyId: 'key-1',
    now: () => NOW
  })
  expect(
    await host.attach(
      CALLER,
      hostTestAttachParams(null, {
        provider: 'claude',
        agent: 'claude',
        accountHome: CLAUDE_HOME,
        providerHandle: { kind: 'claude', sessionId: CLAUDE_SESSION, leafUuid: 'leaf-1' }
      })
    )
  ).toMatchObject({ ok: true })
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await host.flushAllStreamedEvents()
  await rm(root, { recursive: true, force: true })
})

type SwitchFields = Omit<AgentSessionSwitchHarnessParams, 'envelope'>

/** A call as a client makes it: the fence it last read and the fingerprint of its own fields. */
function switchCall(
  agent: string,
  overrides: Partial<SwitchFields> = {},
  envelope: Partial<AgentSessionSwitchHarnessParams['envelope']> = {}
): AgentSessionSwitchHarnessParams {
  const fields: SwitchFields = { agent, interrupt: 'none', carryPrompts: true, ...overrides }
  return {
    envelope: {
      sessionId: SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: record().lease.runtimeFence,
      payloadFingerprint: structuredAgentSessionPayloadFingerprint({
        method: AGENT_SESSION_SWITCH_HARNESS_METHOD,
        sessionId: SESSION,
        fields
      }),
      ...envelope
    },
    ...fields
  }
}

function switchTo(agent: string, overrides: Partial<SwitchFields> = {}) {
  return host.switchHarness(CALLER, switchCall(agent, overrides), ports)
}

function switchedSegmentId(result: Awaited<ReturnType<typeof switchTo>>): string {
  return 'status' in result && result.status === 'switched' ? result.segmentId : ''
}

function switchedItemId(result: Awaited<ReturnType<typeof switchTo>>): string {
  return 'status' in result && result.status === 'switched' ? result.switchItemId : ''
}

function record() {
  return store.getRecord(SESSION)!
}

async function items() {
  return (await host.journalSnapshot(SESSION)).items
}

async function itemBody(itemId: string) {
  return (await items()).find((item) => item.itemId === itemId)?.body
}

function mutationEnvelope(method: string, fields: Record<string, unknown>) {
  return {
    sessionId: SESSION,
    clientOperationId: hostTestOperationId(),
    expectedRuntimeFence: record().lease.runtimeFence,
    payloadFingerprint: structuredAgentSessionPayloadFingerprint({
      method,
      sessionId: SESSION,
      fields
    })
  }
}

async function send(text: string): Promise<string> {
  const body = hostTestMessage(text)
  const envelope = mutationEnvelope('agentSession.send', { body })
  expect(await host.send(CALLER, { envelope, body })).toMatchObject({ ok: true })
  return envelope.clientOperationId
}

function appendRunningTurn(): void {
  events!.appendItem(
    { provider: 'legacy', agent: 'claude', sessionId: SESSION, recordId: 'turn:turn-1' },
    { kind: 'turn', turnId: 'turn-1', state: 'running' },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

async function appendReply(agent: string, recordId: string): Promise<string> {
  const identity = { provider: 'legacy', agent, sessionId: SESSION, recordId } as const
  events!.appendItem(
    identity,
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: recordId }] },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await host.flushStreamedEvents(SESSION)
  return agentJournalItemKey(identity)
}

function appendPlanAwaitingApproval(text: string): void {
  events!.appendItem(
    { provider: 'legacy', agent: 'claude', sessionId: SESSION, recordId: 'plan-approval-1' },
    {
      kind: 'approval',
      title: 'Approve plan',
      detail: null,
      subject: { kind: 'plan', text },
      options: [{ id: 'allow', label: 'Allow' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

function appendPendingApproval(): void {
  events!.appendItem(
    { provider: 'legacy', agent: 'claude', sessionId: SESSION, recordId: 'approval-1' },
    {
      kind: 'approval',
      title: 'Run command',
      detail: 'rm -rf build && pnpm build',
      options: [{ id: 'allow', label: 'Allow' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

describe('switching an idle chat', () => {
  it('makes the target live, files the old segment away and sends nothing to any model', async () => {
    const claude = record()
    const result = await switchTo('codex')

    expect(result).toMatchObject({ status: 'switched', resumed: false })
    const switched = record()
    expect(switched).toMatchObject({
      provider: 'codex',
      liveSegmentId: switchedSegmentId(result),
      pendingHandoff: { kind: 'full', untilItemId: null }
    })
    expect(switched.accountHome).toEqual(CODEX_HOME)
    expect(switched.dormantSegments).toHaveLength(1)
    expect(switched.dormantSegments?.[0]).toMatchObject({
      provider: 'claude',
      accountHome: CLAUDE_HOME,
      providerHandleChain: claude.providerHandleChain
    })
    expect(dispatch).not.toHaveBeenCalled()
    expect(acquired).toEqual(['claude', 'codex'])
    expect(closeSession).toHaveBeenCalled()
  })

  it('writes a switch row naming both agents, with the handoff pending', async () => {
    const result = await switchTo('codex')

    expect(result).toMatchObject({ status: 'switched' })
    const switchItemId = switchedItemId(result)
    expect(switchItemId).toBe(agentJournalItemKey(switchItemIdentity(1)))
    expect(await itemBody(switchItemId)).toMatchObject({
      kind: 'switch',
      fromAgent: 'claude',
      toAgent: 'codex',
      fromSegmentId: expect.stringMatching(/^seg_/),
      resumed: false,
      handoff: { state: 'pending' },
      origin: 'switch'
    })
    expect(record().pendingHandoff?.switchItemId).toBe(switchItemId)
  })

  it('shows the new agent wherever the chat is read', async () => {
    await switchTo('codex')

    expect(host.sessionAgent(SESSION)).toBe('codex')
    expect(host.listSessionTabs()).toContainEqual(
      expect.objectContaining({ sessionId: SESSION, agent: 'codex' })
    )
  })

  it('lands the permission mode on the most access the target offers, and says so on the row', async () => {
    await store.replaceSessionOptions({
      sessionId: SESSION,
      fence: record().lease.runtimeFence,
      now: NOW,
      permissionMode: 'accept-edits'
    })

    const result = await switchTo('codex')

    expect(result).toMatchObject({
      status: 'switched',
      permission: { from: 'accept-edits', to: 'ask' }
    })
    expect(record().permissionMode).toBe('ask')
    expect(await itemBody(switchedItemId(result))).toMatchObject({
      permission: { from: 'accept-edits', to: 'ask' }
    })
  })

  it.each([
    ['kimi', 'phone', 'ask'],
    ['copilot', 'phone', 'ask'],
    ['kimi', 'desktop', 'full-access'],
    ['copilot', 'desktop', 'full-access']
  ] as const)(
    'switches to %s from %s without granting unapproved access',
    async (agent, client, mode) => {
      await store.replaceSessionOptions({
        sessionId: SESSION,
        fence: record().lease.runtimeFence,
        now: NOW,
        permissionMode: 'full-access'
      })
      setStructuredAgentSessionHost(host)
      const transport =
        client === 'phone'
          ? {
              caller: { kind: 'paired-device' as const, deviceId: 'phone' },
              clientKind: 'mobile' as const,
              clientCapabilities: [
                STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
                STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
                KIMI_COPILOT_CHAT_CAPABILITY
              ]
            }
          : { caller: { kind: 'desktop' as const } }
      const context: RpcContext = {
        ...transport,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the installed host does not need a runtime installer; switch needs only the account resolver.
        runtime: {
          resolveStructuredAgentAccountHome: async () => ({
            variable: agent === 'kimi' ? 'KIMI_CODE_HOME' : 'COPILOT_HOME',
            path: root
          })
        } as unknown as RpcContext['runtime']
      }
      const result = await STRUCTURED_AGENT_SESSION_SWITCH_METHODS[0]!.handler(
        switchCall(agent),
        context
      )
      expect(result).toMatchObject({
        status: 'switched',
        permission: mode === 'ask' ? { from: 'full-access', to: 'ask' } : null
      })
      expect(record()).toMatchObject({ provider: agent, permissionMode: mode })
    }
  )

  it('starts the target on the options it was asked for', async () => {
    await switchTo('codex', { options: { model: 'gpt-6' } })

    expect(record().options).toEqual({ model: 'gpt-6' })
  })

  it('refuses the agent the chat is already on', async () => {
    expect(await switchTo('claude')).toEqual({ status: 'refused', reason: 'same-agent' })
  })

  it('refuses an agent this host does not run', async () => {
    expect(await switchTo('not-an-agent')).toEqual({
      status: 'refused',
      reason: 'agent-unavailable'
    })
    expect(record().provider).toBe('claude')
  })

  it('refuses a chat this host does not hold', async () => {
    const result = await host.switchHarness(
      CALLER,
      {
        envelope: {
          sessionId: 'session-missing',
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: 1,
          payloadFingerprint: '0'.repeat(64)
        },
        agent: 'codex',
        interrupt: 'none',
        carryPrompts: true
      },
      ports
    )

    expect(result).toEqual({ status: 'refused', reason: 'session-not-found' })
  })

  it('refuses while a rewind is pending, and leaves the chat as it was', async () => {
    await store.transitionHandoff(SESSION, (current) => ({
      ...current,
      rewind: {
        operationId: 'rewind-1',
        callerKey: 'client-1',
        itemId: 'item-1',
        expectedEpoch: 'epoch-1',
        phase: 'prepared'
      }
    }))

    expect(await switchTo('codex')).toEqual({ status: 'refused', reason: 'rewind-in-progress' })
    expect(record().provider).toBe('claude')
    expect(record().dormantSegments).toBeUndefined()
  })
})

describe('switching a chat that is working', () => {
  it('answers busy and changes nothing while a turn runs and the person has not agreed to stop it', async () => {
    appendRunningTurn()
    await host.flushStreamedEvents(SESSION)

    const result = await switchTo('codex', { interrupt: 'none' })

    expect(result).toMatchObject({ status: 'busy', turnRunning: true, pendingPrompts: [] })
    expect(record().provider).toBe('claude')
    expect(closeSession).not.toHaveBeenCalled()
  })

  it('stops the turn and switches when the person agreed', async () => {
    appendRunningTurn()
    await host.flushStreamedEvents(SESSION)

    const result = await switchTo('codex', { interrupt: 'stop-turn-and-background' })

    expect(result).toMatchObject({ status: 'switched' })
    expect(record().provider).toBe('codex')
    const turn = (await items()).find((item) => item.body.kind === 'turn')
    expect(turn?.body).not.toMatchObject({ state: 'running' })
  })

  it('answers busy with each pending prompt when the person would not carry them over', async () => {
    appendPendingApproval()
    await host.flushStreamedEvents(SESSION)

    const result = await switchTo('codex', { carryPrompts: false })

    expect(result).toMatchObject({
      status: 'busy',
      pendingPrompts: [
        { kind: 'approval', fromAgent: 'claude', text: 'rm -rf build && pnpm build' }
      ]
    })
    expect(record().provider).toBe('claude')
  })

  it('pins each pending prompt in the handoff when the person carried them over', async () => {
    appendPendingApproval()
    await host.flushStreamedEvents(SESSION)

    const result = await switchTo('codex', { carryPrompts: true })

    expect(result).toMatchObject({ status: 'switched' })
    expect(record().pendingHandoff?.carriedPrompts).toEqual([
      { kind: 'approval', fromAgent: 'claude', text: 'rm -rf build && pnpm build' }
    ])
  })
})

describe('switching while a plan waits for approval', () => {
  it('pins the draft as not yet approved and starts the target in ask mode', async () => {
    await store.replaceSessionOptions({
      sessionId: SESSION,
      fence: record().lease.runtimeFence,
      now: NOW,
      permissionMode: 'plan'
    })
    appendPlanAwaitingApproval('Keep the API compatible')
    await host.flushStreamedEvents(SESSION)
    expect((await items()).find((item) => item.body.kind === 'plan')?.body).toMatchObject({
      status: 'waiting'
    })

    const result = await switchTo('codex', { interrupt: 'stop-turn-and-background' })

    expect(result).toMatchObject({ status: 'switched' })
    expect(record().permissionMode).toBe('ask')
    expect(record().pendingHandoff?.planDraft).toEqual({ text: 'Keep the API compatible' })
    expect(record().pendingHandoff?.carriedPrompts).toEqual([])
  })
})

describe('switching back', () => {
  it('resumes the agent’s own segment and owes only a catch-up', async () => {
    await switchTo('codex')
    const claudeSegment = record().dormantSegments![0]!

    const back = await switchTo('claude')

    expect(back).toMatchObject({
      status: 'switched',
      resumed: true,
      segmentId: claudeSegment.segmentId
    })
    const resumed = record()
    expect(resumed).toMatchObject({
      provider: 'claude',
      liveSegmentId: claudeSegment.segmentId,
      pendingHandoff: { kind: 'catch-up', sinceItemId: claudeSegment.endedAfterItemId }
    })
    expect(resumed.providerHandleChain[0]?.handle).toEqual(
      claudeSegment.providerHandleChain[0]?.handle
    )
    expect(resumed.dormantSegments?.map((segment) => segment.provider)).toEqual(['codex'])
    expect(await itemBody(switchedItemId(back))).toMatchObject({
      kind: 'switch',
      fromAgent: 'codex',
      toAgent: 'claude',
      resumed: true
    })
  })

  it('starts the agent fresh with a full handoff when its own account is gone', async () => {
    await switchTo('codex')
    await switchTo('claude')
    ports.accountHomeResolves.mockResolvedValue(false)
    ports.resolveAccountHome.mockImplementation(async (agent) =>
      agent === 'codex' ? NEW_CODEX_HOME : CLAUDE_HOME
    )

    const result = await switchTo('codex')

    expect(result).toMatchObject({ status: 'switched', resumed: false })
    expect(record().accountHome).toEqual(NEW_CODEX_HOME)
    expect(record().pendingHandoff).toMatchObject({ kind: 'full', sinceItemId: null })
    expect(await itemBody(switchedItemId(result))).toMatchObject({
      resumed: false,
      handoff: { state: 'fresh-fallback', reason: 'account-gone' }
    })
  })

  it('starts the agent fresh when its earlier segment never held a conversation', async () => {
    await switchTo('codex')
    await store.transitionHandoff(SESSION, (current) => ({
      ...current,
      dormantSegments: current.dormantSegments?.map((segment) => ({
        ...segment,
        providerHandleChain: []
      }))
    }))

    const result = await switchTo('claude')

    expect(result).toMatchObject({ status: 'switched', resumed: false })
    expect(await itemBody(switchedItemId(result))).toMatchObject({
      handoff: { state: 'fresh-fallback', reason: 'not-resumable' }
    })
  })
})

describe('a resumed session that cannot be resumed', () => {
  it('starts the same harness fresh with a full handoff', async () => {
    await switchTo('codex')
    const earlier = record().dormantSegments![0]!
    failStart = { agent: 'claude', error: new Error('session not found'), resumedOnly: true }

    const result = await switchTo('claude')

    expect(result).toMatchObject({ status: 'switched', resumed: false })
    const segmentId = switchedSegmentId(result)
    expect(segmentId).not.toBe(earlier.segmentId)
    expect(record()).toMatchObject({
      provider: 'claude',
      liveSegmentId: segmentId,
      providerHandleChain: [expect.anything()],
      pendingHandoff: { kind: 'full', sinceItemId: null }
    })
    expect(await itemBody(switchedItemId(result))).toMatchObject({
      kind: 'switch',
      toSegmentId: segmentId,
      resumed: false,
      handoff: { state: 'fresh-fallback', reason: 'not-resumable' }
    })
    expect(host.sessionAgent(SESSION)).toBe('claude')
  })

  it('undoes the switch when the fresh start fails as well', async () => {
    await switchTo('codex')
    failStart = { agent: 'claude', error: new Error('spawn failed') }

    const result = await switchTo('claude')

    expect(result).toMatchObject({ status: 'refused', reason: 'start-failed' })
    expect(record().provider).toBe('codex')
    expect(host.sessionAgent(SESSION)).toBe('codex')
    expect(await itemBody(agentJournalItemKey(switchItemIdentity(2)))).toMatchObject({
      kind: 'status',
      tone: 'error',
      text: expect.stringContaining('The chat stays on Codex.')
    })
  })

  it('undoes the switch when the fresh segment cannot be written onto the switch row', async () => {
    await switchTo('codex')
    failStart = { agent: 'claude', error: new Error('session not found'), resumedOnly: true }
    const original = record().liveSegmentId
    const append = AgentSessionJournal.prototype.appendItem
    const failing = vi
      .spyOn(AgentSessionJournal.prototype, 'appendItem')
      .mockImplementation(function (this: AgentSessionJournal, identity, body, options) {
        if (body.kind === 'switch' && body.handoff.state === 'fresh-fallback') {
          return Promise.reject(new Error('journal write failed'))
        }
        return append.call(this, identity, body, options)
      })

    try {
      const result = await switchTo('claude')

      expect(result).toMatchObject({ status: 'refused', reason: 'start-failed' })
      expect(failing).toHaveBeenCalled()
      expect(record()).toMatchObject({ provider: 'codex', liveSegmentId: original })
      expect(host.sessionAgent(SESSION)).toBe('codex')
    } finally {
      failing.mockRestore()
    }
  })
})

describe('a target that cannot start', () => {
  it('leaves the chat on the segment it was on and says why on an error row', async () => {
    failStart = {
      agent: 'codex',
      error: new AgentSessionAcquisitionRefusal('signed out', 'notSignedIn')
    }
    const before = record()

    const result = await switchTo('codex')

    expect(result).toMatchObject({ status: 'refused', reason: 'not-signed-in' })
    const after = record()
    expect(after).toMatchObject({
      provider: 'claude',
      providerHandleChain: before.providerHandleChain,
      accountHome: CLAUDE_HOME
    })
    expect(after.dormantSegments).toEqual([])
    expect(after.pendingHandoff).toBeUndefined()
    expect(await itemBody(agentJournalItemKey(switchItemIdentity(1)))).toMatchObject({
      kind: 'status',
      tone: 'error',
      text: expect.stringContaining('The chat stays on Claude.')
    })
    expect(host.sessionAgent(SESSION)).toBe('claude')
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('names the target in the error row', async () => {
    failStart = { agent: 'codex', error: new Error('spawn failed') }

    const result = await switchTo('codex')

    expect(result).toMatchObject({ status: 'refused', reason: 'start-failed' })
    expect(await itemBody(agentJournalItemKey(switchItemIdentity(1)))).toMatchObject({
      text: expect.stringContaining("Couldn't start Codex")
    })
  })
})

describe('what moves with a segment', () => {
  it('takes launch arguments along with their segment and gives a new one none', async () => {
    await store.transitionHandoff(SESSION, (current) => ({ ...current, launchArgs: ['--flag'] }))

    await switchTo('codex')
    expect(record().launchArgs).toBeUndefined()
    expect(record().dormantSegments?.[0]?.launchArgs).toEqual(['--flag'])

    await switchTo('claude')
    expect(record().launchArgs).toEqual(['--flag'])
  })

  it('never lowers the fence', async () => {
    const fence = record().lease.runtimeFence

    await switchTo('codex')
    await switchTo('claude')

    expect(record().lease.runtimeFence).toBeGreaterThanOrEqual(fence)
  })
})

describe('admission', () => {
  it('refuses a stale fence before stopping anything, and changes nothing', async () => {
    appendRunningTurn()
    await host.flushStreamedEvents(SESSION)
    const fence = record().lease.runtimeFence

    const result = await host.switchHarness(
      CALLER,
      switchCall(
        'codex',
        { interrupt: 'stop-turn-and-background' },
        { expectedRuntimeFence: fence + 1 }
      ),
      ports
    )

    expect(result).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_checkpoint_stale', details: { currentFence: fence } }
    })
    expect(record().provider).toBe('claude')
    expect(closeSession).not.toHaveBeenCalled()
    expect(acquired).toEqual(['claude'])
  })

  it('refuses a call that names no fence', async () => {
    const result = await host.switchHarness(
      CALLER,
      switchCall('codex', {}, { expectedRuntimeFence: null }),
      ports
    )

    expect(result).toMatchObject({ ok: false, refusal: { code: 'agent_session_checkpoint_stale' } })
    expect(record().provider).toBe('claude')
  })

  it('answers an identical retry with the original result and switches once', async () => {
    const call = switchCall('codex')

    const first = await host.switchHarness(CALLER, call, ports)
    const acquiredAfterFirst = acquired.length
    const retried = await host.switchHarness(CALLER, call, ports)

    expect(first).toMatchObject({ status: 'switched' })
    expect(retried).toEqual(first)
    expect(acquired).toHaveLength(acquiredAfterFirst)
    expect(record().dormantSegments).toHaveLength(1)
  })

  it('refuses an operation id reused for a different payload', async () => {
    const first = switchCall('codex')
    await host.switchHarness(CALLER, first, ports)

    const reused = await host.switchHarness(
      CALLER,
      switchCall('claude', {}, { clientOperationId: first.envelope.clientOperationId }),
      ports
    )

    expect(reused).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_conflict' }
    })
    expect(record().provider).toBe('codex')
  })

  it('refuses a payload that does not match the fingerprint the client declared', async () => {
    const result = await host.switchHarness(
      CALLER,
      { ...switchCall('codex'), agent: 'claude' },
      ports
    )

    expect(result).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_conflict' }
    })
    expect(record().provider).toBe('claude')
  })

  it('keeps an absent options field out of the fingerprint the client derives', async () => {
    const withoutOptions = switchCall('codex')
    const explicitUndefined = switchCall('codex', { options: undefined })

    expect(withoutOptions.envelope.payloadFingerprint).toBe(
      explicitUndefined.envelope.payloadFingerprint
    )
    expect(await host.switchHarness(CALLER, explicitUndefined, ports)).toMatchObject({
      status: 'switched'
    })
  })
})

describe('a switch that undoes', () => {
  it('puts back the handoff the previous segment still owed', async () => {
    appendPendingApproval()
    await host.flushStreamedEvents(SESSION)
    await switchTo('codex')
    const owed = record().pendingHandoff
    expect(owed?.carriedPrompts).toHaveLength(1)
    failStart = { agent: 'claude', error: new Error('spawn failed') }

    const result = await switchTo('claude')

    expect(result).toMatchObject({ status: 'refused', reason: 'start-failed' })
    expect(record().provider).toBe('codex')
    expect(record().pendingHandoff).toEqual(owed)
  })

  it('restores the previous segment even when the error row cannot be written', async () => {
    failStart = { agent: 'codex', error: new Error('spawn failed') }
    const append = AgentSessionJournal.prototype.appendItem
    const failing = vi
      .spyOn(AgentSessionJournal.prototype, 'appendItem')
      .mockImplementation(function (this: AgentSessionJournal, identity, body, options) {
        if (body.kind === 'status' && body.tone === 'error') {
          return Promise.reject(new Error('journal write failed'))
        }
        return append.call(this, identity, body, options)
      })

    try {
      const result = await switchTo('codex')

      expect(result).toMatchObject({ status: 'refused', reason: 'start-failed' })
      expect(failing).toHaveBeenCalled()
      expect(record()).toMatchObject({ provider: 'claude', accountHome: CLAUDE_HOME })
      expect(record().dormantSegments).toEqual([])
      expect(host.sessionAgent(SESSION)).toBe('claude')
    } finally {
      failing.mockRestore()
    }
  })
})

describe('a rollback that arrives after a newer switch', () => {
  it('leaves the newer switch alone and still refuses its own', async () => {
    let releaseStart!: () => void
    holdStart = {
      agent: 'codex',
      release: new Promise<void>((resolve) => {
        releaseStart = resolve
      })
    }
    failStart = { agent: 'codex', error: new Error('spawn failed') }
    const first = switchTo('codex')
    await vi.waitFor(() => expect(record().provider).toBe('codex'))

    const second = switchTo('claude', { interrupt: 'stop-turn-and-background' })
    releaseStart()
    const [firstResult, secondResult] = await Promise.all([first, second])

    expect(firstResult).toMatchObject({ status: 'refused', reason: 'start-failed' })
    expect(secondResult).toMatchObject({ status: 'switched', resumed: true })
    expect(record()).toMatchObject({
      provider: 'claude',
      liveSegmentId: switchedSegmentId(secondResult)
    })
    expect(host.sessionAgent(SESSION)).toBe('claude')
    const reported = log.entries.map((entry) => entry.message)
    expect(reported).toContain('skipped undoing a harness switch the chat has moved past')
    expect(reported).not.toContain('undoing a harness switch failed')
  })
})

describe('what the outgoing segment ended after', () => {
  it('is its last root-agent row, never a subagent row after it', async () => {
    const rootIdentity = {
      provider: 'legacy',
      agent: 'claude',
      sessionId: SESSION,
      recordId: 'message-root'
    } as const
    events!.appendItem(
      rootIdentity,
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'done' }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    events!.appendItem(
      { ...rootIdentity, recordId: 'message-worker' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'background' }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE, agentId: 'worker-1' }
    )
    await host.flushStreamedEvents(SESSION)

    await switchTo('codex')

    expect(record().dormantSegments?.[0]?.endedAfterItemId).toBe(agentJournalItemKey(rootIdentity))
  })

  it.each([
    {
      ending: 'a Stop',
      endStart: async () => {
        const envelope = mutationEnvelope('agentSession.cancel', {})
        expect(await host.cancel(CALLER, { envelope })).toMatchObject({
          ok: true,
          value: { cancelled: true }
        })
      }
    },
    { ending: 'the switch', endStart: async () => undefined }
  ])(
    'is never a send $ending took back before the agent started, so a resume gets only what it missed',
    async ({ endStart }) => {
      await appendReply('claude', 'claude-reply')
      await host.close(SESSION, 'evict')
      holdOpen = new Promise<void>(() => {})
      const undelivered = await send('never handed over')
      await vi.waitFor(
        () =>
          expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('starting'),
        { timeout: 10_000 }
      )
      await endStart()
      holdOpen = null

      expect(await switchTo('codex', { interrupt: 'stop-turn-and-background' })).toMatchObject({
        status: 'switched'
      })
      expect(record().dormantSegments?.[0]?.endedAfterItemId).not.toBe(
        agentJournalSubmissionKey(undelivered)
      )
      await appendReply('codex', 'codex-reply')
      expect(await switchTo('claude')).toMatchObject({ status: 'switched', resumed: true })
      await send('carry on')

      await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1), { timeout: 10_000 })
      const handed = JSON.stringify(dispatch.mock.calls[0]![0].body)
      expect(handed).toContain('codex-reply')
      expect(handed).not.toContain('claude-reply')
      expect(handed).not.toContain('never handed over')
    }
  )
})

describe('a second switch before the handoff was delivered', () => {
  it('carries the earlier prompts forward without repeating them, and is full unless it resumes', async () => {
    appendPendingApproval()
    await host.flushStreamedEvents(SESSION)
    await switchTo('codex')
    const approval = { kind: 'approval', fromAgent: 'claude', text: 'rm -rf build && pnpm build' }
    expect(record().pendingHandoff?.carriedPrompts).toEqual([approval])

    const result = await switchTo('claude')

    expect(result).toMatchObject({ status: 'switched', resumed: true })
    expect(record().pendingHandoff).toMatchObject({ kind: 'catch-up', carriedPrompts: [approval] })
  })

  it('goes full on a fresh segment and keeps the owed plan draft', async () => {
    await switchTo('codex')
    await store.transitionHandoff(SESSION, (current) => ({
      ...current,
      pendingHandoff: current.pendingHandoff && {
        ...current.pendingHandoff,
        planDraft: { text: 'Step one' }
      }
    }))
    ports.accountHomeResolves.mockResolvedValue(false)

    const result = await switchTo('claude')

    expect(result).toMatchObject({ status: 'switched', resumed: false })
    expect(record().pendingHandoff).toMatchObject({
      kind: 'full',
      sinceItemId: null,
      planDraft: { text: 'Step one' }
    })
  })

  it('still owes a resumed agent the turns it missed before the earlier, unsent catch-up', async () => {
    const claudeEnd = await appendReply('claude', 'claude-reply')
    await switchTo('codex')
    const missedFirst = await appendReply('codex', 'codex-reply-1')
    await switchTo('claude')
    await switchTo('codex')
    const missedSecond = await appendReply('codex', 'codex-reply-2')

    const result = await switchTo('claude')

    expect(result).toMatchObject({ status: 'switched', resumed: true })
    expect((await items()).map((item) => item.itemId)).toEqual(
      expect.arrayContaining([missedFirst, missedSecond])
    )
    expect(record().pendingHandoff).toMatchObject({ kind: 'catch-up', sinceItemId: claudeEnd })
  })

  it('owes the whole chat to a resumed agent whose first, full handoff was never sent', async () => {
    await appendReply('claude', 'claude-reply')
    await switchTo('codex')
    await switchTo('claude')

    const result = await switchTo('codex')

    expect(result).toMatchObject({ status: 'switched', resumed: true })
    expect(record().pendingHandoff).toMatchObject({ kind: 'catch-up', sinceItemId: null })
  })
})

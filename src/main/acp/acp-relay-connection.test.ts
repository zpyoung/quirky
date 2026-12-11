import { afterEach, expect, it, vi } from 'vitest'
import type { AgentChatPermissionMode } from '../../shared/agent-chat-permission-mode'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session-record.test-fixture'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { DaemonClient } from '../daemon/client'
import type { ProviderRelayAttachResult } from '../daemon/daemon-provider-relay-protocol'
import {
  assistantText,
  closeProviderTimelineRigs,
  SESSION
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import * as relayConnection from '../provider-relay/connect-provider-relay-channel'
import { ProviderRelayChannel } from '../provider-relay/provider-relay-channel'
import { openStructuredProviderRelay } from '../runtime/structured-provider-relay'
import { AcpRelayConnection } from './acp-relay-connection'
import { GROK, openAcpAdapterRig, PROVIDER_SESSION } from './acp-structured-adapter.test-support'
import { ACP_HANDLE_TRANSPORT } from './acp-structured-agent-definitions'

afterEach(closeProviderTimelineRigs)

it('settles the original prompt, then writes a new prompt on the same ACP relay', async () => {
  const client = new DaemonClient({ socketPath: 'unused', tokenPath: 'unused' })
  let stream: ((event: unknown) => void) | undefined
  vi.spyOn(client, 'onEvent').mockImplementation((receive) => {
    stream = receive
    return () => {
      stream = undefined
    }
  })
  vi.spyOn(client, 'onDisconnected').mockReturnValue(() => {})
  vi.spyOn(client, 'disconnect').mockImplementation(() => {})
  const line = (event: 'relayData' | 'relayInitialize', seq: number, frame: unknown) =>
    stream?.({
      type: 'event',
      event,
      sessionId: 'relay',
      payload: { seq, line: JSON.stringify(frame) }
    })
  const sent: unknown[] = []
  vi.spyOn(client, 'request').mockImplementation(async (type, payload) => {
    if (type === 'relayAttach') {
      line('relayInitialize', 0, { jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
      return {
        replayThroughSeq: 0,
        pending: [],
        maxClientRequestId: 4,
        initializeResultSent: true,
        stderrTail: '',
        exit: null,
        acpPrompt: { requestId: 3 }
      } satisfies ProviderRelayAttachResult
    }
    if (
      type === 'relayWrite' &&
      payload &&
      typeof payload === 'object' &&
      'data' in payload &&
      typeof payload.data === 'string'
    ) {
      sent.push(JSON.parse(payload.data))
    }
    return {}
  })
  const channel = new ProviderRelayChannel(client, 52, 'daemon-start', true, true)
  const connection = new AcpRelayConnection(
    {
      channel,
      relayId: 'relay',
      pid: 42,
      reattaching: true,
      fromSeq: 0
    },
    {},
    'original-session'
  )
  try {
    await connection.spawned
    await connection.initialize()
    await connection.start({ cwd: '/work', mcpServers: [], sessionId: 'original-session' })
    await connection.relay.releaseReplay()
    expect(sent).toEqual([])
    line('relayData', 1, { jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    await expect(connection.keptPrompt).resolves.toEqual({ stopReason: 'end_turn' })

    const prompt = [{ type: 'text', text: 'Fresh turn' }] as const
    const response = connection.prompt([...prompt])
    await vi.waitFor(() =>
      expect(sent).toEqual([
        {
          jsonrpc: '2.0',
          id: 5,
          method: 'session/prompt',
          params: { sessionId: 'original-session', prompt }
        }
      ])
    )
    line('relayData', 2, { jsonrpc: '2.0', id: 5, result: { stopReason: 'end_turn' } })
    await expect(response).resolves.toEqual({ stopReason: 'end_turn' })
    expect(connection.exited).toBe(false)
  } finally {
    connection.relay.release()
  }
})

type PostureCase = {
  name: string
  kept?: boolean
  choice?: AgentChatPermissionMode
  mode?: string
  initialOnly?: boolean
  latest?: unknown
  legacyVersion?: string
  foreignReceipt?: boolean
  wrongToken?: boolean
  foreignOwner?: boolean
  recordChanged?: 'before-census' | 'after-census' | 'after-attach'
  accepted?: true
}

const postureCases: PostureCase[] = [
  { name: 'same Ask launch', kept: false, accepted: true },
  { name: 'same Full access launch', kept: true, choice: 'full-access', accepted: true },
  { name: 'saved increase cannot enable automatic grants', kept: false, choice: 'full-access' },
  { name: 'saved decrease cannot hide a Full access launch', kept: true },
  { name: 'legacy launch without permission evidence' },
  {
    name: 'latest native receipt matches rather than the initial mode',
    kept: false,
    mode: 'ask',
    accepted: true
  },
  {
    name: 'native decrease without a safe acknowledgement path',
    kept: false,
    mode: 'accept-edits'
  },
  { name: 'native increase is refused', kept: false, mode: 'ask', choice: 'accept-edits' },
  {
    name: 'a native preference is not an enforcement acknowledgement',
    kept: false,
    mode: 'ask',
    initialOnly: true
  },
  {
    name: 'malformed latest native receipt cannot fall back to initial',
    kept: false,
    mode: 'ask',
    latest: null
  },
  { name: 'receipt belongs to another native session', kept: false, foreignReceipt: true },
  {
    name: 'older initializing version proves the host-managed fallback',
    kept: true,
    choice: 'full-access',
    legacyVersion: '1.0.1',
    accepted: true
  },
  {
    name: 'an initializing version alone cannot supply missing launch evidence',
    legacyVersion: '1.0.1'
  },
  { name: 'stale reservation token', kept: false, wrongToken: true },
  { name: 'same relay and PID under a foreign launch key', kept: false, foreignOwner: true },
  {
    name: 'saved mode changed before locating the owner',
    kept: false,
    recordChanged: 'before-census'
  },
  { name: 'saved mode changed during daemon census', kept: false, recordChanged: 'after-census' },
  { name: 'saved mode changed during attach', kept: false, recordChanged: 'after-attach' }
]

function nativePermission(value: string) {
  return {
    id: 'mode',
    category: 'mode',
    name: 'Mode',
    type: 'select',
    currentValue: value,
    options: [
      { value: 'ask', name: 'Ask' },
      { value: 'accept-edits', name: 'Accept edits' }
    ]
  }
}

async function keptPostureFixture(test: PostureCase) {
  const { kept, choice = 'ask', mode, latest, legacyVersion } = test
  const spawnToken = 'spawn-1'
  const daemonInstance = 'daemon-start'
  const relayId = 'relay'
  const pid = 42
  const handle = {
    transport: ACP_HANDLE_TRANSPORT,
    agent: 'grok',
    nativeId: PROVIDER_SESSION
  } as const
  const original: AgentSessionRecord = {
    ...agentSessionRecordFixture(
      agentSessionLeaseFixture({
        sessionId: SESSION,
        runtimeFence: 1,
        reservedSpawnToken: spawnToken,
        ownerProcess: {
          hostId: 'local',
          pid,
          processStartTimeMs: null,
          spawnToken,
          relay: { protocolVersion: 52, daemonInstance, relayId, acpFullAccess: kept }
        }
      })
    ),
    provider: 'grok',
    permissionMode: choice,
    providerHandleChain: [
      { linkId: 'link-1', origin: 'created', mintedAtFence: 1, observedAt: 1_000, handle }
    ]
  }
  let record = original
  let changed = false
  const changeRecordAt = (point: PostureCase['recordChanged']) => {
    if (point === test.recordChanged && !changed) {
      changed = true
      record = { ...record, permissionMode: 'full-access' }
    }
  }
  changeRecordAt('before-census')
  const client = new DaemonClient({ socketPath: 'unused', tokenPath: 'unused' })
  let receive: ((event: unknown) => void) | undefined
  vi.spyOn(client, 'onEvent').mockImplementation((listener) => {
    receive = listener
    return () => {
      receive = undefined
    }
  })
  vi.spyOn(client, 'onDisconnected').mockReturnValue(() => {})
  vi.spyOn(client, 'disconnect').mockImplementation(() => {})
  const line = (
    event: 'relayInitialize' | 'relayPending' | 'relayData',
    seq: number,
    frame: unknown
  ) =>
    receive?.({
      type: 'event',
      event,
      sessionId: relayId,
      payload: { seq, line: JSON.stringify(frame) }
    })
  const requests = vi.spyOn(client, 'request').mockImplementation(async (type) => {
    if (type === 'relayList') {
      changeRecordAt('after-census')
      return {
        daemonInstance,
        relays: [
          {
            relayId,
            pid,
            chatKey: `${test.foreignOwner ? 'someone-else' : SESSION}:${spawnToken}`,
            attached: false,
            exit: null,
            ackedSeq: 9
          }
        ]
      }
    }
    if (type === 'relayAttach') {
      line('relayInitialize', 0, {
        jsonrpc: '2.0',
        id: 1,
        result: {
          protocolVersion: 1,
          ...(legacyVersion ? { agentInfo: { name: 'test-acp', version: legacyVersion } } : {})
        }
      })
      const pending = {
        jsonrpc: '2.0',
        id: 70,
        method: 'session/request_permission',
        params: {
          sessionId: PROVIDER_SESSION,
          options: [{ optionId: 'allow', kind: 'allow_once', name: 'Read once' }],
          toolCall: { toolCallId: 'read-1', title: 'Read inert fixture', kind: 'read' }
        }
      }
      line('relayPending', 10, pending)
      line('relayData', 10, pending)
      changeRecordAt('after-attach')
      return {
        replayThroughSeq: 10,
        pending: [10],
        maxClientRequestId: 1,
        initializeResultSent: true,
        stderrTail: '',
        exit: null,
        acpOptions: {
          sessionId: test.foreignReceipt ? 'other-native-session' : PROVIDER_SESSION,
          initial: {
            ...(mode
              ? {
                  configOptions: [
                    nativePermission(mode === 'ask' && !test.initialOnly ? 'accept-edits' : 'ask')
                  ]
                }
              : {})
          },
          ...(mode && !test.initialOnly
            ? {
                config: {
                  seq: 9,
                  options: latest === undefined ? [nativePermission(mode)] : latest
                }
              }
            : {})
        }
      } satisfies ProviderRelayAttachResult
    }
    return {}
  })
  const connect = vi
    .spyOn(relayConnection, 'connectProviderRelayChannel')
    .mockImplementation(
      async () => new ProviderRelayChannel(client, 52, daemonInstance, true, true)
    )
  const { adapter, rig, spawned } = await openAcpAdapterRig({
    spec: {
      ...GROK,
      dialect: { ...GROK.dialect, subagentStop: undefined, backgroundTaskStop: undefined },
      ...(mode || legacyVersion
        ? {
            permissionModeConfig: {
              values: { ask: 'ask', 'accept-edits': 'accept-edits', 'full-access': 'full-access' },
              ...(legacyVersion ? { minimumVersion: '1.0.2' } : {})
            }
          }
        : {})
    },
    launch: {
      fullAccess: choice !== 'full-access',
      version: '99.0.0',
      resume: {
        sessionId: PROVIDER_SESSION,
        key: 'acp:grok:saved',
        mayBeUnsaved: () => false,
        unannouncedLosses: () => []
      }
    },
    deps: {
      openRelay: openStructuredProviderRelay(
        {
          getRecord: () => record,
          transitionHandoff: async () => {
            throw new Error('cannot reserve a new process')
          }
        },
        { keepAcpPrompt: true }
      )
    }
  })
  return {
    rig,
    spawned,
    requests,
    restoreRecord: () => {
      record = original
    },
    open: async () => {
      const acquisition = await adapter.acquire({
        identity: {
          sessionId: SESSION,
          workspaceId: 'workspace-1',
          hostId: 'local',
          agent: 'grok',
          providerHandle: handle
        },
        fence: 1,
        spawnToken: test.wrongToken ? 'stale' : spawnToken,
        retainedRelayRecord: original,
        permissionMode: choice,
        events: rig.eventSink
      })
      await adapter.open({
        sessionId: SESSION,
        fence: 1,
        acquisitionGeneration: acquisition.acquisitionGeneration,
        signal: new AbortController().signal
      })
    },
    close: async () => {
      try {
        await adapter.detachForRestart(SESSION, 1)
      } finally {
        connect.mockRestore()
      }
    }
  }
}

it.each(postureCases)('$name', async (test) => {
  const fixture = await keptPostureFixture(test)
  try {
    fixture.rig.assembler.apply({ type: 'turn.open', turn: 'prior', at: 1000 })
    fixture.rig.assembler.apply({
      type: 'item.close',
      item: 'saved-answer',
      body: assistantText('Retained transcript')
    })
    const history = await fixture.rig.rows()
    if (test.accepted) {
      await fixture.open()
      // A retained request without a recovered turn is cancelled, even in Full access.
      await vi.waitFor(() => {
        const writes = fixture.requests.mock.calls.flatMap(([type, payload]) =>
          type === 'relayWrite' &&
          payload &&
          typeof payload === 'object' &&
          'data' in payload &&
          typeof payload.data === 'string'
            ? [JSON.parse(payload.data)]
            : []
        )
        expect(writes).toEqual([
          { jsonrpc: '2.0', id: 70, result: { outcome: { outcome: 'cancelled' } } }
        ])
      })
    } else {
      await expect(fixture.open()).rejects.toMatchObject({ name: 'AgentSessionRelayAdoptionError' })
      expect(fixture.requests.mock.calls.map(([type]) => type)).not.toContain('relayWrite')
      expect(fixture.requests.mock.calls.map(([type]) => type)).not.toContain('relayAck')
      if (test.wrongToken || test.foreignOwner || test.recordChanged === 'after-census') {
        expect(fixture.requests.mock.calls.map(([type]) => type)).not.toContain('relayAttach')
      }
      if (test.recordChanged === 'after-attach') {
        expect(fixture.requests.mock.calls.map(([type]) => type)).toContain('relayDetach')
        fixture.restoreRecord()
        await fixture.open()
      }
    }
    expect(fixture.requests.mock.calls.map(([type]) => type)).not.toContain('relayClose')
    expect(fixture.requests.mock.calls.map(([type]) => type)).not.toContain('relaySpawn')
    expect(fixture.spawned).toEqual([])
    expect(await fixture.rig.rows()).toEqual(history)
  } finally {
    await fixture.close()
  }
})

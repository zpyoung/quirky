import { afterEach, expect, it, vi } from 'vitest'
import { DaemonClient } from '../daemon/client'
import type { ProviderRelayAttachResult } from '../daemon/daemon-provider-relay-protocol'
import {
  closeProviderTimelineRigs,
  SESSION
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import { ProviderRelayChannel } from '../provider-relay/provider-relay-channel'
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

it.each([
  { kept: false, current: false, accepted: true, nativeMode: undefined },
  { kept: true, current: false, accepted: false, nativeMode: undefined },
  { kept: false, current: true, accepted: false, nativeMode: undefined },
  { kept: undefined, current: false, accepted: false, nativeMode: undefined },
  { kept: false, current: false, accepted: true, nativeMode: 'ask' },
  { kept: false, current: false, accepted: false, nativeMode: 'accept-edits' }
])(
  'adopts only a matching permission posture: $kept → $current, native $nativeMode',
  async ({ kept, current, accepted, nativeMode }) => {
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
    const requests = vi.spyOn(client, 'request').mockImplementation(async (type) => {
      if (type === 'relayAttach') {
        receive?.({
          type: 'event',
          event: 'relayInitialize',
          sessionId: 'relay',
          payload: {
            seq: 0,
            line: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
          }
        })
        return {
          replayThroughSeq: 0,
          pending: [],
          maxClientRequestId: 1,
          initializeResultSent: true,
          stderrTail: '',
          exit: null,
          ...(nativeMode
            ? {
                acpOptions: {
                  sessionId: PROVIDER_SESSION,
                  initial: {
                    configOptions: [
                      {
                        id: 'mode',
                        category: 'mode',
                        name: 'Mode',
                        type: 'select',
                        currentValue: nativeMode,
                        options: [{ value: nativeMode, name: 'Mode' }]
                      }
                    ]
                  }
                }
              }
            : {})
        } satisfies ProviderRelayAttachResult
      }
      if (type === 'relayList') {
        return {
          daemonInstance: 'daemon-start',
          relays: [{ relayId: 'relay', pid: 42, attached: false, exit: null }]
        }
      }
      return {}
    })
    const channel = new ProviderRelayChannel(client, 52, 'daemon-start', true, true)
    const { adapter, rig } = await openAcpAdapterRig({
      spec: {
        ...GROK,
        dialect: { ...GROK.dialect, subagentStop: undefined, backgroundTaskStop: undefined },
        ...(nativeMode ? { permissionModeConfig: { values: { ask: 'ask' } } } : {})
      },
      launch: {
        fullAccess: current,
        resume: {
          sessionId: PROVIDER_SESSION,
          key: 'acp:grok:saved',
          mayBeUnsaved: () => false,
          unannouncedLosses: () => []
        }
      },
      deps: {
        openRelay: async () => ({
          channel,
          relayId: 'relay',
          pid: 42,
          fromSeq: 0,
          reattaching: true,
          process: {
            hostId: 'local',
            pid: 42,
            processStartTimeMs: null,
            spawnToken: 'spawn-1',
            relay: {
              protocolVersion: 52,
              daemonInstance: 'daemon-start',
              relayId: 'relay',
              acpFullAccess: kept
            }
          }
        })
      }
    })
    try {
      const acquisition = await adapter.acquire({
        identity: {
          sessionId: SESSION,
          workspaceId: 'workspace-1',
          hostId: 'local',
          agent: 'grok',
          providerHandle: {
            transport: ACP_HANDLE_TRANSPORT,
            agent: 'grok',
            nativeId: PROVIDER_SESSION
          }
        },
        fence: 1,
        spawnToken: 'spawn-1',
        permissionMode: current ? 'full-access' : 'ask',
        events: rig.eventSink
      })
      const opened = adapter.open({
        sessionId: SESSION,
        fence: 1,
        acquisitionGeneration: acquisition.acquisitionGeneration,
        signal: new AbortController().signal
      })
      if (accepted) {
        await opened
        await expect(adapter.cancelTurn({ sessionId: SESSION, fence: 1 })).resolves.toEqual({
          cancelled: false,
          refusal: { turnNotRunning: true }
        })
      } else {
        await expect(opened).rejects.toMatchObject({ name: 'AgentSessionRelayAdoptionError' })
        expect(requests.mock.calls.some(([type]) => type === 'relayClose')).toBe(false)
      }
    } finally {
      await adapter.detachForRestart(SESSION, 1)
    }
  }
)

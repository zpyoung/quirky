import { describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-runtime-capabilities'
import { AGENT_SESSION_SWITCH_HARNESS_METHOD } from '../../../src/shared/rpc-contract/structured-agent-session-switch-params'
import type { RpcClient } from '../transport/rpc-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import {
  mobileHarnessOlderHostNote,
  mobileHarnessRows,
  mobileHarnessSwitchFlags,
  mobileHarnessSwitchOffer,
  requestMobileHarnessSwitch,
  settleMobileHarnessSwitchResult,
  type MobileHarnessRosterEntry
} from './mobile-native-chat-harness-switch'
import { structuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'

let operationCount = 0
vi.mock('./structured-session-operation-id', () => ({
  structuredSessionOperationId: () => `1900000000000-${String(++operationCount).padStart(32, '0')}`
}))

const CONTEXT = { fromLabel: 'Claude', toLabel: 'Codex', hostName: 'mac-studio' }

function clientAnswering(result: unknown): {
  client: RpcClient
  sendRequest: ReturnType<typeof vi.fn>
} {
  const sendRequest = vi.fn(async () => ({ id: 'req-1', ok: true, result }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the paths under test reach only `sendRequest`.
  return { client: { sendRequest } as unknown as RpcClient, sendRequest }
}

const SWITCHED = {
  status: 'switched',
  segmentId: 'seg_1',
  resumed: false,
  permission: null,
  switchItemId: 'item-1'
}

describe('the host capability gate', () => {
  it('waits for the capability probe before offering anything', () => {
    expect(mobileHarnessSwitchOffer(null)).toBe('pending')
  })

  it('offers the harness page only to a host advertising harness switching', () => {
    expect(
      mobileHarnessSwitchOffer(
        structuredAgentSessionHostSupport([AGENT_SESSION_SWITCH_HARNESS_RUNTIME_CAPABILITY])
      )
    ).toBe('available')
    expect(mobileHarnessSwitchOffer(structuredAgentSessionHostSupport([]))).toBe('older-host')
  })

  it('names the host in the older-host note', () => {
    expect(mobileHarnessOlderHostNote('mac-studio')).toBe(
      'Update Quirky on mac-studio to switch engine in this chat'
    )
  })
})

describe('the harness rows', () => {
  const entries: MobileHarnessRosterEntry[] = [
    {
      agent: 'claude',
      availability: null,
      defaultModelLabel: 'Opus 5.5',
      lastUsedModelLabel: null
    },
    {
      agent: 'codex',
      availability: { agent: 'codex', state: 'available' },
      defaultModelLabel: 'gpt-5',
      lastUsedModelLabel: 'gpt-6'
    },
    {
      agent: 'pi',
      availability: { agent: 'pi', state: 'refused', reason: 'signed-out' },
      defaultModelLabel: null,
      lastUsedModelLabel: null
    },
    {
      agent: 'omp',
      availability: { agent: 'omp', state: 'refused', reason: 'not-installed' },
      defaultModelLabel: null,
      lastUsedModelLabel: null
    }
  ]

  it("names a plugin's agent, marks it and says why it can't be picked", () => {
    const agent = 'pi-bolt-p0123456789'
    const [row] = mobileHarnessRows({
      hostName: 'build-box',
      currentAgent: 'claude',
      entries: [
        {
          agent,
          displayName: 'Pi-Bolt',
          availability: { agent, state: 'refused', detail: { kind: 'program-missing' } },
          defaultModelLabel: null,
          lastUsedModelLabel: null
        }
      ]
    })
    expect(row).toMatchObject({
      label: 'Pi-Bolt',
      fromPlugin: true,
      disabledReason: 'Not installed on build-box'
    })
    expect(
      mobileHarnessRows({ hostName: 'h', currentAgent: 'claude', entries })[0]
    ).not.toHaveProperty('fromPlugin')
  })

  it('marks the current harness and preselects the last used model before the default', () => {
    const rows = mobileHarnessRows({ hostName: 'mac-studio', currentAgent: 'claude', entries })
    expect(rows[0]).toMatchObject({ label: 'Claude', current: true, detail: 'Current' })
    expect(rows[1]).toMatchObject({
      label: 'Codex',
      current: false,
      detail: 'gpt-6 · last used',
      disabledReason: null
    })
  })

  it('falls back to the default model when none was used in this chat', () => {
    const rows = mobileHarnessRows({
      hostName: 'mac-studio',
      currentAgent: 'codex',
      entries: [{ ...entries[1]!, lastUsedModelLabel: null }, entries[0]!]
    })
    expect(rows[1]).toMatchObject({ label: 'Claude', detail: 'Opus 5.5' })
  })

  it('disables a harness the host cannot run, with its reason', () => {
    const rows = mobileHarnessRows({ hostName: 'build-box', currentAgent: 'claude', entries })
    expect(rows[2]).toMatchObject({
      label: 'Pi',
      disabledReason: 'Signed out, sign in in Accounts'
    })
    expect(rows[3]).toMatchObject({ label: 'OMP', disabledReason: 'Not installed on build-box' })
  })

  it('hides a harness switched off in Chat engines, but never the current one', () => {
    const rows = mobileHarnessRows({
      hostName: 'mac-studio',
      currentAgent: 'claude',
      entries: [
        { ...entries[0]!, switchedOffInChat: true },
        { ...entries[1]!, switchedOffInChat: true },
        entries[2]!
      ]
    })
    expect(rows.map((row) => row.label)).toEqual(['Claude', 'Pi'])
  })

  it('leaves an unchecked harness pickable so the host decides', () => {
    const rows = mobileHarnessRows({
      hostName: 'mac-studio',
      currentAgent: 'claude',
      entries: [{ ...entries[1]!, availability: { agent: 'codex', state: 'unknown' } }]
    })
    expect(rows[0]?.disabledReason).toBeNull()
  })
})

describe('settling the host answer', () => {
  it('reads a switch as done', () => {
    expect(settleMobileHarnessSwitchResult(SWITCHED, CONTEXT)).toEqual({ status: 'switched' })
  })

  it('words a busy answer by what would stop', () => {
    const outcome = settleMobileHarnessSwitchResult(
      {
        status: 'busy',
        turnRunning: true,
        background: [{ kind: 'shell', label: 'pnpm vitest --watch' }],
        pendingPrompts: []
      },
      CONTEXT
    )
    expect(outcome).toMatchObject({ status: 'busy', title: 'Claude is still working' })
    expect(outcome.status === 'busy' && outcome.message).toContain('shell: pnpm vitest --watch')
  })

  it('titles a busy answer with only a waiting prompt by what waits', () => {
    const outcome = settleMobileHarnessSwitchResult(
      {
        status: 'busy',
        turnRunning: false,
        background: [],
        pendingPrompts: [{ kind: 'approval', fromAgent: 'claude', text: 'Run the build?' }]
      },
      CONTEXT
    )
    expect(outcome).toMatchObject({ status: 'busy', title: 'Claude is waiting on you' })
  })

  it.each([
    ['not-signed-in', undefined, 'Codex is signed out. Sign in in Accounts on mac-studio.'],
    ['not-installed', undefined, "Codex isn't installed on mac-studio."],
    ['same-agent', undefined, 'This chat is already on Codex.'],
    [
      'start-failed',
      'exited with code 1',
      "Couldn't start Codex: exited with code 1. The chat stays on Claude."
    ]
  ] as const)('shows a %s refusal as its reason', (reason, detail, message) => {
    expect(
      settleMobileHarnessSwitchResult(
        { status: 'refused', reason, ...(detail ? { detail } : {}) },
        CONTEXT
      )
    ).toEqual({ status: 'refused', message })
  })

  it('fails on a reply this build cannot read', () => {
    expect(settleMobileHarnessSwitchResult({ status: 'moved' }, CONTEXT)).toEqual({
      status: 'failed',
      message: "Couldn't switch engine."
    })
  })
})

describe('requesting a switch', () => {
  const args = {
    sessionId: 'session-1',
    fence: 7,
    agent: 'codex',
    currentAgent: 'claude',
    hostName: 'mac-studio'
  }

  it('sends a plain pick that interrupts nothing and carries no prompts', async () => {
    const { client, sendRequest } = clientAnswering(SWITCHED)
    await expect(requestMobileHarnessSwitch({ ...args, client, mode: 'plain' })).resolves.toEqual({
      status: 'switched'
    })
    const [method, params] = sendRequest.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>
    ]
    expect(method).toBe(AGENT_SESSION_SWITCH_HARNESS_METHOD)
    expect(params).toMatchObject({
      agent: 'codex',
      interrupt: 'none',
      carryPrompts: false,
      envelope: { sessionId: 'session-1', expectedRuntimeFence: 7 }
    })
    expect(params).not.toHaveProperty('options')
  })

  it('stops the turn and carries prompts on "Stop and switch", as a new operation', async () => {
    const { client, sendRequest } = clientAnswering(SWITCHED)
    await requestMobileHarnessSwitch({ ...args, client, mode: 'plain' })
    await requestMobileHarnessSwitch({ ...args, client, mode: 'stop-and-switch' })
    const [first, second] = sendRequest.mock.calls.map(
      (call) => (call as unknown as [string, Record<string, unknown>])[1]
    ) as [{ envelope: Record<string, unknown> }, { envelope: Record<string, unknown> }]
    expect(second).toMatchObject({ interrupt: 'stop-turn-and-background', carryPrompts: true })
    expect(second.envelope.clientOperationId).not.toBe(first.envelope.clientOperationId)
    expect(second.envelope.payloadFingerprint).not.toBe(first.envelope.payloadFingerprint)
  })

  it('maps each mode to its interrupt flags', () => {
    expect(mobileHarnessSwitchFlags('plain')).toEqual({ interrupt: 'none', carryPrompts: false })
    expect(mobileHarnessSwitchFlags('stop-and-switch')).toEqual({
      interrupt: 'stop-turn-and-background',
      carryPrompts: true
    })
  })

  it('sends nothing before the transcript has read a fence', async () => {
    const { client, sendRequest } = clientAnswering(SWITCHED)
    await expect(
      requestMobileHarnessSwitch({ ...args, client, fence: null, mode: 'plain' })
    ).resolves.toMatchObject({ status: 'failed' })
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it('reports a refusal the host returned', async () => {
    const { client } = clientAnswering({ status: 'refused', reason: 'not-signed-in' })
    await expect(requestMobileHarnessSwitch({ ...args, client, mode: 'plain' })).resolves.toEqual({
      status: 'refused',
      message: 'Codex is signed out. Sign in in Accounts on mac-studio.'
    })
  })

  it.each([
    ['build-box', "Codex isn't available on build-box."],
    [null, "Codex isn't available."]
  ])("names a relayed chat's own server (%s), never the paired desktop", async (name, message) => {
    const { client } = clientAnswering({ status: 'refused', reason: 'agent-unavailable' })
    await expect(
      requestMobileHarnessSwitch({ ...args, client, relayedHostName: name, mode: 'plain' })
    ).resolves.toEqual({ status: 'refused', message })
  })

  it("names the paired desktop for a chat it doesn't relay", async () => {
    const { client } = clientAnswering({ status: 'refused', reason: 'agent-unavailable' })
    await expect(requestMobileHarnessSwitch({ ...args, client, mode: 'plain' })).resolves.toEqual({
      status: 'refused',
      message: "Codex isn't available on mac-studio."
    })
  })

  it('does not call a lost answer a failure', async () => {
    const sendRequest = vi.fn(async () => {
      throw markRpcDeliveryUnknown(new Error('timeout'))
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the paths under test reach only `sendRequest`.
    const client = { sendRequest } as unknown as RpcClient
    await expect(requestMobileHarnessSwitch({ ...args, client, mode: 'plain' })).resolves.toEqual({
      status: 'failed',
      message: 'Switch unconfirmed. Check the chat before retrying.'
    })
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import { LogicalClientCutoverError } from '../transport/stable-logical-rpc-client'
import {
  MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS,
  openMobileNativeChatSendBudget,
  clearMobileNativeChatInput,
  sendMobileNativeChatMessage,
  sendMobileNativeChatMessageWithOutcome,
  typeMobileNativeChatCommandWithOutcome
} from './mobile-native-chat-send'
import { buildAgentTuiClearInputForText } from '../../../src/shared/agent-tui-input-clear'

afterEach(() => vi.useRealTimers())

const TARGET = { terminal: 'term', text: 'hello' }
const SEND_OPTIONS = { timeoutMs: MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS, budgetSpansConnect: true }
const ACCEPTED = rpcOk({ send: { accepted: true } })
const REFUSED = rpcOk({ send: { accepted: false } })
const answering = (response = ACCEPTED) => rpcTestClient(() => response)
const failing = (error: Error) => rpcTestClient(() => Promise.reject(error))
const terminalSends = (client: ReturnType<typeof answering>) =>
  client.sendRequest.mock.calls
    .filter(([method]) => method === 'terminal.send')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal.send params always carry text and enter.
    .map(([, params]) => params as { text: string; enter: boolean; resolvedLaunchDraft?: unknown })

describe('sendMobileNativeChatMessage', () => {
  it('returns true only when the terminal accepts the send', async () => {
    const client = answering()
    const extras = { resolvedLaunchDraft: { text: 'seed', createdAt: 7 } }

    await expect(
      sendMobileNativeChatMessage({
        client,
        ...TARGET,
        ...extras,
        mobileClient: { id: 'device', type: 'mobile' }
      })
    ).resolves.toBe(true)
    expect(client.sendRequest).toHaveBeenCalledWith(
      'terminal.send',
      { ...TARGET, ...extras, enter: true, client: { id: 'device', type: 'mobile' } },
      SEND_OPTIONS
    )
  })

  it('returns false when the terminal rejects the send', async () => {
    await expect(
      sendMobileNativeChatMessage({ client: answering(REFUSED), ...TARGET })
    ).resolves.toBe(false)
  })

  it('returns false when the RPC fails', async () => {
    const client = failing(new Error('disconnected'))
    await expect(sendMobileNativeChatMessage({ client, ...TARGET })).resolves.toBe(false)
  })

  it('reports a definite rejection when the RPC failed before the frame was written', async () => {
    const client = failing(new Error('Connection interrupted'))
    await expect(sendMobileNativeChatMessageWithOutcome({ client, ...TARGET })).resolves.toBe(
      'rejected'
    )
  })

  it('reports an unknown outcome when the RPC failed after the frame hit the wire', async () => {
    const client = failing(markRpcDeliveryUnknown(new Error('Connection interrupted')))
    await expect(sendMobileNativeChatMessageWithOutcome({ client, ...TARGET })).resolves.toBe(
      'unknown'
    )
    // The boolean wrapper still treats unknown as not-accepted.
    await expect(sendMobileNativeChatMessage({ client, ...TARGET })).resolves.toBe(false)
  })

  it('reports an unknown outcome when the request timeout expires', async () => {
    // Only the ack is missing, so "not sent" would hide a message the desktop received.
    const client = failing(markRpcDeliveryUnknown(new Error('Request timed out: terminal.send')))
    await expect(sendMobileNativeChatMessageWithOutcome({ client, ...TARGET })).resolves.toBe(
      'unknown'
    )
  })

  it('reports a definite rejection when the connect wait times out', async () => {
    // The pre-connect wait is deliberately NOT marked delivery-unknown: no frame was written.
    const client = failing(new Error('Timed out while connecting to the remote Quirky runtime.'))
    await expect(sendMobileNativeChatMessageWithOutcome({ client, ...TARGET })).resolves.toBe(
      'rejected'
    )
  })

  it('reports an unknown outcome when a logical cutover interrupts the send', async () => {
    const client = failing(new LogicalClientCutoverError())
    await expect(sendMobileNativeChatMessageWithOutcome({ client, ...TARGET })).resolves.toBe(
      'unknown'
    )
    await expect(sendMobileNativeChatMessage({ client, ...TARGET })).resolves.toBe(false)
  })

  it('treats a cross-bundle cutover error (matched by message) as unknown', async () => {
    // instanceof can miss across bundle copies, so cutover is also matched by message.
    const client = failing(new Error('RPC interrupted by connection migration'))
    await expect(sendMobileNativeChatMessageWithOutcome({ client, ...TARGET })).resolves.toBe(
      'unknown'
    )
  })

  it('reports acceptance and host rejection as definite outcomes', async () => {
    await expect(
      sendMobileNativeChatMessageWithOutcome({ client: answering(), ...TARGET })
    ).resolves.toBe('accepted')
    await expect(
      sendMobileNativeChatMessageWithOutcome({
        client: rpcTestClient([rpcFail('no pane')]),
        ...TARGET
      })
    ).resolves.toBe('rejected')
  })

  it('never bundles terminal controls into the submitted body', async () => {
    const client = answering()
    await sendMobileNativeChatMessage({ client, ...TARGET })
    expect(client.sendRequest).toHaveBeenCalledWith(
      'terminal.send',
      { ...TARGET, enter: true },
      SEND_OPTIONS
    )
  })

  it('sends the text verbatim when clearInputFirst is not set', async () => {
    // A clear byte here would kill an image already pasted onto the input line.
    const client = answering()
    await sendMobileNativeChatMessage({ client, terminal: 'term', text: 'what is this' })
    const [sent] = terminalSends(client)
    expect(sent?.text).toBe('what is this')
    expect(sent?.text.startsWith('\x15')).toBe(false)
  })

  it('sends a single non-submitting Escape for prompt cancellation', async () => {
    const client = answering()
    const escape = { terminal: 'term', text: String.fromCharCode(27), enter: false }
    await sendMobileNativeChatMessage({ client, ...escape })
    expect(client.sendRequest).toHaveBeenCalledWith('terminal.send', escape, SEND_OPTIONS)
  })

  it('spends only what is left of a shared budget', async () => {
    const client = answering()
    await sendMobileNativeChatMessageWithOutcome({
      client,
      ...TARGET,
      deadline: Date.now() + 4_000
    })
    const timeoutMs = client.sendRequest.mock.calls[0]?.[2]?.timeoutMs
    expect(timeoutMs).toBeGreaterThan(3_000)
    expect(timeoutMs).toBeLessThanOrEqual(4_000)
  })

  it('refuses a write whose shared budget cannot fund the final acknowledgement', async () => {
    const client = answering()
    // Nothing reaches the wire, so this is a definite non-send rather than ambiguous.
    await expect(
      sendMobileNativeChatMessageWithOutcome({ client, ...TARGET, deadline: Date.now() + 400 })
    ).resolves.toBe('rejected')
    expect(client.sendRequest).not.toHaveBeenCalled()
  })

  it('opens a budget bounded by the send timeout', () => {
    const budget = openMobileNativeChatSendBudget() - Date.now()
    expect(budget).toBeGreaterThan(MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS - 1_000)
    expect(budget).toBeLessThanOrEqual(MOBILE_NATIVE_CHAT_SEND_TIMEOUT_MS)
  })
})

describe('typeMobileNativeChatCommandWithOutcome', () => {
  async function typeModelCommand(extras: { resolvedLaunchDraft?: typeof DRAFT } = {}) {
    vi.useFakeTimers()
    const client = answering()
    const result = typeMobileNativeChatCommandWithOutcome({
      client,
      terminal: 'term',
      command: '/model',
      ...extras
    })
    await vi.runAllTimersAsync()
    // An accepted send also fires the unawaited takeover report, which is not a terminal.send.
    return { outcome: await result, sends: terminalSends(client) }
  }
  const DRAFT = { text: 'seed', createdAt: 7 }

  it('writes the Codex picker command as keys instead of one pasted text write', async () => {
    const { outcome, sends } = await typeModelCommand()
    expect(outcome).toBe('accepted')
    expect(sends.map(({ text, enter }) => ({ text, enter }))).toEqual(
      ['\x15', '/', 'm', 'o', 'd', 'e', 'l', '\r'].map((text) => ({ text, enter: false }))
    )
  })

  it('retires a parked launch draft only with the final typed Enter', async () => {
    const { sends } = await typeModelCommand({ resolvedLaunchDraft: DRAFT })
    expect(sends.slice(0, -1).every((entry) => entry.resolvedLaunchDraft === undefined)).toBe(true)
    expect(sends.at(-1)).toMatchObject({ text: '\r', resolvedLaunchDraft: DRAFT })
  })
})

describe('clearMobileNativeChatInput', () => {
  it('writes the burst as its OWN non-submitting write', async () => {
    // Bundled into the body write it reached the agent as literal Ctrl+U text.
    const client = answering()
    const clearInput = buildAgentTuiClearInputForText('Linked Linear issue: ABC-123\nhttps://x')
    await expect(
      clearMobileNativeChatInput({ client, terminal: 'term', clearInput })
    ).resolves.toBe(true)
    expect(terminalSends(client)[0]).toMatchObject({ text: clearInput, enter: false })
  })

  it('reports failure when the host rejects the clear', async () => {
    await expect(
      clearMobileNativeChatInput({
        client: answering(REFUSED),
        terminal: 'term',
        clearInput: '\x15'
      })
    ).resolves.toBe(false)
  })

  it('refuses to start an underfunded clear rather than half-clearing', async () => {
    const client = answering()
    await expect(
      clearMobileNativeChatInput({
        client,
        terminal: 'term',
        clearInput: '\x15',
        deadline: Date.now() + 10
      })
    ).resolves.toBe(false)
    expect(client.sendRequest).not.toHaveBeenCalled()
  })
})

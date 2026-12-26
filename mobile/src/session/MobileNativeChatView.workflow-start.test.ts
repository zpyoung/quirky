import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkflowRoute } from '../../../src/shared/rpc-contract/agent-session-workflow-params'
import { deferredPromise } from '../test-support/deferred-promise'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { composer, installChatViewHooks, render } from './MobileNativeChatView.harness.test-fixture'
import { resetMobileNativeChatDraftStoreForTests } from './mobile-native-chat-draft-store'
import { mountDrafts } from './mobile-native-chat-drafts.test-fixture'

const COMMAND = '/check-in Redesign the export page'
const ROUTE: WorkflowRoute = {
  pluginKey: 'lab.check-in',
  generation: 'generation-1',
  revision: 'revision-1',
  workflow: {
    id: 'check-in',
    slashCommand: 'check-in',
    title: 'Check-in',
    handler: 'check-in',
    schemaVersion: 1,
    surfaces: ['composer', 'transcript'],
    tools: [{ id: 'show', description: 'Show a step', input: 'json' }]
  }
}

/** A chat holding the typed command, whose host answers the start when `reply` settles. */
async function openChatWithCommand() {
  const start = deferredPromise<RpcResponse>()
  const client = rpcTestClient((method) => {
    switch (method) {
      case 'plugins.workflowCatalog':
        return rpcOk([ROUTE])
      case 'agentSession.history':
        return rpcOk({ ok: true, page: { fence: 1 } })
      case 'agentSession.workflow.act':
        return start.promise
      case 'agentSession.workflow.read':
        return rpcOk(null)
      default:
        throw new Error(`Unexpected request: ${method}`)
    }
  })
  const drafts = await mountDrafts()
  drafts.type(COMMAND)
  await render({
    itemSource: { client, sessionId: 'session-a' },
    composerText: drafts.state.composerText,
    captureDraftClear: drafts.state.captureDraftClear
  })
  let sent!: Promise<boolean>
  await act(async () => {
    sent = composer().props.onSend(COMMAND)
    await vi.waitFor(() =>
      expect(client.sendRequest).toHaveBeenCalledWith(
        'agentSession.workflow.act',
        expect.objectContaining({ event: { kind: 'start', text: 'Redesign the export page' } }),
        expect.anything()
      )
    )
  })
  return {
    drafts,
    reply: async (response: RpcResponse): Promise<boolean> => {
      let accepted!: boolean
      await act(async () => {
        start.resolve(response)
        accepted = await sent
      })
      return accepted
    }
  }
}

describe('MobileNativeChatView: starting a workflow from the composer', () => {
  installChatViewHooks()
  afterEach(resetMobileNativeChatDraftStoreForTests)

  it('empties the draft once the host accepts the start', async () => {
    const { drafts, reply } = await openChatWithCommand()

    expect(await reply(rpcOk({}))).toBe(true)

    expect(drafts.state.composerText).toBe('')
  })

  it('keeps the draft when the host refuses the start', async () => {
    const { drafts, reply } = await openChatWithCommand()

    expect(await reply(rpcFail('stale_step', 'stale_step'))).toBe(false)

    expect(drafts.state.composerText).toBe(COMMAND)
  })

  it('keeps text typed while the start was in flight', async () => {
    const { drafts, reply } = await openChatWithCommand()
    drafts.type('And add a CSV option')

    expect(await reply(rpcOk({}))).toBe(true)

    expect(drafts.state.composerText).toBe('And add a CSV option')
  })
})

describe('MobileNativeChatView: a command sent before the chat knows its workflows', () => {
  installChatViewHooks()

  async function openChat(catalog: () => RpcResponse | Promise<RpcResponse>) {
    const client = rpcTestClient((method) =>
      method === 'plugins.workflowCatalog'
        ? catalog()
        : method === 'agentSession.history'
          ? rpcOk({ ok: true, page: { fence: 1 } })
          : rpcOk(null)
    )
    const onSend = vi.fn(async () => true)
    await render({ itemSource: { client, sessionId: 'session-a' }, composerText: COMMAND, onSend })
    const send = async () => {
      let sent!: Promise<boolean>
      await act(async () => {
        sent = composer().props.onSend(COMMAND)
      })
      expect(onSend).not.toHaveBeenCalled()
      return { sent }
    }
    return { client, onSend, send }
  }

  async function sendEarly() {
    const catalog = deferredPromise<RpcResponse>()
    const { client, onSend, send } = await openChat(() => catalog.promise)
    const { sent } = await send()
    return {
      onSend,
      client,
      answer: async (response: RpcResponse) => {
        await act(async () => catalog.resolve(response))
        await act(async () => expect(await sent).toBe(true))
      }
    }
  }

  it('starts the workflow once the host lists it', async () => {
    const { onSend, client, answer } = await sendEarly()

    await answer(rpcOk([ROUTE]))

    expect(client.sendRequest).toHaveBeenCalledWith(
      'agentSession.workflow.act',
      expect.objectContaining({ event: { kind: 'start', text: 'Redesign the export page' } }),
      expect.anything()
    )
    expect(onSend).not.toHaveBeenCalled()
  })

  it('starts the workflow when the phone has only just reconnected', async () => {
    const { client, onSend, send } = await openChat(() => rpcOk([ROUTE]))
    const connection = client.onStateChange.mock.calls[0]![0]
    await act(async () => connection('reconnecting'))
    await act(async () => connection('connected'))
    const { sent } = await send()

    await act(async () => client.subscribe.mock.calls.at(-1)![2]({ type: 'ready' }))

    await act(async () => expect(await sent).toBe(true))
    expect(client.sendRequest).toHaveBeenCalledWith(
      'agentSession.workflow.act',
      expect.objectContaining({ event: { kind: 'start', text: 'Redesign the export page' } }),
      expect.anything()
    )
    expect(onSend).not.toHaveBeenCalled()
  })

  it('sends it as text when the host lists none', async () => {
    const { onSend, answer } = await sendEarly()

    await answer(rpcFail('method_not_found'))

    expect(onSend).toHaveBeenCalledWith(COMMAND)
  })
})

import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkflowRoute } from '../../../src/shared/rpc-contract/agent-session-workflow-params'
import { deferredPromise } from '../test-support/deferred-promise'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { composer, installChatViewHooks, render } from './MobileNativeChatView.harness.test-fixture'
import { resetMobileNativeChatDraftStoreForTests } from './mobile-native-chat-draft-store'
import { mountDrafts } from './mobile-native-chat-drafts.test-fixture'

const COMMAND = '/brainstorm Redesign the export page'
const ROUTE: WorkflowRoute = {
  pluginKey: 'quirky.brainstorm',
  generation: 'generation-1',
  revision: 'revision-1',
  workflow: {
    id: 'brainstorm',
    slashCommand: 'brainstorm',
    title: 'Brainstorm',
    handler: 'brainstorm',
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

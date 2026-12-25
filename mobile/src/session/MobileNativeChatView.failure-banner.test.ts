import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { WorkflowRoute } from '../../../src/shared/rpc-contract/agent-session-workflow-params'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { RpcResponse } from '../transport/types'
import {
  installChatViewHooks,
  assistantTurn,
  banners,
  bannerText,
  composer,
  hostType,
  hosts,
  labelled,
  listIds,
  pressSend,
  render,
  root,
  update
} from './MobileNativeChatView.harness.test-fixture'

const BRAINSTORM: WorkflowRoute = {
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

function timedOut(): never {
  throw markRpcDeliveryUnknown(new Error('Request timed out'))
}

describe('MobileNativeChatView: send and read failure banners', () => {
  installChatViewHooks()

  // A read no retry gets past takes the whole pane, even over a transcript already on screen: its
  // words alone, and nothing that could only be refused again.
  it('leaves only the words of a read that failed for good, over a loaded transcript', async () => {
    const loaded = [assistantTurn('m1', 'earlier reply')]
    const words = 'This chat was saved by a newer Quirky. Update Quirky to open it.'
    const shown = (text: string) =>
      root().findAll((node) => hostType(node) === 'Text' && node.props.children === text)
    const failure = {
      messages: loaded,
      folded: loaded,
      status: 'error' as const,
      error: words,
      canStop: true,
      permission: { title: 'Approve?', options: [{ label: 'Allow', send: '1' }] },
      // A resend answered unknown says nothing beside the read's words.
      sendErrorMessage: 'Message unconfirmed — check chat before retrying'
    }
    await render({ ...failure, readFailedFinally: true })
    expect(shown(words)).toHaveLength(1)
    expect(hosts('Composer')).toHaveLength(0)
    expect(hosts('FlatList')).toHaveLength(0)
    expect(banners()).toHaveLength(0)
    expect(labelled('Stop the agent')).toHaveLength(0)

    // A failure that can clear keeps the transcript and the composer.
    await update({ ...failure, error: "Quirky couldn't open this chat's history right now." })
    expect(listIds()).toEqual(['m1'])
    expect(hosts('Composer')).toHaveLength(1)
    expect(banners()).toHaveLength(1)
  })

  it('renders the route-reported failure verbatim', async () => {
    await render({ sendErrorMessage: 'Permission reply failed' })

    expect(banners()).toHaveLength(1)
    expect(bannerText()).toContain('Permission reply failed')
  })

  it('does not duplicate the route banner when the composer rejects', async () => {
    const onClearSendError = vi.fn()
    await render({
      onSend: vi.fn().mockResolvedValue(false),
      inputLockReason: 'disconnected',
      sendErrorMessage: 'Stop failed',
      onClearSendError
    })
    await pressSend()

    expect(onClearSendError).not.toHaveBeenCalled()
    expect(banners()).toHaveLength(1)
    expect(bannerText()).toBe('Stop failed')
  })

  it('retires the route-owned banner once a send is accepted', async () => {
    const onClearSendError = vi.fn()
    await render({ sendErrorMessage: 'Stop failed', onClearSendError })

    await pressSend()

    expect(onClearSendError).toHaveBeenCalledOnce()
  })

  // A first start has no workflow card yet, so the banner is all that can say it failed.
  it.each<[string, string, () => RpcResponse, string]>([
    [
      'the host refuses',
      'agentSession.workflow.act',
      () => ({
        ...rpcFail('agent_session_checkpoint_stale'),
        error: {
          code: 'agent_session_checkpoint_stale',
          message: 'agent_session_checkpoint_stale',
          data: { refusal: { code: 'agent_session_checkpoint_stale' } }
        }
      }),
      "The command didn't run."
    ],
    [
      'gets no answer',
      'agentSession.workflow.act',
      timedOut,
      "Quirky couldn't confirm what happened. Check the chat."
    ],
    ['never gets sent', 'agentSession.history', timedOut, "The command didn't run."]
  ])('says so when a first workflow start %s', async (_, failing, fail, words) => {
    let failed = false
    const client = rpcTestClient((method) => {
      if (method === failing && !failed) {
        failed = true
        return fail()
      }
      switch (method) {
        case 'plugins.workflowCatalog':
          return rpcOk([BRAINSTORM])
        case 'agentSession.history':
          return rpcOk({ ok: true, page: { fence: 1 } })
        case 'agentSession.workflow.act':
          return rpcOk({ revision: 1 })
        case 'agentSession.workflow.read':
          return rpcOk(null)
        default:
          throw new Error(`Unexpected request: ${method}`)
      }
    })
    let sendErrorMessage: string | null = null
    const props = {
      itemSource: { client, sessionId: 'session-a' },
      onSendError: (message: string) => {
        sendErrorMessage = message
      },
      onClearSendError: () => {
        sendErrorMessage = null
      }
    }
    const start = async (): Promise<boolean> => {
      let accepted!: boolean
      await act(async () => {
        accepted = await composer().props.onSend('/brainstorm Redesign the export page')
      })
      await update({ ...props, sendErrorMessage })
      return accepted
    }
    await render(props)

    expect(await start()).toBe(false)
    expect(bannerText()).toBe(words)

    expect(await start()).toBe(true)
    expect(banners()).toHaveLength(0)
  })
})

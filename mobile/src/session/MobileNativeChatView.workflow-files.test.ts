import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { WorkflowRoute } from '../../../src/shared/rpc-contract/agent-session-workflow-params'
import { deferredPromise } from '../test-support/deferred-promise'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import {
  composer,
  installChatViewHooks,
  render,
  update,
  type Overrides
} from './MobileNativeChatView.harness.test-fixture'
import type { PendingNativeChatFile } from './mobile-native-chat-file-attachment'

const COMMAND = '/brainstorm plan from this document'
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

function storedFile(id: string, path: string): PendingNativeChatFile {
  return { id, name: `${id}.pdf`, mime: 'application/pdf', byteLength: 10, path }
}

/** Sends the command with one file attached; the host answers the start when `reply` settles. */
async function startWithFile(
  command = COMMAND,
  startText = 'plan from this document\n@/store/1/spec.pdf'
) {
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
  const itemSource = { client, sessionId: 'session-a' }
  let files = [storedFile('spec', '/store/1/spec.pdf')]
  const view = (): Overrides => ({
    itemSource,
    composerText: command,
    structuredComposer: {
      catalog: { reported: undefined, conversationCommands: [], sharedSkills: false },
      onSlashMenuOpen: () => {},
      files,
      onRemoveFile: (id) => {
        files = files.filter((file) => file.id !== id)
      }
    }
  })
  await render(view())
  let sent!: Promise<boolean>
  await act(async () => {
    sent = composer().props.onSend(command)
    await vi.waitFor(() =>
      expect(client.sendRequest).toHaveBeenCalledWith(
        'agentSession.workflow.act',
        expect.objectContaining({
          event: { kind: 'start', text: startText }
        }),
        expect.anything()
      )
    )
  })
  return {
    attachedIds: () => files.map((file) => file.id),
    attach: async (file: PendingNativeChatFile): Promise<void> => {
      files = [...files, file]
      await update(view())
    },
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

describe('MobileNativeChatView: starting a workflow with a file attached', () => {
  installChatViewHooks()

  it('sends the file with the start and drops only that file once accepted', async () => {
    const chat = await startWithFile()
    await chat.attach(storedFile('late', '/store/2/late.pdf'))

    expect(await chat.reply(rpcOk({}))).toBe(true)

    expect(chat.attachedIds()).toEqual(['late'])
  })

  it('keeps the file when the host refuses the start', async () => {
    const chat = await startWithFile()

    expect(await chat.reply(rpcFail('stale_step', 'stale_step'))).toBe(false)

    expect(chat.attachedIds()).toEqual(['spec'])
  })

  it('starts from the file alone when nothing follows the command', async () => {
    const chat = await startWithFile('/brainstorm ', '@/store/1/spec.pdf')

    expect(await chat.reply(rpcOk({}))).toBe(true)

    expect(chat.attachedIds()).toEqual([])
  })
})

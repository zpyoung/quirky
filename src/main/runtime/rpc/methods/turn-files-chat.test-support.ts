// One chat of a real structured host, on a real journal database and a real folder. The agent
// adapter is the double.

import { expect, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session-mutation-envelope'
import { codexProviderHandle } from '../../../../shared/agent-session-provider-handle-encoding'
import type { UnsavedTextGateway } from '../../../../shared/turn-changes-review'
import {
  closeTestJournalHostDatabase,
  openTestJournalHostDatabase
} from '../../../native-chat/agent-session-journal/journal-host-database-test-support'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAdapter
} from '../../../native-chat/agent-session-wire/structured-agent-session-adapter'
import { claudeAndCodexAgents } from '../../../native-chat/agent-session-wire/structured-agent-session-adapter-router-test-support'
import { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { startsWhenPublished } from '../../../native-chat/agent-session-wire/structured-agent-session-instant-start.test-support'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/structured-agent-session-logger'
import { FileChangeNotes } from '../../../native-chat/turn-review/revert/file-change-notes'
import { openTestAgentSessionRecordStore } from '../../agent-session-record-store-test-harness'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { RpcDispatcher } from '../dispatcher'

const caller = { callerKey: 'desktop' }

export async function openTurnFilesChat({
  folder,
  state,
  unsavedText,
  methods
}: {
  /** The workspace the chat's agent runs in. */
  folder: string
  /** Where the host keeps its records. */
  state: string
  unsavedText?: Pick<UnsavedTextGateway, 'collect'>
  methods: ConstructorParameters<typeof RpcDispatcher>[0]['methods']
}) {
  const store = await openTestAgentSessionRecordStore(state)
  const database = openTestJournalHostDatabase(state)
  const dispatch = vi.fn<StructuredAgentSessionAdapter['dispatch']>(
    async (): Promise<AgentSessionDispatchOutcome> => ({
      state: 'accepted',
      providerIdentity: {
        provider: 'codex',
        threadId: HOST_TEST_THREAD,
        turnId: `turn-${dispatch.mock.calls.length}`,
        ordinal: 0
      }
    })
  )
  let host: StructuredAgentSessionHost | null = null
  const adapter = startsWhenPublished(
    {
      supportsCreate: () => true,
      supportsLocation: () => true,
      acquire: async (input) => ({
        process: {
          hostId: 'local',
          pid: 4100,
          processStartTimeMs: HOST_TEST_NOW,
          spawnToken: input.spawnToken
        },
        acquisitionGeneration: `generation-${input.fence}`,
        link: {
          linkId: `link-${input.fence}`,
          mintedAtFence: input.fence,
          observedAt: HOST_TEST_NOW,
          origin: 'created' as const,
          handle: codexProviderHandle(HOST_TEST_THREAD)
        }
      }),
      dispatch,
      cancelTurn: async () => ({ cancelled: false }),
      answerPrompt: async () => {},
      setOption: async () => {},
      releaseAcquisition: async () => true,
      closeSession: async () => true
    },
    () => host
  )
  const startHost = () => {
    const started = new StructuredAgentSessionHost({
      agents: claudeAndCodexAgents(adapter),
      adapter,
      logger: createStructuredAgentSessionLogger(),
      store,
      journalDatabase: openTestJournalHostDatabase(state),
      claimKeyId: 'key',
      now: () => HOST_TEST_NOW,
      resolveWorkspacePath: async () => folder,
      probeOwner: async () => ({ outcome: 'exit-observed' }),
      ...(unsavedText ? { unsavedText } : {})
    })
    host = started
    return started
  }
  const opened = startHost()
  expect(await opened.attach(caller, hostTestAttachParams(null))).toMatchObject({ ok: true })
  const journal = await opened.conversationJournal(HOST_TEST_SESSION)
  const fence = () => store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
  /** One mutation as a client builds it; sending it again is a retry. */
  const mutation = <TFields extends Record<string, unknown>>(method: string, fields: TFields) => ({
    envelope: {
      sessionId: HOST_TEST_SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: fence(),
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method,
        sessionId: HOST_TEST_SESSION,
        fields
      })
    },
    ...fields
  })
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with the host installed, dispatch reads only the runtime id.
    runtime: { getRuntimeId: () => 'runtime' } as unknown as QuirkyRuntimeService,
    methods
  })
  const call = async (method: string, params: unknown) => {
    const response = await dispatcher.dispatch({
      id: 'request',
      authToken: 'token',
      method,
      params
    })
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }

  /** Sends a message and returns the words the adapter was handed. */
  const send = async (text: string): Promise<string> => {
    const sends = dispatch.mock.calls.length
    await opened.send(caller, mutation('agentSession.send', { body: hostTestMessage(text) }))
    await vi.waitFor(() => expect(dispatch.mock.calls.length).toBe(sends + 1), { timeout: 10_000 })
    const sent = dispatch.mock.calls[sends]![0]
    await vi.waitFor(() =>
      expect(journal.submission(sent.clientMessageId)?.dispatchState).not.toBe('pending')
    )
    return sent.body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
  }

  const owedNote = () =>
    new FileChangeNotes(() => database).attach(HOST_TEST_SESSION, {
      kind: 'message',
      role: 'user',
      blocks: []
    } satisfies AgentJournalMessageItem)

  /** The host quits and another starts over the same records, with no chat open yet. */
  const restart = async (): Promise<StructuredAgentSessionHost> => {
    await opened.flushAllStreamedEvents()
    closeTestJournalHostDatabase(state)
    return startHost()
  }

  const statusRows = (of = journal) =>
    of.snapshot().items.flatMap((item) => (item.body.kind === 'status' ? [item.body.text] : []))

  return {
    host: opened,
    database,
    journal,
    fence,
    mutation,
    call,
    send,
    dispatch,
    owedNote,
    restart,
    statusRows
  }
}

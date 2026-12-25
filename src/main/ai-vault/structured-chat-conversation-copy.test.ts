import {
  agentSessionRecordFixture,
  agentSessionLeaseFixture
} from '../../shared/agent-session-record.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionProviderHandle } from '../../shared/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { codexProviderHandle } from '../../shared/agent-session-provider-handle-encoding'
import type { AiVaultPrepareSessionResumeArgs } from '../../shared/ai-vault-resume-preparation'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { runCodexAppServerSession } from '../codex/codex-app-server-session'
import { adapterFor, fakeCodex } from '../codex/codex-structured-session-adapter-fixture'
import { createCodexStructuredLaunchResolver } from '../runtime/structured-agent-launch-composition.test-support'
import {
  copyStructuredChatConversation,
  copyStructuredChatRecordConversation,
  deleteStructuredChatRecordConversationCopy
} from './structured-chat-conversation-copy'
import { installCopyingChat as installChat } from './structured-session-ownership.test-support'

const OMP_ID = '019fd611-2b3c-7d4e-9f50-6b7c8d9e0f1a'
const OPENCODE_ID = 'ses_2f9aB3cD4eF5gH6iJ7kL8mN9oP'
const OMP_FILE = `/sessions/${OMP_ID}.jsonl`

const acp = (agent: 'opencode' | 'omp', nativeId: string): AgentSessionProviderHandle => ({
  transport: 'acp',
  agent,
  nativeId
})

const fork = (
  overrides: Partial<AiVaultPrepareSessionResumeArgs>
): AiVaultPrepareSessionResumeArgs => ({
  agent: 'omp',
  sessionId: OMP_ID,
  filePath: OMP_FILE,
  codexHome: null,
  executionHostId: 'local',
  fork: true,
  ...overrides
})

afterEach(() => setStructuredAgentSessionHost(null))

describe('copying a chat conversation for Resume in New CLI', () => {
  it.each([
    { agent: 'omp' as const, handle: acp('omp', OMP_ID), sessionId: OMP_ID },
    { agent: 'opencode2' as const, handle: acp('opencode', OPENCODE_ID), sessionId: OPENCODE_ID }
  ])(
    "has the chat's host copy a $agent row's conversation",
    async ({ agent, handle, sessionId }) => {
      const copy = vi.fn(async () => ({
        sessionId: 'copy-1',
        filePath: '/sessions/copy-1.jsonl'
      }))
      installChat(handle, copy)

      await expect(
        copyStructuredChatConversation(fork({ agent, sessionId, filePath: `/x/${sessionId}` }))
      ).resolves.toEqual({
        useRealCodexHome: false,
        // The copy opens with the CLI that ran the chat: `opencode` for an OpenCode 2.x row.
        forkedSession: {
          sessionId: 'copy-1',
          filePath: '/sessions/copy-1.jsonl',
          agent: handle.agent
        }
      })
    }
  )

  it.each(['source', 'owned'])('rejects a %s fork id on the execution host', async (returned) => {
    const lease = agentSessionLeaseFixture()
    const fixture = agentSessionRecordFixture(lease)
    const copy = vi.fn(async () => ({
      sessionId: returned === 'source' ? OMP_ID : 'other-owned'
    }))
    installChat(acp('omp', OMP_ID), copy, [
      {
        ...fixture,
        sessionId: 'other-chat',
        provider: 'omp',
        providerHandleChain: [
          { ...fixture.providerHandleChain[0]!, handle: acp('omp', 'other-owned') }
        ]
      }
    ])
    await expect(copyStructuredChatConversation(fork({}))).rejects.toThrow(
      'already owned by a chat'
    )
  })
})

it('copies a Codex chat, and deletes the copy, under the account the chat moved to', async () => {
  const fixture = agentSessionRecordFixture()
  const record: AgentSessionRecord = {
    ...fixture,
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/homes/created' },
    launchedAccount: {
      provider: 'codex',
      fence: fixture.lease.runtimeFence,
      home: { variable: 'CODEX_HOME', path: '/homes/moved' }
    },
    providerHandleChain: [
      { ...fixture.providerHandleChain[0]!, handle: codexProviderHandle('thread-1') }
    ]
  }
  const requests: { method: string; home: string | undefined }[] = []
  const runAppServerSession: typeof runCodexAppServerSession = async (invocation, body) =>
    body({
      request: async (method) => {
        requests.push({ method, home: invocation.env?.CODEX_HOME })
        return { thread: { id: 'thread-copy' } }
      },
      notify: () => {}
    })
  const resolveLaunch = createCodexStructuredLaunchResolver({
    store: { getRecord: () => record, pinLaunchDirectory: vi.fn() },
    resolveCommand: () => '/bin/codex',
    resolveLaunchArgs: () => []
  })
  const adapter = adapterFor(fakeCodex(), {}, [], {
    readLaunch: (identity) => resolveLaunch({ identity }),
    runAppServerSession
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a copy reads only `deps.store.listRecords` and `deps.adapter`; the rest of the host is never reached.
  setStructuredAgentSessionHost({
    deps: { store: { listRecords: () => [record] }, adapter }
  } as never)

  const { forkedSession } = await copyStructuredChatRecordConversation(record, 'thread-1')
  expect(forkedSession).toEqual({ sessionId: 'thread-copy', agent: 'codex' })
  await expect(
    deleteStructuredChatRecordConversationCopy(record, { sessionId: 'thread-copy' })
  ).resolves.toBe(true)
  expect(requests).toEqual([
    { method: 'thread/fork', home: '/homes/moved' },
    { method: 'thread/delete', home: '/homes/moved' }
  ])
})

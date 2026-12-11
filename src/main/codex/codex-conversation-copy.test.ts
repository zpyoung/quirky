import { describe, expect, it } from 'vitest'
import {
  CodexAppServerUnsupportedError,
  type CodexAppServerInvocation,
  type runCodexAppServerSession
} from './codex-app-server-session'
import {
  THREAD_ID,
  acquireReadyCodexForTest,
  adapterFor,
  fakeCodex,
  identityFor
} from './codex-structured-session-adapter-fixture'
import type { CodexStructuredSessionAdapterDeps } from './codex-structured-session-state'
import { codexStructuredPermissionPolicy } from './codex-structured-permission-policy'

const HOME = { variable: 'CODEX_HOME', path: '/homes/a' }
const input = {
  identity: identityFor('session-1'),
  providerSessionId: THREAD_ID,
  accountHome: HOME
}

const readLaunch: NonNullable<CodexStructuredSessionAdapterDeps['readLaunch']> = async () => ({
  command: '/bin/codex',
  args: ['-c', 'model="gpt-live"', 'app-server'],
  cwd: '/work/repo',
  codexHome: HOME.path,
  resumeThreadId: THREAD_ID,
  permissionPolicy: codexStructuredPermissionPolicy('full-access'),
  env: { PATH: '/bin', CODEX_HOME: HOME.path },
  envToDelete: ['QUIRKY_SCRATCH']
})

type ForkCall = { invocation: CodexAppServerInvocation; method: string; params: unknown }

/** A short-lived app-server double: records what the copy spawned and asked, answers `reply`. */
function copyServer(reply: (params: Record<string, unknown> | undefined) => unknown) {
  const calls: ForkCall[] = []
  const runSession: typeof runCodexAppServerSession = async (invocation, body) =>
    body({
      request: async (method, params) => {
        calls.push({ invocation, method, params })
        return reply(params)
      },
      notify: () => {}
    })
  return { calls, runSession }
}

const forked = () => ({
  thread: {
    id: 'thread-copy',
    forkedFromId: THREAD_ID,
    ephemeral: false,
    path: '/homes/a/sessions/2026/12/03/rollout-thread-copy.jsonl'
  }
})

describe('copying a Codex chat conversation', () => {
  it('forks through its own app-server under the chat home, whether or not the chat runs', async () => {
    const codex = fakeCodex()
    const server = copyServer(forked)
    const adapter = adapterFor(codex, { codexHome: HOME.path }, [], {
      readLaunch,
      runAppServerSession: server.runSession
    })
    const expected = {
      sessionId: 'thread-copy',
      filePath: '/homes/a/sessions/2026/12/03/rollout-thread-copy.jsonl'
    }

    await expect(adapter.copyConversation?.(input)).resolves.toEqual(expected)
    expect(codex.connections).toHaveLength(0)
    expect(server.calls).toEqual([
      {
        invocation: expect.objectContaining({
          command: '/bin/codex',
          args: ['-c', 'model="gpt-live"', 'app-server'],
          cwd: '/work/repo',
          env: { PATH: '/bin', CODEX_HOME: HOME.path },
          envToDelete: ['QUIRKY_SCRATCH'],
          treeKillOnFinish: true
        }),
        method: 'thread/fork',
        params: {
          threadId: THREAD_ID,
          ephemeral: false,
          excludeTurns: true,
          sandbox: 'danger-full-access',
          approvalPolicy: 'never'
        }
      }
    ])

    await acquireReadyCodexForTest(adapter, {
      identity: identityFor('session-1'),
      fence: 7,
      spawnToken: 'spawn-9'
    })
    const chat = codex.connections[0]!
    const chatCalls = [...chat.calls]
    await expect(adapter.copyConversation?.(input)).resolves.toEqual(expected)
    expect(chat.calls).toEqual(chatCalls)
    expect(chat.closeCount).toBe(0)
    expect(server.calls).toHaveLength(2)
    await adapter.closeAll()
  })

  it('refuses a copy under another account home without starting Codex', async () => {
    const server = copyServer(forked)
    const adapter = adapterFor(fakeCodex(), {}, [], {
      readLaunch,
      runAppServerSession: server.runSession
    })

    await expect(
      adapter.copyConversation?.({ ...input, accountHome: { ...HOME, path: '/homes/b' } })
    ).rejects.toThrow('Select the account this chat uses')
    expect(server.calls).toHaveLength(0)
  })

  it.each([
    [
      'a Codex without thread/fork',
      () => {
        throw new CodexAppServerUnsupportedError('no thread/fork')
      },
      'This Codex version cannot copy a chat'
    ],
    ['the original thread', () => ({ thread: { id: THREAD_ID } }), 'Codex could not copy'],
    [
      'an unsaved thread',
      () => ({ thread: { id: 'thread-copy', ephemeral: true } }),
      'Codex could not copy'
    ]
  ])('fails the copy on %s', async (_case, reply, message) => {
    const adapter = adapterFor(fakeCodex(), {}, [], {
      readLaunch,
      runAppServerSession: copyServer(reply).runSession
    })

    await expect(adapter.copyConversation?.(input)).rejects.toThrow(message)
  })

  it('stops a copy under way on shutdown and waits for its app-server to be reaped', async () => {
    let reaped = false
    const runSession: typeof runCodexAppServerSession = async (invocation) => {
      await new Promise((resolve) => invocation.signal?.addEventListener('abort', resolve))
      await Promise.resolve()
      reaped = true
      throw new Error('codex app-server session stopped')
    }
    const adapter = adapterFor(fakeCodex(), {}, [], {
      readLaunch,
      runAppServerSession: runSession
    })

    const copy = adapter.copyConversation?.(input)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await adapter.closeAll()

    expect(reaped).toBe(true)
    await expect(copy).rejects.toThrow('Codex could not copy')
  })
})

describe('deleting a Codex conversation copy a fork left behind', () => {
  const deletion = {
    identity: input.identity,
    copy: { sessionId: 'thread-copy', filePath: '/homes/a/sessions/rollout-thread-copy.jsonl' },
    accountHome: HOME
  }

  it('deletes the copied thread through its own app-server under the chat home', async () => {
    const server = copyServer(() => ({}))
    const adapter = adapterFor(fakeCodex(), {}, [], {
      readLaunch,
      runAppServerSession: server.runSession
    })

    await expect(adapter.deleteConversationCopy?.(deletion)).resolves.toBe(true)
    expect(server.calls).toEqual([
      {
        invocation: expect.objectContaining({
          env: { PATH: '/bin', CODEX_HOME: HOME.path },
          treeKillOnFinish: true
        }),
        method: 'thread/delete',
        params: { threadId: 'thread-copy' }
      }
    ])
  })

  it('keeps the copy when the installed Codex has no thread/delete', async () => {
    const adapter = adapterFor(fakeCodex(), {}, [], {
      readLaunch,
      runAppServerSession: copyServer(() => {
        throw new CodexAppServerUnsupportedError('no thread/delete')
      }).runSession
    })

    await expect(adapter.deleteConversationCopy?.(deletion)).resolves.toBe(false)
  })
})

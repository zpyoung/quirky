import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
import { openCodexThread } from './codex-structured-thread-open'

const HOME = { variable: 'CODEX_HOME', path: '' }
const input = {
  identity: identityFor('session-1'),
  providerSessionId: THREAD_ID,
  accountHome: HOME
}
const COPIED_THREAD = 'thread-copy'
let sourcePath: string
let copyPath: string
const jsonl = (rows: readonly object[]) => rows.map((row) => `${JSON.stringify(row)}\n`).join('')
const fullAccessRow = settings(THREAD_ID, {
  permission_profile: { type: 'disabled' },
  approval_policy: 'never',
  approvals_reviewer: 'user'
})
const workspaceProfile = {
  type: 'managed',
  network: 'restricted',
  file_system: {
    type: 'restricted',
    entries: [
      { path: { type: 'special', value: { kind: 'root' } }, access: 'read' },
      { path: { type: 'special', value: { kind: 'project_roots' } }, access: 'write' }
    ]
  }
}
const copyHead = {
  type: 'session_meta',
  payload: {
    id: COPIED_THREAD,
    history_mode: 'paginated',
    history_base: { thread_id: THREAD_ID, end_ordinal_exclusive: 2 }
  }
}

function settings(threadId: string, threadSettings: object) {
  return {
    type: 'event_msg',
    payload: {
      type: 'thread_settings_applied',
      thread_id: threadId,
      thread_settings: threadSettings
    }
  }
}

const writeCopy = (rows: readonly object[]) => writeFile(copyPath, jsonl([copyHead, ...rows]))

beforeEach(async () => {
  HOME.path = await mkdtemp(join(tmpdir(), 'codex-fork-posture-'))
  const sessions = join(HOME.path, 'sessions')
  await mkdir(sessions)
  sourcePath = join(sessions, `rollout-${THREAD_ID}.jsonl`)
  copyPath = join(sessions, `rollout-${COPIED_THREAD}.jsonl`)
  await writeFile(
    sourcePath,
    jsonl([{ type: 'session_meta', payload: { id: THREAD_ID } }, fullAccessRow])
  )
})

afterEach(async () => {
  await rm(HOME.path, { recursive: true, force: true })
})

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
    id: COPIED_THREAD,
    forkedFromId: THREAD_ID,
    ephemeral: false,
    path: copyPath
  },
  sandbox: { type: 'workspaceWrite' },
  approvalPolicy: 'on-request',
  approvalsReviewer: 'user'
})

const ASK_SETTINGS = {
  permission_profile: workspaceProfile,
  approval_policy: 'on-request',
  approvals_reviewer: 'user'
}

describe('copying a Codex chat conversation', () => {
  it('forks through its own app-server under the chat home, whether or not the chat runs', async () => {
    const codex = fakeCodex()
    const sourceBefore = await readFile(sourcePath, 'utf8')
    const server = copyServer(async () => {
      await writeCopy([settings(COPIED_THREAD, ASK_SETTINGS)])
      return forked()
    })
    const adapter = adapterFor(codex, { codexHome: HOME.path }, [], {
      readLaunch,
      runAppServerSession: server.runSession
    })
    const expected = {
      sessionId: COPIED_THREAD,
      filePath: copyPath,
      codexForkPermissionMode: 'ask'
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
          cwd: '/work/repo',
          ephemeral: false,
          excludeTurns: true,
          sandbox: 'workspace-write',
          approvalPolicy: 'on-request',
          approvalsReviewer: 'user'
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
    expect(await readFile(sourcePath, 'utf8')).toBe(sourceBefore)
    expect(await readFile(copyPath, 'utf8')).toBe(
      jsonl([copyHead, settings(COPIED_THREAD, ASK_SETTINGS)])
    )
    await adapter.closeAll()
  })

  it.each(['user', 'auto_review'] as const)(
    'uses the confirmed %s reviewer, including a ceiling lowered by Codex, on resume',
    async (reviewer) => {
      const server = copyServer(async () => {
        await writeCopy([
          settings(COPIED_THREAD, { ...ASK_SETTINGS, approvals_reviewer: reviewer })
        ])
        return { ...forked(), approvalsReviewer: reviewer }
      })
      const adapter = adapterFor(fakeCodex(), {}, [], {
        readLaunch,
        runAppServerSession: server.runSession
      })
      const copy = await adapter.copyConversation?.({ ...input, codexForkPermissionMode: 'auto' })
      const mode = reviewer === 'user' ? 'ask' : 'auto'
      if (!copy?.codexForkPermissionMode) {
        throw new Error('No confirmed Codex fork')
      }
      const { sessionId, codexForkPermissionMode } = copy
      expect(codexForkPermissionMode).toBe(mode)
      expect(server.calls[0]?.params).toMatchObject({ approvalsReviewer: 'auto_review' })

      const resume = copyServer(() => ({ ...forked(), approvalsReviewer: reviewer }))
      await resume.runSession(server.calls[0]!.invocation, (rpc) =>
        openCodexThread(
          rpc,
          {
            cwd: '/work/repo',
            resumeThreadId: sessionId,
            permissionPolicy: codexStructuredPermissionPolicy(codexForkPermissionMode)
          },
          null
        )
      )
      expect(resume.calls).toMatchObject([
        {
          method: 'thread/resume',
          params: {
            threadId: COPIED_THREAD,
            sandbox: 'workspace-write',
            approvalPolicy: 'on-request',
            approvalsReviewer: reviewer
          }
        }
      ])
    }
  )

  it.each([
    ['no sandbox receipt', { sandbox: undefined }, ASK_SETTINGS, 'did not report'],
    [
      'older read-only default',
      { sandbox: { type: 'readOnly' }, approvalPolicy: 'never' },
      ASK_SETTINGS,
      'cannot preserve'
    ],
    [
      'unconfined receipt',
      { sandbox: { type: 'dangerFullAccess' } },
      ASK_SETTINGS,
      'cannot preserve'
    ],
    ['disabled approvals', { approvalPolicy: 'never' }, ASK_SETTINGS, 'cannot preserve'],
    [
      'unapproved auto reviewer',
      { approvalsReviewer: 'auto_review' },
      ASK_SETTINGS,
      'unauthorized'
    ],
    ['missing reviewer', { approvalsReviewer: undefined }, ASK_SETTINGS, 'unconfirmed'],
    [
      'mismatched saved approval policy',
      {},
      { ...ASK_SETTINGS, approval_policy: 'never' },
      'saved Codex fork'
    ],
    [
      'mismatched saved sandbox',
      {},
      { ...ASK_SETTINGS, permission_profile: { type: 'disabled' } },
      'saved Codex fork'
    ],
    ['only inherited settings', {}, undefined, 'saved Codex fork']
  ] as const)(
    'refuses %s without issuing a resume or deleting either rollout',
    async (_label, receipt, saved, message) => {
      const sourceBefore = await readFile(sourcePath, 'utf8')
      const rows = [fullAccessRow, ...(saved ? [settings(COPIED_THREAD, saved)] : [])]
      const server = copyServer(async () => {
        await writeCopy(rows)
        return { ...forked(), ...receipt }
      })
      const adapter = adapterFor(fakeCodex(), {}, [], {
        readLaunch,
        runAppServerSession: server.runSession
      })

      await expect(adapter.copyConversation?.(input)).rejects.toThrow(message)
      expect(server.calls.map(({ method }) => method)).toEqual(['thread/fork'])
      expect(await readFile(sourcePath, 'utf8')).toBe(sourceBefore)
      expect(await readFile(copyPath, 'utf8')).toBe(jsonl([copyHead, ...rows]))
    }
  )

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
    copy: { sessionId: COPIED_THREAD },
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

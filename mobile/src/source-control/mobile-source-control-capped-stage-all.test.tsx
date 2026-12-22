import { act, useRef } from 'react'
import { describe, expect, it, vi, type Mock } from 'vitest'
import { GIT_STAGE_WORKTREE_SCOPE_UNSUPPORTED_MESSAGE } from '../../../src/shared/git-stage-worktree-scope'
import { useRouteHandoff } from '../navigation/route-handoff'
import { mountHookAsync } from '../test-support/mounted-react'
import { gitStatusHostPayloadSchema } from './git-status-reply-schema'
import type { MobileGitStatusResult } from './mobile-git-status'
import { idleRunnerParams } from './mobile-source-control-runners.test-fixture'
import { useMobileSourceControlRunners } from './use-mobile-source-control-runners'

vi.mock('expo-router', async () =>
  (await import('./mobile-source-control-runners.test-fixture')).inertExpoRouter()
)

/** The capped first rows `git.status` returned; the host has thousands more it did not list. */
const LISTED = ['src/a.ts', 'src/b.ts']

function cappedStatus(): MobileGitStatusResult {
  return gitStatusHostPayloadSchema.parse({
    entries: LISTED.map((path) => ({ path, status: 'modified', area: 'unstaged' })),
    didHitLimit: true
  })
}

type SendGitRequest = <T>(method: string, params?: Record<string, unknown>) => Promise<T>
type SendGitCall = (method: string, params?: Record<string, unknown>) => Promise<unknown>

/** Adapts a non-generic recorder to the hook's generic request signature. */
function asSendGitRequest(recorder: Mock<SendGitCall>): SendGitRequest {
  return async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
    const reply = await recorder(method, params)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each test resolves the recorder with the git.bulkStage reply shape the stage-all runner reads.
    return reply as T
  }
}

async function runStageAll(status: MobileGitStatusResult, recorder: Mock<SendGitCall>) {
  const setActionError = vi.fn()
  const hook = await mountHookAsync(() => {
    const router = useRouteHandoff()
    const mountedRef = useRef(true)
    const busyActionRef = useRef<string | null>(null)
    return useMobileSourceControlRunners({
      ...idleRunnerParams(),
      client: null,
      status,
      stageablePaths: LISTED,
      router,
      sendGitRequest: asSendGitRequest(recorder),
      mountedRef,
      busyActionRef,
      setActionError
    })
  }, undefined)
  await act(async () => {
    await hook.current.stageAll()
  })
  return { setActionError }
}

describe('mobile Stage All on a capped git.status', () => {
  it('keeps didHitLimit from the host reply', () => {
    expect(cappedStatus().didHitLimit).toBe(true)
  })

  it('asks the host to stage every change instead of the capped rows', async () => {
    const sendGitRequest = vi.fn<SendGitCall>().mockResolvedValue({ ok: true, stagedScope: 'all' })

    const { setActionError } = await runStageAll(cappedStatus(), sendGitRequest)

    expect(sendGitRequest).toHaveBeenCalledWith('git.bulkStage', { filePaths: [], scope: 'all' })
    expect(setActionError.mock.calls.map(([value]) => value).filter(Boolean)).toEqual([])
  })

  it('reports an older host that answered without a receipt', async () => {
    // An older host strips `scope`, stages the empty list, and replies `{ ok: true }`.
    const sendGitRequest = vi.fn<SendGitCall>().mockResolvedValue({ ok: true })

    const { setActionError } = await runStageAll(cappedStatus(), sendGitRequest)

    expect(setActionError).toHaveBeenLastCalledWith(GIT_STAGE_WORKTREE_SCOPE_UNSUPPORTED_MESSAGE)
  })

  it('still stages the listed rows when the listing is complete', async () => {
    const sendGitRequest = vi.fn<SendGitCall>().mockResolvedValue({ ok: true })
    const complete = gitStatusHostPayloadSchema.parse({
      entries: LISTED.map((path) => ({ path, status: 'modified', area: 'unstaged' }))
    })

    await runStageAll(complete, sendGitRequest)

    expect(sendGitRequest).toHaveBeenCalledWith('git.bulkStage', { filePaths: LISTED })
  })
})

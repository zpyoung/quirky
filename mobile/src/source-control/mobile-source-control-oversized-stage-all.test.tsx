import { act, useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { BRIDGE_MAX_MESSAGE_BYTES } from '../mobile-web-shell/bridge/bridge-caps'
import { createFakeBridgePortPair } from '../mobile-web-shell/bridge/bridge-port-pair-test-harness'
import { useRouteHandoff } from '../navigation/route-handoff'
import { mountHookAsync } from '../test-support/mounted-react'
import { idleRunnerParams } from './mobile-source-control-runners.test-fixture'
import { useMobileGitRequests } from './use-mobile-git-requests'
import { useMobileSourceControlRunners } from './use-mobile-source-control-runners'

vi.mock('expo-router', async () =>
  (await import('./mobile-source-control-runners.test-fixture')).inertExpoRouter()
)

// Frames are never chunked and the shell drops an oversized one unanswered, so the page must refuse
// it itself and the panel must show that refusal. Neither half alone is the claim.

/** Long enough that stage-all's one frame cannot fit, in the shape `git.status` reports paths. */
const PATH_COUNT = 12_000
const STAGEABLE_PATHS = Array.from(
  { length: PATH_COUNT },
  (_, index) => `packages/app/src/features/some/deeply/nested/module/file-${index}-abcdefghij.ts`
)

describe('stage-all over the outbound frame cap', () => {
  it('refuses the frame at the page rather than posting one the shell drops', async () => {
    const pair = createFakeBridgePortPair()
    await pair.flush()
    const postedBefore = pair.toShell.length

    const rejection = await pair.client
      .sendRequest('git.bulkStage', { worktree: 'id:wt-1', filePaths: STAGEABLE_PATHS })
      .then(
        () => null,
        (error: unknown) => error
      )
    await pair.flush()

    expect(rejection).toBeInstanceOf(Error)
    // Named rather than matched on the text, so the message stays free to be reworded.
    expect(rejection instanceof Error ? rejection.name : String(rejection)).toBe(
      'BridgeRequestOversizedError'
    )
    // The frame never left, which is what makes this a definite failure: nothing ran on the
    // desktop, so the caller may say so and may offer the smaller retry.
    expect(pair.toShell.length).toBe(postedBefore)
    expect(pair.hostDiagnostics).toEqual([])
    expect(pair.diagnostics.map((entry) => entry.kind)).toEqual(['send-oversized'])
    const [diagnostic] = pair.diagnostics
    expect(diagnostic.kind === 'send-oversized' ? diagnostic.bytes : 0).toBeGreaterThan(
      BRIDGE_MAX_MESSAGE_BYTES
    )
  })

  it('puts a readable message on the panel’s error surface, and stops being busy', async () => {
    const pair = createFakeBridgePortPair()
    await pair.flush()
    const setActionError = vi.fn()
    const setBusyAction = vi.fn()

    const hook = await mountHookAsync(() => {
      const router = useRouteHandoff()
      const mountedRef = useRef(true)
      const busyActionRef = useRef<string | null>(null)
      const { sendGitRequest } = useMobileGitRequests({
        client: pair.client,
        connState: 'connected',
        worktreeId: 'wt-1'
      })
      return useMobileSourceControlRunners({
        ...idleRunnerParams(),
        client: pair.client,
        router,
        stageablePaths: STAGEABLE_PATHS,
        sendGitRequest,
        mountedRef,
        busyActionRef,
        setBusyAction,
        setActionError
      })
    }, undefined)
    await act(async () => {
      await hook.current.stageAll()
    })

    // A readable sentence: not a code, not null, not empty.
    const message = setActionError.mock.calls.map(([value]) => value).findLast(Boolean)
    expect(message).toBeTruthy()
    expect(message).toMatch(/[a-z]{4}/)
    expect(message).not.toMatch(/^bridge_/)
    // The screen is not left spinning.
    expect(setBusyAction.mock.calls.map(([value]) => value)).toEqual(['stage-all', null])
  })
})

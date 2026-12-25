// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree, TEST_REPO } from '@/store/slices/worktrees-slice-test-fixtures'
import { useWorktreeProjectTarget, useWorktreeRuntimeTarget } from './use-worktree-runtime-target'

const initialState = useAppStore.getInitialState()

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
})

it('keeps the runtime target identity stable across unrelated store writes', () => {
  let renders = 0
  const { result } = renderHook(() => {
    renders += 1
    return useWorktreeRuntimeTarget('worktree-1')
  })

  const first = result.current
  const rendersAfterMount = renders

  act(() => {
    for (let index = 0; index < 50; index += 1) {
      useAppStore.setState({ activeRepoId: `repo-${index}` })
    }
  })

  // A selector that built the target object inline re-rendered on every write.
  expect(renders).toBe(rendersAfterMount)
  expect(result.current).toBe(first)
})

it.each([
  ['this app for a direct SSH worktree', undefined, { kind: 'local' }],
  [
    'the server that reaches the SSH host',
    'owner-hub',
    { kind: 'environment', environmentId: 'owner-hub' }
  ]
])('asks %s about its project', (_case, runtimeOwnerEnvironmentId, target) => {
  const worktreeId = 'repo::/srv/checkout'
  useAppStore.setState({
    repos: [{ ...TEST_REPO, id: 'repo', executionHostId: 'ssh:box' }],
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: worktreeId,
          repoId: 'repo',
          hostId: 'ssh:box',
          runtimeOwnerEnvironmentId
        })
      ]
    }
  })
  expect(renderHook(() => useWorktreeRuntimeTarget(worktreeId)).result.current).toBeNull()
  expect(renderHook(() => useWorktreeProjectTarget(worktreeId)).result.current).toEqual(target)
})

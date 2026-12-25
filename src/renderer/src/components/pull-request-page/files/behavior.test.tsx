// @vitest-environment happy-dom

import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  passage,
  readyBehavior,
  RETRY_FILE
} from '@/components/behavior-review/behavior-review.test-fixture'
import type * as RuntimeRpc from '@/runtime/runtime-rpc-client'
import { usePRFilesBehavior } from './behavior'

const FORK_POINT = 'd'.repeat(40)
const BASE_TIP = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const host = vi.hoisted(() => ({
  calls: [] as { target: unknown; params: Record<string, unknown> }[]
}))
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpc>()),
  runtimeEnvironmentSupportsCapability: async () => true,
  callRuntimeRpc: async (target: unknown, _method: string, params: Record<string, unknown>) => {
    host.calls.push({ target, params })
    return {
      version: 1,
      pinned: {
        provider: 'github',
        repoId: 'server-repo',
        workspaceId: 'wt',
        mode: 'merge-base',
        base: { commit: 'd'.repeat(40), tree: '1' },
        head: { commit: 'b'.repeat(40), tree: '2' }
      },
      moved: false,
      behavior: readyBehavior()
    }
  }
}))
afterEach(cleanup)

it('asks the repository’s own host, and trusts the old side only at the commit it compared', async () => {
  const props = (baseSha: string) => ({
    entries: [],
    repoId: 'repo',
    sourceContext: {
      kind: 'task-source',
      provider: 'github',
      projectId: 'project',
      hostId: 'runtime:server',
      repoId: 'server-repo'
    } as const,
    prNumber: 7,
    headSha: HEAD,
    baseSha,
    onNavigate: vi.fn()
  })
  const { result, rerender } = renderHook(usePRFilesBehavior, { initialProps: props(BASE_TIP) })
  await waitFor(() => expect(result.current.behavior).not.toBeNull())
  expect(host.calls[0]).toMatchObject({
    target: { kind: 'environment', environmentId: 'server' },
    params: {
      member: { repoId: 'server-repo' },
      provider: 'github',
      comparison: { mode: 'merge-base', base: BASE_TIP, head: HEAD }
    }
  })
  const { holds } = result.current.column
  expect(holds?.(passage('before', RETRY_FILE, 1))).toBe(false)
  expect(holds?.(passage('after', RETRY_FILE, 1))).toBe(true)

  rerender(props(FORK_POINT))
  await waitFor(() =>
    expect(result.current.column.holds?.(passage('before', RETRY_FILE, 1))).toBe(true)
  )
})

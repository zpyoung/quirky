import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'
import type { PRInfo } from '../../shared/github/pull-request-types'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { observePRRefreshOutcome } from '../github/pr-refresh-observers'
import { enqueuePRRefresh } from '../github/pr-refresh-coordinator'
import { setNeedsYouLedger } from './needs-you-ledger'
import { sourceTestLedger } from './sources/source-test-ledger.test-fixture'
import { startNeedsYouSources } from './needs-you-sources'

vi.mock('../github/pr-refresh-coordinator', () => ({ enqueuePRRefresh: vi.fn() }))
vi.mock('../notifications/notification-delivery-service', () => ({
  getActiveNotificationDeliveryService: () => null
}))
vi.mock('../runtime/structured-agent-session-runtime', () => ({
  onStructuredAgentSessionHostInstalled: () => () => {}
}))

const LOCAL_REPO: Repo = {
  id: 'repo-1',
  path: '/work/project',
  displayName: 'Project',
  badgeColor: 'blue',
  addedAt: 1,
  executionHostId: 'local'
}
const REMOTE_REPO: Repo = {
  ...LOCAL_REPO,
  connectionId: 'remote',
  executionHostId: 'ssh:remote',
  ghAccount: { host: 'github.com', user: 'remote-owner' }
}
const PR: PRInfo = {
  number: 23,
  title: 'Worktree notes',
  url: 'https://github.com/acme/project/pull/23',
  state: 'open',
  checksStatus: 'success',
  mergeable: 'MERGEABLE',
  updatedAt: '2026-12-23T08:00:00Z'
}

let stop = (): void => {}
let dispose = (): void => {}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(9_000)
  vi.mocked(enqueuePRRefresh).mockClear()
})
afterEach(() => {
  stop()
  setNeedsYouLedger(null)
  dispose()
  vi.useRealTimers()
})

describe('Needs you host PR refreshes', () => {
  it.each(['local-first', 'remote-first'])(
    'follows off-screen merges on the correct host with twin repo rows (%s)',
    async (order) => {
      const { ledger, dispose: closeLedger } = sourceTestLedger()
      dispose = closeLedger
      setNeedsYouLedger(ledger)
      const repos = order === 'local-first' ? [LOCAL_REPO, REMOTE_REPO] : [REMOTE_REPO, LOCAL_REPO]
      const store = {
        getRepo: (id: string) => repos.find((repo) => repo.id === id),
        getRepos: () => repos,
        getGitHubCache: () => ({
          pr: { 'ssh:remote::repo-1::notes': { data: PR, fetchedAt: 1 } }
        }),
        getWorktreeMeta: () => undefined,
        getFolderWorkspaces: () => [],
        getProjectGroups: () => []
      }
      const runtime = {
        getAskServices: () => ({ registry: { listOpen: () => [], settleOvertaken: () => {} } }),
        agentTransitions: { subscribe: () => () => {} },
        workspaceLayoutReads: { onLayoutOperationCommitted: () => () => {} },
        listManagedWorktrees: async () => ({
          worktrees: [
            {
              id: 'repo-1::/work/notes',
              repoId: 'repo-1',
              branch: 'refs/heads/notes',
              linkedPR: null,
              hostId: 'ssh:remote'
            }
          ]
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only source subscriptions and the worktree listing are reached; no terminal or chat events are emitted.
      const sourceRuntime = runtime as unknown as QuirkyRuntimeService
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this store supplies every catalog/cache read used by source startup and PR routing.
      stop = startNeedsYouSources(sourceRuntime, store as unknown as Store)
      await vi.advanceTimersByTimeAsync(0)

      expect(ledger.snapshot()).toEqual([
        expect.objectContaining({ kind: 'pr-ready', title: 'Checks passed on #23' })
      ])
      const candidate = vi.mocked(enqueuePRRefresh).mock.calls[0]?.[0]
      expect(candidate).toMatchObject({
        repoPath: REMOTE_REPO.path,
        connectionId: 'remote',
        executionHostId: 'ssh:remote',
        localGitOptions: { ghAccount: REMOTE_REPO.ghAccount },
        linkedPRNumber: 23,
        linkedPRUrl: PR.url
      })
      if (!candidate) {
        throw new Error('Expected an outstanding remote PR refresh')
      }
      vi.mocked(enqueuePRRefresh).mockClear()
      await vi.advanceTimersByTimeAsync(2 * 60_000)
      expect(enqueuePRRefresh).toHaveBeenCalledWith(candidate, 'watched', 20)

      observePRRefreshOutcome(candidate, {
        kind: 'found',
        pr: { ...PR, state: 'merged' },
        fetchedAt: Date.now()
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(ledger.snapshot()).toEqual([
        expect.objectContaining({ kind: 'pr-merged', title: '#23 was merged' })
      ])
      vi.mocked(enqueuePRRefresh).mockClear()
      await vi.advanceTimersByTimeAsync(2 * 60_000)
      expect(enqueuePRRefresh).not.toHaveBeenCalled()

      stop()
      await vi.advanceTimersByTimeAsync(2 * 60_000)
      expect(enqueuePRRefresh).not.toHaveBeenCalled()
    }
  )
})

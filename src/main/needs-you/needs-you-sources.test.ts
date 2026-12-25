import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'
import type { PRInfo } from '../../shared/github/pull-request-types'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { observePRRefreshOutcome } from '../github/pr-refresh-observers'
import { enqueuePRRefresh } from '../github/pr-refresh-coordinator'
import { AVATAR_PRESENCE_TTL_MS } from '../../shared/avatar/avatar-types'
import { setAvatarHold } from '../avatar/avatar-hold'
import { holdForYou, type AvatarFloorHoldInput } from '../avatar/avatar-floor-hold'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import { ApprovalGate } from '../runtime/approvals/approval-gate'
import { bindAvatarStores } from '../runtime/rpc/methods/avatar'
import { setNeedsYouLedger } from './needs-you-ledger'
import { trackApprovalAsks } from './sources/approval'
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
  setAvatarHold(null)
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

const RESTART_RULE =
  'Whenever a digest change (workday-digest-service or workday-digest-web) is merged, update and restart the running digest without asking. Start the service the normal way, never with HOME= in front.'

describe('Needs you merge follow-up for the avatar', () => {
  async function mergeWithAvatarOn(avatarHostId: string, rule: 'none' | 'confirmed') {
    const { ledger, hold, stores, dispose: closeLedger } = sourceTestLedger()
    dispose = closeLedger
    setNeedsYouLedger(ledger)
    setAvatarHold(hold)
    hold.setPresence({ avatarHostId, expiresAt: Date.now() + AVATAR_PRESENCE_TTL_MS })
    if (rule === 'confirmed') {
      const proposed = stores.rules.add(
        {
          text: RESTART_RULE,
          kind: 'judgment',
          action: null,
          scope: { kind: 'global', id: null },
          coversKinds: ['pr-merged', 'finished', 'agent-finished']
        },
        'avatar'
      )
      stores.rules.confirm(proposed.id)
    }
    const store = {
      getRepo: (id: string) => (id === REMOTE_REPO.id ? REMOTE_REPO : undefined),
      getRepos: () => [REMOTE_REPO],
      getGitHubCache: () => ({
        pr: { 'ssh:remote::repo-1::notes': { data: PR, fetchedAt: 1 } }
      }),
      getWorktreeMeta: () => undefined,
      getFolderWorkspaces: () => [],
      getProjectGroups: () => []
    }
    const runtime = {
      getRuntimeId: () => 'this-host',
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only source subscriptions, the runtime id and the worktree listing are reached.
    const sourceRuntime = runtime as unknown as QuirkyRuntimeService
    // this host's avatar.db: empty unless the rule above was confirmed here
    bindAvatarStores(sourceRuntime, stores)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this store supplies every catalog/cache read used by source startup and PR routing.
    stop = startNeedsYouSources(sourceRuntime, store as unknown as Store)
    await vi.advanceTimersByTimeAsync(0)
    const candidate = vi.mocked(enqueuePRRefresh).mock.calls[0]?.[0]
    if (!candidate) {
      throw new Error('Expected an outstanding PR refresh')
    }
    observePRRefreshOutcome(candidate, {
      kind: 'found',
      pr: { ...PR, state: 'merged' },
      fetchedAt: Date.now()
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(ledger.snapshot()).toEqual([
      expect.objectContaining({ kind: 'pr-merged', title: '#23 was merged' })
    ])
    return hold.items(['held']).filter((item) => item.kind === 'finished')
  }

  it('wakes an avatar running on another host, whose rules this host cannot read', async () => {
    const followUps = await mergeWithAvatarOn('mac-avatar-host', 'none')
    expect(followUps).toEqual([
      expect.objectContaining({ holdKey: expect.stringMatching(/^avatar-follow-up:/) })
    ])
  })

  it('spends no turn for an avatar on this host with no confirmed rule', async () => {
    expect(await mergeWithAvatarOn('this-host', 'none')).toEqual([])
  })

  it('wakes an avatar on this host once when it has a confirmed rule', async () => {
    const followUps = await mergeWithAvatarOn('this-host', 'confirmed')
    expect(followUps).toHaveLength(1)
  })
})

describe('approvals left open when Quirky quit', () => {
  it('settles the ones whose call died and keeps the ones their owner reopens', async () => {
    const { ledger, dispose: closeLedger } = sourceTestLedger()
    const db = new AskDb(':memory:')
    dispose = () => {
      db.close()
      closeLedger()
    }
    setNeedsYouLedger(ledger)
    const requestIdOf = (askId: string) => db.getAsk(askId)?.request_id ?? null
    const input = (summary: string): AvatarFloorHoldInput => ({
      sessionId: 'chat-1',
      reasons: ['destructive'],
      summary,
      commands: [],
      prompts: [],
      originalText: null,
      worktreeId: null
    })
    const proposal: AvatarFloorHoldInput = {
      ...input('change a setting'),
      verified: { display: ['Proposal mp_1'] },
      botName: 'Triage',
      requestKey: 'mercury-mp_0d9f7f0e-5f0b-4c39-9d0c-0a4f3f1c2b7e'
    }

    const lastRun = new AskRegistry(db)
    const stopTracking = trackApprovalAsks(lastRun, requestIdOf)
    const gate = new ApprovalGate({ readPolicy: () => ({}), registry: () => lastRun })
    void holdForYou(lastRun, input('remove a worktree'))
    void holdForYou(lastRun, { ...input('close a chat'), botName: 'Triage' })
    void holdForYou(lastRun, { ...input('run a check'), verified: { display: ['npm test'] } })
    void holdForYou(lastRun, proposal)
    void gate.require(
      'workspace-delete',
      { kind: 'terminal', label: 'Claude' },
      'delete a branch',
      []
    )
    await lastRun.register(
      { questions: [{ id: 'next', type: 'text', question: 'What next?' }] },
      { paneKey: null, worktreeId: null },
      { requestId: 'agent-question' }
    )
    expect(ledger.snapshot().map((item) => item.title)).toEqual(
      expect.arrayContaining(['The avatar wants to: remove a worktree'])
    )
    stopTracking()

    const registry = new AskRegistry(db)
    expect(registry.listOpen()).toHaveLength(6)
    trackApprovalAsks(registry, requestIdOf)
    const runtime = {
      getAskServices: () => ({ registry }),
      agentTransitions: { subscribe: () => () => {} },
      workspaceLayoutReads: { onLayoutOperationCommitted: () => () => {} },
      listManagedWorktrees: async () => ({ worktrees: [] })
    }
    const store = { getRepos: () => [], getGitHubCache: () => ({ pr: {} }) }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the ask registry, source subscriptions and worktree listing are reached.
    const sourceRuntime = runtime as unknown as QuirkyRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: source startup reads only the repos and PR cache supplied here.
    stop = startNeedsYouSources(sourceRuntime, store as unknown as Store)

    expect(registry.listOpen().map((ask) => ask.requestId)).toEqual([
      `avatar-floor-verified-bot-${proposal.requestKey}`,
      'agent-question'
    ])
    expect(ledger.snapshot().map((item) => item.title)).toEqual([
      'Triage wants to: change a setting'
    ])
    expect(
      ledger.recent(Date.now()).map(({ title, resolution }) => ({ title, resolution }))
    ).toEqual(
      expect.arrayContaining(
        ['The avatar wants to: remove a worktree', 'Claude wants to: delete a branch'].map(
          (title) => ({
            title,
            resolution: expect.objectContaining({ by: 'source', reason: 'source-gone' })
          })
        )
      )
    )

    const reopened = holdForYou(registry, proposal)
    const [card] = registry.listOpen()
    registry.answer(card.askId, { allow: { value: true, source: 'input' } }, [])
    await expect(reopened).resolves.toBe('approved')
  })
})

import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { NeedsYouHostState } from '@/store/slices/needs-you/needs-you-host-state'
import type { Worktree } from '../../../../../shared/worktree/types'
import { ledgerWaitingFor, needsYouKeyOf, selectNeedsYouSet, summarizeNeedsYou } from './needs-you'

const initialState = useAppStore.getState()

function ledgerHost(hostKey: 'local' | `runtime:${string}`, waiting: string[]): NeedsYouHostState {
  return {
    hostKey,
    environmentId: hostKey === 'local' ? null : hostKey.slice('runtime:'.length),
    label: hostKey,
    mode: 'ledger',
    items: [],
    waitingWorktreeIds: new Set(waiting)
  }
}

describe('ledgerWaitingFor', () => {
  it('reads a workspace on a host with a ledger from the ledger alone', () => {
    const needsYouHosts = { local: ledgerHost('local', ['repo::/a']) }

    expect(ledgerWaitingFor({ id: 'repo::/a', hostId: 'local' }, { needsYouHosts })).toBe(true)
    expect(ledgerWaitingFor({ id: 'repo::/b', hostId: 'local' }, { needsYouHosts })).toBe(false)
    expect(ledgerWaitingFor({ id: 'repo::/a' }, { needsYouHosts })).toBe(true)
  })

  it('keeps twin workspaces on two hosts apart', () => {
    const needsYouHosts = {
      local: ledgerHost('local', []),
      'runtime:build-box': ledgerHost('runtime:build-box', ['repo::/a'])
    }

    expect(ledgerWaitingFor({ id: 'repo::/a', hostId: 'local' }, { needsYouHosts })).toBe(false)
    expect(
      ledgerWaitingFor({ id: 'repo::/a', hostId: 'runtime:build-box' }, { needsYouHosts })
    ).toBe(true)
  })

  it('leaves a workspace to its own signals when its host keeps no ledger', () => {
    const needsYouHosts: Record<string, NeedsYouHostState> = {
      'runtime:ovh-1': {
        hostKey: 'runtime:ovh-1',
        environmentId: 'ovh-1',
        label: 'ovh-1',
        mode: 'older-version',
        version: '2026.11',
        items: [],
        asksById: new Map()
      },
      'runtime:build-box': {
        hostKey: 'runtime:build-box',
        environmentId: 'build-box',
        label: 'build-box',
        mode: 'no-contact',
        lastContactAt: null
      }
    }

    expect(
      ledgerWaitingFor({ id: 'repo::/a', hostId: 'runtime:ovh-1' }, { needsYouHosts })
    ).toBeNull()
    expect(
      ledgerWaitingFor({ id: 'repo::/a', hostId: 'runtime:build-box' }, { needsYouHosts })
    ).toBeNull()
    expect(ledgerWaitingFor({ id: 'repo::/a', hostId: 'ssh:devbox' }, { needsYouHosts })).toBeNull()
    expect(ledgerWaitingFor({ id: 'repo::/a', hostId: 'local' }, {})).toBeNull()
  })
})

describe('selectNeedsYouSet on a host with a ledger', () => {
  afterEach(() => {
    useAppStore.setState(initialState, true)
  })

  function worktree(overrides: Partial<Worktree> & { id: string }): Worktree {
    return {
      path: `/worktrees/${overrides.id}`,
      head: 'abc',
      branch: 'refs/heads/feature',
      isBare: false,
      isMainWorktree: false,
      repoId: 'repo',
      displayName: overrides.id,
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      linkedGitLabMR: null,
      linkedGitLabIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      ...overrides
    }
  }

  function seed(hosts: Record<string, NeedsYouHostState>, worktrees: Worktree[]): void {
    useAppStore.setState({
      repos: [
        {
          id: 'repo',
          path: '/repo',
          displayName: 'Repo',
          badgeColor: '#fff',
          addedAt: 1,
          kind: 'git'
        }
      ],
      worktreesByRepo: { repo: worktrees },
      needsYouHosts: hosts
    })
  }

  it('lets the ledger alone say waiting, ignoring the worktree smart tier', () => {
    const tiered = worktree({ id: 'repo::/tiered', smartTier: 'needs-you' })
    const listed = worktree({ id: 'repo::/listed' })
    seed({ local: ledgerHost('local', [listed.id]) }, [tiered, listed])

    const set = selectNeedsYouSet(useAppStore.getState())

    expect(set.has(needsYouKeyOf(tiered))).toBe(false)
    expect(set.get(needsYouKeyOf(listed))?.reasons).toEqual(['waiting'])
  })

  // the workspaces the sidebar listed while the titlebar said "Nothing needs you"
  const unreadFromEvidence = [
    'fix-modal-focus',
    'feat-notification-badge',
    'chore-bulk-actions',
    'docs-loading-skeleton',
    'spike-filter-chips',
    'fix-login-redirect'
  ].map((name) => worktree({ id: `repo::/${name}`, isUnread: true, unreadSource: 'agent' }))

  it('counts nothing on the Needs you tab while only unread workspaces are listed', () => {
    seed({ local: ledgerHost('local', []) }, unreadFromEvidence)

    const set = selectNeedsYouSet(useAppStore.getState())

    expect(set.size).toBe(unreadFromEvidence.length)
    expect(summarizeNeedsYou(set)).toEqual({ count: 0, erroredCount: 0 })
  })

  it('counts only the waiting workspace when the titlebar says 1 needs you', () => {
    const waiting = worktree({ id: 'repo::/change-notes', isUnread: true, unreadSource: 'agent' })
    seed({ local: ledgerHost('local', [waiting.id]) }, [waiting, ...unreadFromEvidence])

    expect(summarizeNeedsYou(selectNeedsYouSet(useAppStore.getState())).count).toBe(1)
  })

  it('keeps the smart tier as a waiting reason on a host without a ledger', () => {
    const tiered = worktree({ id: 'repo::/tiered', smartTier: 'needs-you' })
    seed({}, [tiered])

    expect(selectNeedsYouSet(useAppStore.getState()).get(needsYouKeyOf(tiered))?.reasons).toEqual([
      'waiting'
    ])
  })
})

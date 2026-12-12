import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubWorkItemDetails } from '../../../src/shared/github/work-item-types'
import type { RpcClient } from '../transport/rpc-client'
import {
  mobileNativeChatReviewHref,
  useMobileNativeChatChipOpeners,
  type MobileNativeChatChipDetail
} from './use-mobile-native-chat-chip-openers'

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

const client = { id: 'client-a' } as unknown as RpcClient
const otherClient = { id: 'client-b' } as unknown as RpcClient

function mount(args: {
  hostId: string
  worktreeId: string
  client: RpcClient | null
  openReview: (href: string) => void
}): {
  current: () => ReturnType<typeof useMobileNativeChatChipOpeners>
  update: (next: typeof args) => void
} {
  const seen: { value: ReturnType<typeof useMobileNativeChatChipOpeners> | null } = { value: null }
  function Probe(props: typeof args) {
    seen.value = useMobileNativeChatChipOpeners(props)
    return null
  }
  act(() => {
    renderer = create(createElement(Probe, args))
  })
  return {
    current: () => {
      if (!seen.value) {
        throw new Error('probe did not render')
      }
      return seen.value
    },
    update: (next) => act(() => renderer?.update(createElement(Probe, next)))
  }
}

const prItem: GitHubWorkItemDetails = {
  item: {
    id: 'pr-1',
    type: 'pr',
    number: 42,
    title: 'Fix the thing',
    state: 'open',
    url: 'https://example.invalid/pr/42',
    labels: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    author: 'octocat'
  },
  body: 'details',
  comments: []
}

describe('mobileNativeChatReviewHref', () => {
  it('carries the full oid and scope=all on the same host and worktree', () => {
    expect(
      mobileNativeChatReviewHref({
        hostId: 'desk',
        worktreeId: 'repo::/wt',
        commit: { kind: 'commit', rev: 'abc1234', oid: 'abc1234'.padEnd(40, '0') }
      })
    ).toBe(`/h/desk/review/repo%3A%3A%2Fwt?commit=${'abc1234'.padEnd(40, '0')}&scope=all`)
  })
})

describe('useMobileNativeChatChipOpeners', () => {
  it('keeps one openers identity while the scope stands', () => {
    const openReview = vi.fn()
    const mounted = mount({ hostId: 'desk', worktreeId: 'worktree:wt', client, openReview })
    const first = mounted.current().openers
    mounted.update({ hostId: 'desk', worktreeId: 'worktree:wt', client, openReview })
    expect(mounted.current().openers).toBe(first)
  })

  it('routes a verified commit to the review route with its full oid', () => {
    const openReview = vi.fn()
    const mounted = mount({ hostId: 'desk', worktreeId: 'worktree:wt', client, openReview })
    act(() => {
      mounted.current().openers.commit?.({
        kind: 'commit',
        rev: 'abc1234',
        oid: 'abc1234'.padEnd(40, '0')
      })
    })
    expect(openReview).toHaveBeenCalledWith(
      `/h/desk/review/worktree%3Awt?commit=${'abc1234'.padEnd(40, '0')}&scope=all`
    )
    expect(mounted.current().detail).toBeNull()
  })

  it('opens the verified issue and PR in the detail sheet', () => {
    const mounted = mount({
      hostId: 'desk',
      worktreeId: 'worktree:wt',
      client,
      openReview: vi.fn()
    })
    act(() => mounted.current().openers.issue?.({ kind: 'issue', id: 'QRK-695' }))
    expect(mounted.current().detail).toEqual({ kind: 'issue', id: 'QRK-695' })
    act(() => mounted.current().openers.pr?.({ kind: 'pr', number: 42, item: prItem }))
    const detail: MobileNativeChatChipDetail | null = mounted.current().detail
    expect(detail?.kind).toBe('pr')
    if (detail?.kind === 'pr') {
      expect(detail.item).toBe(prItem)
    }
    act(() => mounted.current().closeDetail())
    expect(mounted.current().detail).toBeNull()
  })

  it('retires the open detail and rebuilds openers when the scope or client changes', () => {
    const openReview = vi.fn()
    const mounted = mount({ hostId: 'desk', worktreeId: 'worktree:wt', client, openReview })
    const first = mounted.current().openers
    act(() => mounted.current().openers.issue?.({ kind: 'issue', id: 'QRK-695' }))
    mounted.update({ hostId: 'desk', worktreeId: 'worktree:other', client, openReview })
    expect(mounted.current().detail).toBeNull()
    expect(mounted.current().openers).not.toBe(first)
    act(() => mounted.current().openers.pr?.({ kind: 'pr', number: 42, item: prItem }))
    mounted.update({
      hostId: 'desk',
      worktreeId: 'worktree:other',
      client: otherClient,
      openReview
    })
    expect(mounted.current().detail).toBeNull()
    expect(mounted.current().scopeKey).toBe('desk\0worktree:other')
  })
})

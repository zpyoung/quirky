import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubWorkItemDetails } from '../../../src/shared/github/work-item-types'
import type { RpcClient } from '../transport/rpc-client'

const env = vi.hoisted(() => ({
  runCalls: [] as { method: string; params: unknown }[],
  reply: null as unknown,
  fail: false
}))

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Text: 'Text',
  View: 'View',
  StyleSheet: { create: (styles: unknown) => styles }
}))
vi.mock('../components/ActionSheetModal', () => ({
  ActionSheetModal: ({
    title,
    message,
    children
  }: {
    title?: string
    message?: string
    children?: ReactNode
  }) =>
    createElement(
      'View',
      null,
      createElement('Text', null, title ?? ''),
      message ? createElement('Text', null, message) : null,
      children
    )
}))
vi.mock('../transport/rpc-operation', () => ({
  defineRpcOperation: (definition: unknown) => definition,
  runRpcOperation: async (_client: unknown, operation: { method: string }, params: unknown) => {
    env.runCalls.push({ method: operation.method, params })
    if (env.fail) {
      throw new Error('host refused')
    }
    return env.reply
  }
}))

import { MobileNativeChatChipDetail } from './MobileNativeChatChipDetail'

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  env.runCalls.length = 0
  env.reply = null
  env.fail = false
})

const client = { id: 'client' } as unknown as RpcClient

function texts(): string[] {
  if (!renderer) {
    return []
  }
  const found: string[] = []
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      found.push(node)
      return
    }
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if (node && typeof node === 'object' && 'children' in node) {
      walk((node as { children: unknown }).children)
    }
  }
  walk(renderer.toJSON())
  return found
}

async function mountIssue(worktreeId: string) {
  await act(async () => {
    renderer = create(
      createElement(MobileNativeChatChipDetail, {
        detail: { kind: 'issue', id: 'QRK-695' },
        client,
        worktreeId,
        onClose: () => {}
      })
    )
  })
}

describe('MobileNativeChatChipDetail', () => {
  it('reads the exact issue by verified id in the workspace context', async () => {
    env.reply = {
      issue: {
        id: 'QRK-695',
        title: 'Phone has no openers',
        description: 'open them',
        status: 'todo',
        priority: 'medium',
        kind: 'bug',
        labels: [{ name: 'mobile' }],
        location: { path: 'mobile/src/a.ts', line: 12 }
      }
    }
    await mountIssue('repo::/wt')
    expect(env.runCalls).toEqual([
      {
        method: 'issues.get',
        params: { id: 'QRK-695', target: { workspace: 'worktree:repo::/wt' } }
      }
    ])
    expect(texts()).toContain('Phone has no openers')
    expect(texts().join(' ')).toContain('todo')
    expect(texts().join(' ')).toContain('mobile/src/a.ts:12')
  })

  it('keeps an already-scoped worktree key as the workspace', async () => {
    env.reply = { issue: { id: 'QRK-695', title: 'x' } }
    await mountIssue('worktree:repo::/wt')
    expect(env.runCalls[0]?.params).toEqual({
      id: 'QRK-695',
      target: { workspace: 'worktree:repo::/wt' }
    })
  })

  it('shows no issue when the host answers for a different id', async () => {
    env.reply = { issue: { id: 'QRK-1', title: 'Some other issue' } }
    await mountIssue('repo::/wt')
    expect(texts()).not.toContain('Some other issue')
    expect(texts().join(' ')).toContain('could not show QRK-695')
  })

  it('shows an unavailable note when the host has no issues.get', async () => {
    env.fail = true
    await mountIssue('folder:project')
    expect(texts().join(' ')).toContain('could not show QRK-695')
  })

  it('renders the verified PR item itself, not a branch lookup', async () => {
    const item: GitHubWorkItemDetails = {
      item: {
        id: 'pr-42',
        type: 'pr',
        number: 42,
        title: 'Explicit PR by number',
        state: 'open',
        url: 'https://example.invalid/pr/42',
        labels: ['api'],
        updatedAt: '2026-01-01T00:00:00.000Z',
        author: 'octocat',
        branchName: 'feat/x',
        baseRefName: 'main'
      },
      body: 'the body',
      comments: []
    }
    await act(async () => {
      renderer = create(
        createElement(MobileNativeChatChipDetail, {
          detail: { kind: 'pr', number: 42, item },
          client,
          worktreeId: 'worktree:wt',
          onClose: () => {}
        })
      )
    })
    expect(env.runCalls).toEqual([])
    expect(texts()).toContain('PR #42')
    expect(texts()).toContain('Explicit PR by number')
    expect(texts().join(' ')).toContain('feat/x → main')
    expect(texts()).toContain('the body')
  })
})

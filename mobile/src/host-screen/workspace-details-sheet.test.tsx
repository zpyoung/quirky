import { createElement } from 'react'
import { act, type ReactTestInstance } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../components/TaskProviderLogo', () => ({ TaskProviderLogo: 'TaskProviderLogo' }))
vi.mock('../components/MobileSwitch', () => ({ MobileSwitch: 'MobileSwitch' }))

import { mountTree } from '../test-support/mounted-react'
import type { Worktree } from '../worktree/workspace-list-types'
import { WorkspaceDetailsSheet } from './workspace-details-sheet'

function render(overrides: Partial<Worktree>) {
  const onOpenLink = vi.fn()
  const row: Worktree = {
    worktreeId: 'repo::/src/app',
    repoId: 'repo',
    repo: 'quirky',
    branch: 'refs/heads/feat/x',
    displayName: 'jira-sync',
    path: '/src/app',
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    ...overrides
  }
  const { root } = mountTree(createElement(WorkspaceDetailsSheet, { row, onOpenLink }))
  return { root, onOpenLink }
}

function texts(node: ReactTestInstance): string[] {
  return node
    .findAll((child) => String(child.type) === 'Text')
    .map((child) =>
      child.children
        .map((part) => (typeof part === 'string' ? part : texts(part).join('')))
        .join('')
    )
}

function pressable(root: ReactTestInstance, label: string): ReactTestInstance {
  return root.find(
    (node) => String(node.type) === 'Pressable' && node.props.accessibilityLabel === label
  )
}

const hasDetails = (root: ReactTestInstance) =>
  root.findAll((node) => node.props.testID === 'workspace-details').length > 0

describe('the long-press details sheet', () => {
  it('heads with the workspace and its short branch, and no group when nothing is linked', () => {
    const { root } = render({})
    expect(texts(root)).toEqual(['jira-sync', 'feat/x'])
    expect(hasDetails(root)).toBe(false)
  })

  it("shows the branch PR as the row's badge does, with the title, checks and link the host sent", () => {
    const { root, onOpenLink } = render({
      linkedPR: {
        number: 12,
        state: 'open',
        title: 'Search keyboard',
        url: 'https://github.com/o/r/pull/12',
        checksStatus: 'success'
      }
    })

    expect(texts(root).slice(2)).toEqual(['Search keyboard', 'PR #12 · Open · Checks: Passing'])
    act(() => pressable(root, 'Open PR #12, Search keyboard').props.onPress())
    expect(onOpenLink).toHaveBeenCalledWith('https://github.com/o/r/pull/12')
  })

  it("shows an older host's PR by number and state, with nothing to open", () => {
    const { root } = render({ linkedPR: { number: 12, state: 'merged' } })
    expect(texts(root).slice(2)).toEqual(['PR #12', 'Merged'])
    expect(root.findAll((node) => node.props.accessibilityRole === 'link')).toEqual([])
    expect(root.find((node) => String(node.type) === 'GitMerge')).toBeTruthy()
  })

  it('shows a tracker reference by its key, and notes as plain text after the links', () => {
    const { root } = render({
      linkedLinearIssue: 'ENG-7',
      comment: 'Check iPad layout'
    })
    expect(texts(root).slice(2)).toEqual(['ENG-7', 'Linear', 'Check iPad layout'])
    expect(root.find((node) => String(node.type) === 'TaskProviderLogo').props.provider).toBe(
      'linear'
    )
  })

  it('lists its own tags apart from the ones its project or group passes down', () => {
    const { root } = render({ tags: ['Backend', 'Urgent'], inheritedTags: ['Team'] })
    expect(texts(root).slice(2)).toEqual(['Backend, Urgent', 'Inherited: Team'])
    expect(texts(render({ tags: [], inheritedTags: ['Team'] }).root).slice(2)).toEqual([
      'Inherited: Team'
    ])
  })

  it('says which automation made the workspace, or just that one did on an older host', () => {
    expect(
      texts(render({ automationCreated: true, automationName: 'Nightly dependency bump' }).root)
    ).toEqual(['jira-sync', 'feat/x', 'Created by automation \u201cNightly dependency bump\u201d'])
    expect(texts(render({ automationCreated: true }).root)[2]).toBe('Created by automation')
    expect(texts(render({ cliCreated: true }).root)[2]).toBe('Created from Quirky CLI')
  })
})

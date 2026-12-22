import { createElement } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTreeAsync } from '../../test-support/mounted-react'
import type { PRComment } from '../../../../src/shared/github/comment-types'
import type { GitHubWorkItemDetails } from '../../../../src/shared/github/work-item-types'
import { PRCommentsSection } from './PRCommentsSection'

vi.mock('../../session/pr-comment-actions', () => ({
  canAddRootComment: () => false
}))

vi.mock('../../session/mobile-pr-sidebar-state', () => ({
  isPrSidebarDetailsPlaceholder: () => false
}))

vi.mock('./PRSection', () => ({ PRSection: 'PRSection' }))
vi.mock('./CommentMarkdown', () => ({ CommentMarkdown: 'CommentMarkdown' }))
vi.mock('./PRCommentCard', () => ({ PRCommentCard: 'PRCommentCard' }))
vi.mock('./PRCommentComposer', () => ({ PRCommentComposer: 'PRCommentComposer' }))
vi.mock('./pr-comments-styles', () => ({ prCommentsStyles: {} }))
vi.mock('./mobile-pr-sidebar-styles', () => ({ mobilePrSidebarStyles: {} }))
vi.mock('../../theme/mobile-theme', () => ({ colors: { textSecondary: '#999' } }))
vi.mock('../../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))

function comment(id: number): PRComment {
  return {
    id,
    author: 'octocat',
    authorAvatarUrl: '',
    body: '',
    createdAt: '',
    url: ''
  }
}

function detailsWithComments(count: number): GitHubWorkItemDetails {
  return {
    item: { id: 'pr:1', type: 'pr' },
    body: '',
    comments: Array.from({ length: count }, (_, index) => comment(index + 1))
  } as GitHubWorkItemDetails
}

const ofType = (renderer: ReactTestRenderer, type: string) =>
  renderer.root.findAll((node) => String(node.type) === type)

const commentCards = (renderer: ReactTestRenderer) => ofType(renderer, 'PRCommentCard')

const audienceTabs = (renderer: ReactTestRenderer) =>
  ofType(renderer, 'Pressable').filter((node) => node.props.accessibilityState !== undefined)

function showMoreButton(renderer: ReactTestRenderer) {
  const button = ofType(renderer, 'Pressable').find(
    (node) => node.props.accessibilityState === undefined
  )
  if (!button) {
    throw new Error('Show more button not found')
  }
  return button
}

async function press(node: ReactTestInstance | undefined): Promise<void> {
  await act(async () => {
    node!.props.onPress()
  })
}

describe('PRCommentsSection', () => {
  it('resets pagination only when the user chooses a different audience filter', async () => {
    const renderer = await mountTreeAsync(
      createElement(PRCommentsSection, {
        details: detailsWithComments(25),
        prState: 'open'
      })
    )
    expect(commentCards(renderer)).toHaveLength(12)

    await press(showMoreButton(renderer))
    expect(commentCards(renderer)).toHaveLength(24)

    // The second tab is Humans; moving from All to Humans resets the page limit.
    await press(audienceTabs(renderer)[1])
    expect(commentCards(renderer)).toHaveLength(12)

    await press(showMoreButton(renderer))
    expect(commentCards(renderer)).toHaveLength(24)

    // Retapping the active tab used to leave the page size alone; retain that behavior.
    await press(audienceTabs(renderer)[1])
    expect(commentCards(renderer)).toHaveLength(24)
  })
})

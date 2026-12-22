import { createElement } from 'react'
import type { ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../../test-support/mounted-react'
import type { PRComment } from '../../../../src/shared/github/comment-types'

// The page's `img-src` policy refuses provider avatar URLs, so web renders the empty circle.
const PLATFORM = { OS: 'ios' }

vi.mock('react-native', async () =>
  (await import('../../test-support/native-module-stubs')).reactNativeStub({ Platform: PLATFORM })
)
vi.mock('../../platform/external-link', () => ({ openExternalLink: () => undefined }))
vi.mock('../ConfirmModal', () => ({ ConfirmModal: () => null }))
vi.mock('./CommentMarkdown', () => ({ CommentMarkdown: () => null }))
vi.mock('./PRCommentComposer', () => ({ PRCommentComposer: () => null }))
vi.mock('./PRCommentDiffAnchor', () => ({ PRCommentDiffAnchor: () => null }))

const { PRCommentCard } = await import('./PRCommentCard')

const AVATAR_URL = 'https://avatars.githubusercontent.com/u/1?v=4'
const COMMENT: PRComment = {
  id: 1,
  author: 'octocat',
  authorAvatarUrl: AVATAR_URL,
  body: 'looks good',
  createdAt: new Date('2026-01-01T00:00:00Z').toISOString(),
  url: '',
  isResolved: false
}

const renderCard = (): ReactTestRenderer =>
  mountTree(createElement(PRCommentCard, { comment: COMMENT, now: Date.now() }))

const imagesIn = (tree: ReactTestRenderer): unknown[] =>
  tree.root.findAll((node) => String(node.type) === 'Image')

describe('the PR comment avatar', () => {
  it('renders the provider image on a phone', () => {
    PLATFORM.OS = 'ios'
    const tree = renderCard()
    const images = imagesIn(tree)
    expect(images).toHaveLength(1)
    // The precondition for the case below: without this, a card that stopped rendering an avatar
    // on every platform would read as the web skip working.
    expect(JSON.stringify(tree.toJSON())).toContain(AVATAR_URL)
  })

  it('renders the empty circle instead, inside the page', () => {
    PLATFORM.OS = 'web'
    const tree = renderCard()
    expect(imagesIn(tree)).toEqual([])
    // Not merely absent: the URL is nowhere in the tree, so nothing else picked it up as a style
    // or a background the browser would still fetch.
    expect(JSON.stringify(tree.toJSON())).not.toContain(AVATAR_URL)
    // And the card still painted, so the skip is a fallback rather than a card that failed.
    expect(JSON.stringify(tree.toJSON())).toContain('octocat')
  })
})

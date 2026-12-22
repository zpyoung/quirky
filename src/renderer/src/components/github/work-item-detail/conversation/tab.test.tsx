// @vitest-environment happy-dom

import type React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PRComment } from '../../../../../../shared/github/comment-types'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-item-types'
import type { GitHubWorkItemProjectOrigin } from '@/components/github/github-work-item-identity'

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: object) => unknown) => selector({})
}))
vi.mock('@/hooks/useIssueMetadata', () => ({ useRepoAssignees: () => ({ data: [] }) }))
vi.mock('@/lib/github-source-runtime-context', () => ({
  canUseGitHubRepoContext: () => true,
  getGitHubRepoRoutingTarget: () => ({ kind: 'local' })
}))
vi.mock('@/lib/pr-bot-author-overrides', () => ({
  usePRBotAuthorOverrides: () => new Set<string>()
}))
vi.mock('@/components/github/github-work-item-edit-mutations', () => ({
  runWorkItemBodyUpdate: vi.fn()
}))
vi.mock('@/components/github/github-work-item-comment-mutations', () => ({
  addIssueCommentForRepo: vi.fn()
}))
vi.mock('./reply', () => ({ postConversationReply: vi.fn() }))
vi.mock('../details-cache', () => ({ patchCachedWorkItemBody: vi.fn() }))
vi.mock('../file-content', () => ({ loadPRFileContents: vi.fn() }))
vi.mock('@/components/sidebar/CommentMarkdown', () => ({ default: () => null }))
vi.mock('@/components/github/CommentCodeContext', () => ({ CommentCodeContext: () => null }))
vi.mock('@/components/github/CommentReactions', () => ({ CommentReactions: () => null }))
vi.mock('@/components/github/github-user-avatar', () => ({ GitHubUserAvatar: () => null }))
vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => children,
  TooltipContent: () => null
}))
vi.mock('@/components/github/GitHubMarkdownComposer', () => ({
  GitHubMarkdownComposer: ({ placeholder }: { placeholder: string }) => (
    <div data-testid="rich-editor" data-placeholder={placeholder} />
  )
}))
vi.mock('../mentions/textarea', () => ({
  MentionTextarea: ({ placeholder }: { placeholder: string }) => (
    <div data-testid="mention-editor" data-placeholder={placeholder} />
  )
}))

import { ConversationTab } from './tab'

afterEach(cleanup)

const item: GitHubWorkItem = {
  id: 'pr:7',
  repoId: 'repo-1',
  type: 'pr',
  number: 7,
  title: 'Merge surfaces',
  state: 'open',
  url: 'https://github.com/acme/widgets/pull/7',
  labels: [],
  updatedAt: '2026-12-21T00:00:00Z',
  author: 'octo'
}
const comment: PRComment = {
  id: 1,
  author: 'octo',
  authorAvatarUrl: '',
  body: 'Looks good',
  createdAt: '2026-12-21T00:00:00Z',
  url: ''
}
const projectOrigin: GitHubWorkItemProjectOrigin = {
  owner: 'acme',
  repo: 'widgets',
  number: 7,
  type: 'pr',
  projectId: 'project',
  projectItemId: 'row-7',
  cacheKey: 'project-cache'
}

function openEveryEditor(origin: GitHubWorkItemProjectOrigin | undefined): void {
  render(
    <ConversationTab
      item={item}
      repoPath="/repo"
      repoId="repo-1"
      projectOrigin={origin}
      details={{ item, body: 'Body', comments: [comment] }}
      detailsCacheKey={null}
      loading={false}
      detailsLoaded
      onCommentAdded={vi.fn()}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Edit description' }))
  fireEvent.click(screen.getByRole('button', { name: 'Reply to comment' }))
}

it('edits the description, replies and comments in the rich editor from a Project view', () => {
  openEveryEditor(projectOrigin)
  expect(screen.getAllByTestId('rich-editor')).toHaveLength(3)
  expect(screen.queryByTestId('mention-editor')).toBeNull()
})

it('keeps mention fields for a pull request opened from Tasks', () => {
  openEveryEditor(undefined)
  expect(screen.getAllByTestId('mention-editor')).toHaveLength(3)
  expect(screen.queryByTestId('rich-editor')).toBeNull()
})

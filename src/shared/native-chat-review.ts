import type { AgentJournalPlainStatusItem } from './agent-session-journal-types'
import { parseGitHubIssueOrPRLink, type RepoSlug } from './github/links'
import { parseGitLabIssueOrMRLink } from './new-workspace/gitlab-links'

export const AGENT_SESSION_REVIEW_CARDS_CAPABILITY = 'agent-session.review-cards.v1' as const

const OPENED = 'review-opened'
const PASSED = 'review-checks-passed'
const FAILED = 'review-checks-failed'
const CANCELLED = 'review-checks-cancelled'

type ReviewPresentation = typeof OPENED | typeof PASSED | typeof FAILED | typeof CANCELLED
export type ChatReviewVerdict = 'passed' | 'failed' | 'cancelled'
export type ChatReviewLink =
  | { provider: 'github'; number: number; slug: RepoSlug; url: string }
  | { provider: 'gitlab'; number: number; url: string }
export type ChatReviewNotice =
  | { kind: 'opened'; review: ChatReviewLink; title?: string }
  | {
      kind: 'checks'
      review: Extract<ChatReviewLink, { provider: 'github' }>
      head: string
      verdict: ChatReviewVerdict
    }

export function chatReviewLink(raw: string): ChatReviewLink | null {
  if (raw.length > 2048) {
    return null
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    return null
  }
  url.search = ''
  url.hash = ''
  const github = parseGitHubIssueOrPRLink(url.href)
  if (github?.type === 'pr' && Number.isSafeInteger(github.number)) {
    const { number, slug } = github
    url.pathname = `/${slug.owner}/${slug.repo}/pull/${number}`
    return { provider: 'github', number, slug, url: url.href }
  }
  const gitlab = parseGitLabIssueOrMRLink(url.href)
  if (gitlab?.type === 'mr' && Number.isSafeInteger(gitlab.number)) {
    url.pathname = `/${gitlab.slug.path}/-/merge_requests/${gitlab.number}`
    return { provider: 'gitlab', number: gitlab.number, url: url.href }
  }
  return null
}

export function isChatReviewPresentation(value: string | undefined): value is ReviewPresentation {
  return value === OPENED || value === PASSED || value === FAILED || value === CANCELLED
}

const CHECK_PRESENTATION: Record<ChatReviewVerdict, ReviewPresentation> = {
  passed: PASSED,
  failed: FAILED,
  cancelled: CANCELLED
}

// Status rows carry a canonical link followed by a single line of card-specific detail.
export function chatReviewNoticeBody(notice: ChatReviewNotice): AgentJournalPlainStatusItem {
  const detail =
    notice.kind === 'opened'
      ? notice.title?.slice(0, 300).replace(/\s+/gu, ' ').trim()
      : notice.head
  return {
    kind: 'status',
    presentation: notice.kind === 'opened' ? OPENED : CHECK_PRESENTATION[notice.verdict],
    text: detail ? `${notice.review.url}\n${detail}` : notice.review.url
  }
}

export function readChatReviewNotice(row: {
  presentation?: string
  text: string
}): ChatReviewNotice | null {
  const { presentation } = row
  if (!isChatReviewPresentation(presentation)) {
    return null
  }
  const [url, detail] = row.text.split('\n', 2)
  const review = chatReviewLink(url)
  if (!review) {
    return null
  }
  if (presentation === OPENED) {
    return { kind: 'opened', review, ...(detail ? { title: detail } : {}) }
  }
  return review.provider === 'github' && detail && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(detail)
    ? {
        kind: 'checks',
        review,
        head: detail,
        verdict:
          presentation === PASSED ? 'passed' : presentation === FAILED ? 'failed' : 'cancelled'
      }
    : null
}

export function chatReviewNoticeUrl(notice: ChatReviewNotice): string {
  return notice.kind === 'opened'
    ? notice.review.url
    : `${notice.review.url}/commits/${notice.head}`
}

import { describe, expect, it } from 'vitest'
import {
  commentBody,
  matchesPullRequest,
  reviewArtifactKind,
  serializeReviewData,
  stickyComment,
  supersedes,
  validateReview
} from './publish.mjs'

const base = 'a'.repeat(40)
const head = 'b'.repeat(40)
const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgD/2Q=='
const shots = { light: jpeg, dark: jpeg }
const story = {
  id: 'ui-button--primary',
  title: 'UI/Button',
  name: 'Primary',
  status: 'new',
  before: null,
  after: shots
}
const review = { base, head, stories: [story] }
const storySummary = {
  id: 'ui-button--primary',
  title: 'UI/Button',
  name: 'Primary',
  status: 'new'
}
const summary = { format: 'summary-v1', base, head, stories: [storySummary] }

describe('review data boundary', () => {
  it('accepts the expected head with a missing baseline image', () => {
    expect(validateReview(review, head)).toEqual(review)
  })

  it('preserves screenshots when the full review fits', () => {
    expect(JSON.parse(serializeReviewData(review))).toEqual(review)
  })

  it('omits oversized screenshots while preserving story identities and statuses', () => {
    const largeShot = jpeg.replace('4AAQ', 'AAAA'.repeat(1024 * 1024))
    const data = JSON.parse(
      serializeReviewData({
        ...review,
        stories: [
          { ...story, after: { light: largeShot, dark: largeShot } },
          {
            ...story,
            id: 'ui-button--old',
            name: 'Old',
            status: 'removed',
            before: shots,
            after: null
          }
        ]
      })
    )
    expect(validateReview(data, head)).toEqual({
      ...summary,
      stories: [
        storySummary,
        { ...storySummary, id: 'ui-button--old', name: 'Old', status: 'removed' }
      ]
    })
  })

  it.each([
    { ...summary, head: base },
    { ...summary, format: 'summary-v2' },
    { base, head, stories: [storySummary] },
    { ...summary, bundleUrl: 'https://example.test' },
    { ...summary, stories: [storySummary, storySummary] },
    {
      ...summary,
      stories: Array.from({ length: 10_001 }, (_, index) => ({
        ...storySummary,
        id: `ui-button--case-${index}`
      }))
    },
    { ...summary, stories: [{ ...storySummary, id: 'ui/button' }] },
    { ...summary, stories: [{ ...storySummary, status: 'unknown' }] },
    { ...summary, stories: [{ ...storySummary, title: 'x'.repeat(121) }] },
    { ...summary, stories: [{ ...storySummary, after: shots }] }
  ])('rejects invalid summary metadata', (data) => {
    expect(() => validateReview(data, head)).toThrow('Invalid Storybook review data')
  })

  it.each([
    { ...review, head: base },
    { ...review, pr: 42 },
    { ...review, stories: [story, story] },
    { ...review, stories: [{ ...story, id: 'x" onclick="alert(1)' }] },
    { ...review, stories: [{ ...story, after: null }] },
    { ...review, stories: [{ ...story, status: 'removed' }] },
    {
      ...review,
      stories: [{ ...story, after: { ...shots, light: 'data:image/svg+xml;base64,PHN2Zz4=' } }]
    },
    {
      ...review,
      stories: [{ ...story, after: { ...shots, dark: 'data:image/jpeg;base64,PHN2Zz4=' } }]
    },
    { ...review, stories: [{ ...story, after: { ...shots, light: `${jpeg}\n` } }] }
  ])('rejects mislabeled, unsafe or out-of-schema review data', (data) => {
    expect(() => validateReview(data, head)).toThrow('Invalid Storybook review data')
  })
})

describe('pull request targeting', () => {
  const run = {
    head_repository: { id: 20 },
    head_branch: 'topic',
    head_sha: head,
    display_title: 'Storybook review into main',
    pull_requests: [{ number: 42, base: { ref: 'main' } }]
  }
  const pr = {
    number: 42,
    state: 'open',
    base: { repo: { id: 10 }, ref: 'main' },
    head: { repo: { id: 20 }, ref: 'topic', sha: head }
  }

  it('requires the exact repository, branch and head on an open pull request', () => {
    expect(matchesPullRequest(pr, run, 10)).toBe(true)
    expect(matchesPullRequest(pr, run, 11)).toBe(false)
    expect(matchesPullRequest({ ...pr, state: 'closed' }, run, 10)).toBe(false)
    expect(matchesPullRequest({ ...pr, draft: true }, run, 10)).toBe(false)
    expect(matchesPullRequest({ ...pr, head: { ...pr.head, repo: { id: 21 } } }, run, 10)).toBe(
      false
    )
    expect(matchesPullRequest(pr, { ...run, head_branch: 'other' }, 10)).toBe(false)
    expect(matchesPullRequest(pr, { ...run, head_sha: base }, 10)).toBe(false)
  })

  it('rejects a retargeted PR even when the head is unchanged or the fork run has no linked PR', () => {
    const retargeted = { ...pr, base: { ...pr.base, ref: 'release' } }
    const fork = { ...run, pull_requests: [] }
    expect(matchesPullRequest(retargeted, run, 10)).toBe(false)
    expect(matchesPullRequest(pr, fork, 10)).toBe(true)
    expect(matchesPullRequest(retargeted, fork, 10)).toBe(false)
    expect(
      matchesPullRequest(retargeted, { ...run, display_title: 'Storybook review into release' }, 10)
    ).toBe(false)
  })

  it('does not publish or supersede a comparison on a title or body edit', () => {
    const edit = { ...run, id: 2, run_number: 16, display_title: 'Storybook metadata edit' }
    expect(matchesPullRequest(pr, edit, 10)).toBe(false)
    expect(supersedes(edit, { ...run, id: 1, run_number: 15 }, 42)).toBe(false)
  })

  it('blocks an older result when a rerun or newer run for the same PR is queued', () => {
    const original = { ...run, id: 1, run_attempt: 1, run_number: 15 }
    const newer = { ...original, id: 2, run_number: 16, status: 'queued' }
    expect(supersedes({ ...original, run_attempt: 2 }, original, 42)).toBe(true)
    expect(supersedes(newer, original, 42)).toBe(true)
    expect(supersedes({ ...newer, pull_requests: [{ number: 43 }] }, original, 42)).toBe(false)
    expect(supersedes({ ...newer, head_repository: { id: 21 } }, original, 42)).toBe(false)
    expect(supersedes({ ...newer, head_sha: base }, original, 42)).toBe(false)
    expect(supersedes(original, newer, 42)).toBe(false)
  })
})

describe('review artifacts', () => {
  it('pairs the data and preview from this attempt without reusing retained uploads', () => {
    const run = { run_attempt: 2, run_started_at: '2026-12-01T10:00:00Z' }
    const data = {
      id: 15,
      name: 'storybook-review-data-attempt-2',
      created_at: '2026-12-01T10:01:00Z'
    }
    const preview = { ...data, id: 16, name: 'storybook-preview-attempt-2' }
    expect(reviewArtifactKind(data, run)).toBe('storybook-review-data')
    expect(reviewArtifactKind(preview, run)).toBe('storybook-preview')
    expect(reviewArtifactKind({ ...preview, name: 'storybook-preview-attempt-1' }, run)).toBeNull()
    expect(reviewArtifactKind({ ...data, created_at: '2026-12-01T09:59:00Z' }, run)).toBeNull()
    expect(reviewArtifactKind({ ...preview, expired: true }, run)).toBeNull()
  })
})

describe('sticky review comment', () => {
  const marker = '<!-- storybook-pr-review -->'
  const bot = { login: 'github-actions[bot]', type: 'Bot' }
  const runUrl = 'https://github.com/owner/repo/actions/runs/1'
  const baseRef = 'feature/catalog'
  const bundleUrl = `${runUrl}/artifacts/2`

  it('matches only the Actions bot comment with the exact leading marker', () => {
    const sticky = { id: 4, body: `${marker}\nold review`, user: bot }
    const other = { login: 'other[bot]', type: 'Bot' }
    expect(
      stickyComment([
        { id: 1, body: marker, user: other },
        { id: 2, body: `quoted example\n${marker}`, user: bot },
        { id: 3, body: `${marker}not the review`, user: bot },
        sticky
      ])
    ).toEqual(sticky)
  })

  it('neutralizes markup, mentions and links while preserving counts and fallback instructions', () => {
    const body = commentBody({
      head,
      baseRef: 'topic/@review',
      runUrl,
      bundleUrl,
      review: {
        ...review,
        stories: [
          { ...story, title: '@everyone [bait](https://example.test) <img>', name: 'a\n#heading' },
          { ...story, status: 'related' }
        ]
      }
    })
    expect(body).toContain(marker)
    expect(body).toContain(`Commit \`${head.slice(0, 12)}\` into topic&#47;&#64;review`)
    expect(body).not.toMatch(/@everyone|\[bait\]|https:\/\/example|<img>|\n#heading/)
    expect(body).toContain('1 new')
    expect(body).toContain('1 related')
    expect(body).toContain(`[Full Storybook (ZIP)](${bundleUrl})`)
    expect(body).toContain('review.html')
    expect(body).toContain('affected.html')
  })

  it('lists compact review counts and names with the download but no inline links', () => {
    const compactReview = validateReview(
      {
        ...summary,
        stories: [
          { ...storySummary, name: '@everyone' },
          { ...storySummary, id: 'ui-button--secondary', status: 'related' }
        ]
      },
      head
    )
    const body = commentBody({ head, baseRef, runUrl, bundleUrl, review: compactReview })
    expect(body).toContain('1 changed · 2 affected (1 new, 0 modified, 1 related, 0 removed)')
    expect(body).toContain('- UI&#47;Button — &#64;everyone (new)')
    expect(body).toContain(`[Full Storybook (ZIP)](${bundleUrl})`)
    expect(body).not.toMatch(/\[Review changed stories\]|\[All affected\]|@everyone/)
  })

  it('labels both inline review links when they are available', () => {
    const pullUrl = 'https://github.com/owner/repo/pull/42'
    const changesUrl = `${pullUrl}/artifacts/3`
    const affectedUrl = `${pullUrl}/artifacts/4`
    const body = commentBody({ head, baseRef, runUrl, review, changesUrl, affectedUrl })
    expect(body).toContain(`[Review changed stories](${changesUrl})`)
    expect(body).toContain(`[All affected](${affectedUrl})`)
  })

  it('replaces an old report with a current status without reusing stale preview links', () => {
    const body = commentBody({ head, baseRef, runUrl, notice: 'No stories were affected.' })
    expect(body).toContain(head.slice(0, 12))
    expect(body).toContain('No stories were affected.')
    expect(body).not.toMatch(/\/artifacts\/|review\.html/)
  })
})

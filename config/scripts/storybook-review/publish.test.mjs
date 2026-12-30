import { describe, expect, it } from 'vitest'
import {
  alignmentOutcome,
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
  const title = `PR 42 | source ${base} | base main`
  const run = {
    name: 'PR Checks',
    path: '.github/workflows/pr.yml',
    head_repository: { id: 20 },
    head_branch: 'topic',
    head_sha: head,
    display_title: title,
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

  it.each([true, false])('accepts a dynamic workflow name (linked: %s)', (linked) => {
    const fork = { ...run, name: title, pull_requests: linked ? run.pull_requests : [] }
    expect(matchesPullRequest(pr, fork, 10)).toBe(true)
    expect(matchesPullRequest({ ...pr, number: 43 }, fork, 10)).toBe(false)
    expect(matchesPullRequest(pr, { ...fork, path: '.github/workflows/other.yml' }, 10)).toBe(false)
  })

  it.each(['Storybook retarget', title])('accepts the retarget workflow as %s', (name) => {
    const retarget = { ...run, name, path: '.github/workflows/storybook-retarget.yml' }
    expect(matchesPullRequest(pr, retarget, 10)).toBe(true)
    expect(matchesPullRequest(pr, { ...retarget, name: 'PR Checks' }, 10)).toBe(false)
  })

  it('rejects a retarget even without a linked PR or when the title disagrees with the link', () => {
    const retargeted = { ...pr, base: { ...pr.base, ref: 'release' } }
    expect(matchesPullRequest(retargeted, run, 10)).toBe(false)
    expect(matchesPullRequest(retargeted, { ...run, pull_requests: [] }, 10)).toBe(false)
    expect(
      matchesPullRequest(
        retargeted,
        { ...run, display_title: title.replace('main', 'release') },
        10
      )
    ).toBe(false)
  })

  it('does not publish or supersede a comparison on a title or body edit', () => {
    const edit = {
      ...run,
      id: 2,
      run_number: 16,
      name: 'PR metadata edit',
      display_title: 'PR metadata edit'
    }
    expect(matchesPullRequest(pr, edit, 10)).toBe(false)
    expect(supersedes(edit, { ...run, id: 1, run_number: 15 }, pr)).toBe(false)
  })

  it('rejects an old run title that does not record the target branch', () => {
    const legacyTitle = `PR 42 | source ${base}`
    expect(
      matchesPullRequest(pr, { ...run, name: legacyTitle, display_title: legacyTitle }, 10)
    ).toBe(false)
  })

  it('blocks an older result when a rerun or newer run for the same PR is queued', () => {
    const original = { ...run, id: 1, run_attempt: 1, run_number: 15 }
    const newer = { ...original, id: 2, run_number: 16, status: 'queued' }
    expect(supersedes({ ...original, run_attempt: 2 }, original, pr)).toBe(true)
    expect(supersedes(newer, original, pr)).toBe(true)
    const newerTarget = `PR 42 | source ${head} | base release`
    expect(
      supersedes(
        { ...newer, name: newerTarget, display_title: newerTarget, pull_requests: [] },
        original,
        pr
      )
    ).toBe(true)
    expect(
      supersedes(
        { ...newer, display_title: title.replace('42', '43'), pull_requests: [] },
        original,
        pr
      )
    ).toBe(false)
    expect(supersedes({ ...newer, pull_requests: [{ number: 43 }] }, original, pr)).toBe(false)
    expect(supersedes({ ...newer, head_repository: { id: 21 } }, original, pr)).toBe(false)
    expect(supersedes({ ...newer, head_sha: base }, original, pr)).toBe(false)
    expect(supersedes(original, newer, pr)).toBe(false)
  })

  it('supersedes runs across the PR and retarget workflows regardless of their run numbers', () => {
    const original = { ...run, id: 1, run_number: 15, created_at: '2026-12-01T10:00:00Z' }
    const retarget = {
      ...original,
      id: 2,
      path: '.github/workflows/storybook-retarget.yml',
      name: 'Storybook retarget',
      run_number: 1,
      created_at: '2026-12-01T10:01:00Z',
      display_title: title.replace('main', 'release'),
      pull_requests: []
    }
    const retargetedAgain = {
      ...original,
      id: 3,
      run_number: 16,
      created_at: '2026-12-01T10:02:00Z'
    }
    expect(supersedes(retarget, original, pr)).toBe(true)
    expect(supersedes(original, retarget, pr)).toBe(false)
    expect(supersedes(retargetedAgain, retarget, pr)).toBe(true)
  })

  it('prefers the live target when PR and retarget runs were created in the same second', () => {
    const original = { ...run, id: 1, created_at: '2026-12-01T10:00:00Z' }
    const retarget = {
      ...original,
      id: 2,
      path: '.github/workflows/storybook-retarget.yml',
      name: 'Storybook retarget',
      display_title: title.replace('main', 'release'),
      pull_requests: []
    }
    expect(supersedes(retarget, original, pr)).toBe(false)
    expect(supersedes(original, retarget, pr)).toBe(true)
    const liveRetarget = { ...pr, base: { ...pr.base, ref: 'release' } }
    expect(supersedes(retarget, original, liveRetarget)).toBe(true)
    expect(supersedes(original, retarget, liveRetarget)).toBe(false)
  })

  it('orders same-second runs targeting the same base strictly by run ID', () => {
    const original = { ...run, id: 1, created_at: '2026-12-01T10:00:00Z' }
    const retarget = {
      ...original,
      id: 2,
      path: '.github/workflows/storybook-retarget.yml',
      name: 'Storybook retarget'
    }
    expect(supersedes(retarget, original, pr)).toBe(true)
    expect(supersedes(original, retarget, pr)).toBe(false)
  })
})

describe('review evidence for this attempt', () => {
  const startedAt = '2026-01-02T12:00:00Z'
  const run = { run_attempt: 2, run_started_at: startedAt, conclusion: 'success' }
  const data = { id: 4, name: 'storybook-review-data-attempt-2', created_at: startedAt }
  const preview = { ...data, id: 5, name: 'storybook-preview-attempt-2' }

  it('pairs data and preview from this attempt without reusing retained uploads', () => {
    expect(reviewArtifactKind(data, run)).toBe('storybook-review-data')
    expect(reviewArtifactKind(preview, run)).toBe('storybook-preview')
    expect(reviewArtifactKind({ ...preview, name: 'storybook-preview-attempt-1' }, run)).toBeNull()
    expect(reviewArtifactKind({ ...data, created_at: '2026-01-02T11:59:59Z' }, run)).toBeNull()
    expect(reviewArtifactKind({ ...preview, expired: true }, run)).toBeNull()
    expect(reviewArtifactKind({ ...data, name: 'storybook-review-data' }, run)).toBeNull()
    expect(reviewArtifactKind({ ...data, name: 'typecheck-logs' }, run)).toBeNull()
  })

  const prPath = '.github/workflows/pr.yml'
  const retargetPath = '.github/workflows/storybook-retarget.yml'
  const classification = {
    name: 'detect changes and check repository guards',
    conclusion: 'success'
  }
  const skipped = { name: 'storybook-alignment', conclusion: 'skipped' }

  it('does not authorize deleting a sticky review after rerunning only a failed sibling', async () => {
    const sibling = { id: 3, name: 'Typecheck', conclusion: 'success' }
    const priorBundle = { ...preview, name: 'storybook-preview-attempt-1' }
    expect(reviewArtifactKind(priorBundle, run)).toBeNull()
    await expect(alignmentOutcome({ ...run, path: prPath }, [[sibling]])).resolves.toEqual({})
  })

  it.each([
    [
      [classification, { name: 'storybook-alignment / storybook-alignment', conclusion: 'skipped' }]
    ],
    [[skipped]],
    [[{ ...classification, conclusion: 'cancelled' }, skipped]],
    [[{ ...classification, conclusion: 'failure' }, skipped]],
    [[classification]]
  ])(
    'does not authorize deletion without a successful classifier and an explicit caller skip (%j)',
    async (jobs) => {
      await expect(alignmentOutcome({ ...run, path: prPath }, [jobs])).resolves.toEqual({})
    }
  )

  it('does not treat an alignment skip in a cancelled run as a scope decision', async () => {
    await expect(
      alignmentOutcome({ ...run, path: prPath, conclusion: 'cancelled' }, [
        [classification, skipped]
      ])
    ).resolves.toEqual({})
  })

  it.each([
    [prPath, classification],
    [retargetPath, { ...classification, name: 'Detect retargeted UI changes' }]
  ])('authorizes deletion for an explicit scope skip in %s', async (path, classifier) => {
    await expect(
      alignmentOutcome({ ...run, path, conclusion: 'failure' }, [[classifier], [skipped]])
    ).resolves.toEqual({ skipped: true })
  })

  it('attributes a failure only to the exact reusable alignment job', async () => {
    const name = 'storybook-alignment / storybook-alignment'
    const other = { id: 4, name: `another / ${name}`, conclusion: 'failure' }
    const alignment = { id: 5, name, conclusion: 'success' }
    const prRun = { ...run, path: prPath }
    await expect(alignmentOutcome(prRun, [[other, alignment]])).resolves.toEqual({})
    await expect(
      alignmentOutcome(prRun, [[other, { ...alignment, conclusion: 'skipped' }]])
    ).resolves.toEqual({})
    await expect(
      alignmentOutcome(prRun, [[other, { ...alignment, conclusion: 'failure' }]])
    ).resolves.toEqual({ failure: 5 })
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

  it('links the Actions summary and reports alignment failure alongside available review evidence', () => {
    const alignmentUrl = `${runUrl}/attempts/2#summary`
    const failureUrl = `${runUrl}/job/5`
    const body = commentBody({ head, baseRef, runUrl, review, bundleUrl, alignmentUrl, failureUrl })
    expect(body).toContain(`[Alignment summary](${alignmentUrl})`)
    expect(body).toContain(`[Storybook alignment failed](${failureUrl})`)
    expect(body).toContain(`[Full Storybook (ZIP)](${bundleUrl})`)
  })

  it('replaces an old report with a current status without reusing stale preview links', () => {
    const body = commentBody({ head, baseRef, runUrl, notice: 'No stories were affected.' })
    expect(body).toContain(head.slice(0, 12))
    expect(body).toContain('No stories were affected.')
    expect(body).not.toMatch(/\/artifacts\/|review\.html/)
  })
})

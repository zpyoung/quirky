import { describe, expect, it } from 'vitest'
import { hasVisibleReviewBody } from './review-body-visibility'

const metadataOnlyBody = `<!-- coderabbit-ai-generated:v1 -->

<!-- This is an auto-generated comment by CodeRabbit for review status -->

<!-- coderabbit-review-publication v1 publication=review-id attempt=attempt-id batch=1/1 -->`

describe('hasVisibleReviewBody', () => {
  it.each([null, undefined, '', ' \n\t ', metadataOnlyBody, '**<!-- metadata -->**'])(
    'hides %j',
    (body) => {
      expect(hasVisibleReviewBody(body)).toBe(false)
    }
  )

  it.each([
    `${metadataOnlyBody}\n\nFound an issue in the focus handler.`,
    '<details><summary>Review details</summary>Needs a fix.</details>',
    '![Review status](https://example.com/status.svg)',
    '```html\n<!-- example HTML comment -->\n```',
    '    <!-- Keep this comment in the template -->',
    '`<!-- inline example -->`'
  ])('keeps %j', (body) => {
    expect(hasVisibleReviewBody(body)).toBe(true)
  })
})

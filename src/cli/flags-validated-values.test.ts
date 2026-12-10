import { describe, expect, it } from 'vitest'
import { getOptionalImageFormatFlag, getOptionalMouseButtonFlag } from './flags'
import { getReviewTargetLinkFlags } from './handlers/worktree-review-link-flags'

const flagsOf = (entries: [string, string | boolean][]) => new Map(entries)

describe('validated CLI flag values', () => {
  it('accepts image formats case-insensitively and maps jpg to jpeg', () => {
    expect(getOptionalImageFormatFlag(flagsOf([['format', 'JPG']]), 'format')).toBe('jpeg')
    expect(getOptionalImageFormatFlag(flagsOf([['format', 'png']]), 'format')).toBe('png')
    expect(getOptionalImageFormatFlag(flagsOf([]), 'format')).toBeUndefined()
    expect(() => getOptionalImageFormatFlag(flagsOf([['format', 'gif']]), 'format')).toThrow(
      '--format must be png or jpeg'
    )
  })

  it('rejects a mouse button the browser would silently treat as left', () => {
    expect(getOptionalMouseButtonFlag(flagsOf([['button', 'Back']]), 'button')).toBe('back')
    expect(() => getOptionalMouseButtonFlag(flagsOf([['button', 'rigth']]), 'button')).toThrow(
      '--button must be one of'
    )
  })

  it.each(['-5', '1.5', '0', '1e3', '0x10', ' '])('rejects --issue %s', (value) => {
    expect(() => getReviewTargetLinkFlags(flagsOf([['issue', value]]))).toThrow()
  })

  it('keeps a positive --issue and an empty --issue as before', () => {
    expect(getReviewTargetLinkFlags(flagsOf([['issue', '42']])).linkedIssue).toBe(42)
    expect(getReviewTargetLinkFlags(flagsOf([['issue', '']])).linkedIssue).toBeUndefined()
    expect(
      getReviewTargetLinkFlags(flagsOf([['issue', 'null']]), { nullable: true }).linkedIssue
    ).toBeNull()
  })
})

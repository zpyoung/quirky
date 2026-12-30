import { describe, expect, it } from 'vitest'
import { countVisibleTagChips } from './fold-tag-chips'

const base = { gap: 4, overflowChipWidth: 24 }

describe('countVisibleTagChips', () => {
  it('shows every chip when they all fit and needs no +N', () => {
    expect(countVisibleTagChips({ ...base, chipWidths: [40, 50], availableWidth: 94 })).toBe(2)
  })

  it('folds the chips that do not fit whole and reserves room for +N', () => {
    // 40 + 4 + 24 = 68 fits; adding the 50px chip would not
    expect(countVisibleTagChips({ ...base, chipWidths: [40, 50, 60], availableWidth: 100 })).toBe(1)
  })

  it('requires the full width of the leading chip, gap, and +N', () => {
    expect(countVisibleTagChips({ ...base, chipWidths: [40, 50, 60], availableWidth: 68 })).toBe(1)
    expect(countVisibleTagChips({ ...base, chipWidths: [40, 50, 60], availableWidth: 67.75 })).toBe(
      0
    )
  })

  it('shows only +N at its exact width and nothing just below it', () => {
    expect(countVisibleTagChips({ ...base, chipWidths: [120], availableWidth: 24 })).toBe(0)
    expect(countVisibleTagChips({ ...base, chipWidths: [120], availableWidth: 23.75 })).toBeNull()
  })

  it('shows a short chip that fits even when +N is too wide', () => {
    expect(countVisibleTagChips({ ...base, chipWidths: [20], availableWidth: 20 })).toBe(1)
    expect(countVisibleTagChips({ ...base, chipWidths: [20], availableWidth: 19.75 })).toBeNull()
  })

  it('shows nothing when there are no chips', () => {
    expect(countVisibleTagChips({ ...base, chipWidths: [], availableWidth: 100 })).toBeNull()
  })
})

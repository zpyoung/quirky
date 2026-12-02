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

  it('gives up a fitting chip when +N would otherwise be pushed out', () => {
    expect(countVisibleTagChips({ ...base, chipWidths: [40, 50, 60], availableWidth: 98 })).toBe(1)
    expect(countVisibleTagChips({ ...base, chipWidths: [40, 50, 60], availableWidth: 67 })).toBe(0)
  })

  it('folds everything into +N when no chip fits whole', () => {
    expect(countVisibleTagChips({ ...base, chipWidths: [120], availableWidth: 60 })).toBe(0)
  })

  it('shows nothing before the row has been measured', () => {
    expect(countVisibleTagChips({ ...base, chipWidths: [], availableWidth: 100 })).toBe(0)
  })
})

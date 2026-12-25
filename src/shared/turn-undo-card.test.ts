import { describe, expect, it } from 'vitest'
import { readTurnChangesReview } from './turn-changes-review'
import { turnUndoRows } from './turn-undo-card'

const REVIEW = { commandRan: false, otherWriters: [], reverted: [] }

describe('the two lists of a turn’s card', () => {
  it('puts a file both changed in each, and one git ignores in Pi’s', () => {
    const modified = (path: string) => ({ path, status: 'modified' as const })
    const rows = turnUndoRows(
      ['pi.ts', 'both.ts', 'other.ts', 'unsure.ts'].map(modified),
      {
        files: [
          { path: 'pi.ts', state: 'proven' },
          { path: 'both.ts', state: 'undone', alsoChanged: true },
          { path: 'ignored.env', state: 'left-alone', reason: 'overlap' },
          { path: 'unsure.ts', state: 'unproven', reason: 'other-writer' }
        ]
      },
      new Set()
    )

    expect(rows.pi.map(({ file, isListed, state }) => [file.path, isListed, state])).toEqual([
      ['pi.ts', true, 'proven'],
      ['both.ts', true, 'undone'],
      ['ignored.env', false, 'left-alone']
    ])
    expect(rows.others.map(({ file, reason }) => [file.path, reason])).toEqual([
      ['both.ts', undefined],
      ['other.ts', undefined],
      ['unsure.ts', 'other-writer']
    ])
    expect(rows.isOpen).toBe(true)
  })

  it('has nothing left to offer once every file is undone or reverted', () => {
    const undo = {
      files: [
        { path: 'pi.ts', state: 'undone' as const },
        { path: 'both.ts', state: 'proven' as const }
      ]
    }
    expect(turnUndoRows([], undo, new Set()).isOpen).toBe(true)
    expect(turnUndoRows([], undo, new Set(['both.ts'])).isOpen).toBe(false)
  })
})

describe('a card from another version', () => {
  it('keeps the rest of the review when the undo part can’t be read', () => {
    expect(readTurnChangesReview({ ...REVIEW, undo: { files: 'none' } })).toEqual(REVIEW)
  })

  it('takes a state a newer host added as one that offers nothing', () => {
    const review = readTurnChangesReview({
      ...REVIEW,
      undo: { files: [{ path: 'a.ts', state: 'half-undone', reason: 'new-reason' }] }
    })
    expect(review?.undo?.files).toMatchObject([{ path: 'a.ts', state: 'unproven' }])
  })
})

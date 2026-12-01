import { describe, expect, it } from 'vitest'
import {
  readMobileBrainstormDraft,
  serializeMobileBrainstormDraft
} from './mobile-brainstorm-answers'

describe('brainstorm drafts shared with the desktop', () => {
  it('restores a desktop questions draft written as a partial answer', () => {
    const desktop = {
      kind: 'questions',
      answers: { columns: { selected: ['visible'] }, why: { text: 'speed', skipped: false } },
      comment: 'note',
      ignored: true
    }

    expect(readMobileBrainstormDraft(desktop, 'questions')).toEqual({
      questions: {
        columns: { selected: ['visible'], other: '', text: '', skipped: false },
        why: { selected: [], other: '', text: 'speed', skipped: false }
      },
      comment: 'note'
    })
  })

  it('ignores a draft saved for another step kind', () => {
    expect(readMobileBrainstormDraft({ kind: 'approaches', pick: 'a' }, 'questions')).toEqual({})
    expect(readMobileBrainstormDraft({ answers: {} }, 'questions')).toEqual({})
  })

  it('writes only the fields that are set, under the step kind', () => {
    expect(
      serializeMobileBrainstormDraft(
        {
          questions: {
            scope: { selected: ['small'], other: '', text: '', skipped: false },
            empty: { selected: [], other: '', text: '', skipped: false },
            skip: { selected: [], other: '', text: '', skipped: true }
          },
          comment: 'hi'
        },
        'questions'
      )
    ).toEqual({
      kind: 'questions',
      answers: { scope: { selected: ['small'] }, empty: {}, skip: { skipped: true } },
      comment: 'hi'
    })
    expect(serializeMobileBrainstormDraft({ pick: 'a' }, 'approaches')).toEqual({
      kind: 'approaches',
      pick: 'a'
    })
    expect(serializeMobileBrainstormDraft({ where: 'here' }, 'hand-off')).toEqual({
      kind: 'hand-off',
      where: 'here'
    })
    expect(serializeMobileBrainstormDraft({}, 'edit-card')).toBeNull()
  })

  it('keeps a verdict the desktop saved through a phone edit', () => {
    const restored = readMobileBrainstormDraft(
      { kind: 'spec-review', verdict: 'sign-off', comment: 'ok' },
      'spec-review'
    )

    expect(serializeMobileBrainstormDraft({ ...restored, comment: 'ok!' }, 'spec-review')).toEqual({
      kind: 'spec-review',
      verdict: 'sign-off',
      comment: 'ok!'
    })
    expect(
      readMobileBrainstormDraft({ kind: 'spec-review', verdict: 'looks-right' }, 'spec-review')
    ).toEqual({})
  })
})

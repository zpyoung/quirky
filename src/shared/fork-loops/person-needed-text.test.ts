import { describe, expect, it } from 'vitest'
import { personNeededIn, personNeededText, withPersonNeededText } from './person-needed-text'

const shown = (detail: string): string | null => personNeededIn(detail, personNeededText)

describe('what a person has to do before a rubric can be judged', () => {
  it.each([
    ['evidence_missing:diff:not_selected', /^The changes: a criterion needs/],
    ['evidence_missing:test-report:too_large', /^Output of the checks: .*too large/],
    ['evidence_missing:screenshot:not_a_picture', /isn't a PNG, JPEG or WebP picture/],
    ['evidence_missing:screenshot:unreadable', /^A screenshot: Quirky couldn't read/],
    ['evidence_missing:text:text_unavailable', /^A file: Quirky couldn't read/],
    ['evidence_missing:text:not_a_regular_file', /doesn't lead to an ordinary file/],
    ['evidence_missing:text:not_text', /isn't plain text/],
    ['evidence_missing:text:outside_workspace', /outside the workspace/],
    ['evidence_missing:text:worker_notes', /the loop's own notes/],
    ['assessors_disagree', /gave different answers/],
    ['assessor-missed-pictures', /didn't see every screenshot/]
  ])('says it for %s', (code, sentence) => {
    const text = shown(
      `0 of 1 required signals pass; missing a unavailable (person_needed:${code})`
    )
    expect(text).toMatch(sentence)
    expect(text).toMatch(/resume\.$/)
  })

  it("keeps a newer host's code, or one that was cut short, readable", () => {
    expect(shown('person_needed:evidence_missing:video:too_long')).toBe(
      "The rubric can't be judged until you settle this: evidence missing, video, too long. Then resume."
    )
    expect(shown('missing a unavailable (person_needed:evidence_missing:scr')).toContain(
      'evidence missing, scr.'
    )
  })

  it('says each thing once in a pause, and changes only the codes in a reason', () => {
    const code = 'person_needed:evidence_missing:text:too_large'
    const reason = `missing a unavailable (${code}); b failed (exit 1); c unavailable (${code})`
    expect(shown(reason)?.match(/too large/g)).toHaveLength(1)
    expect(withPersonNeededText(reason, () => 'Shorten it.')).toBe(
      'missing a unavailable (Shorten it.); b failed (exit 1); c unavailable (Shorten it.)'
    )
    expect(shown('b failed (exit 1)')).toBeNull()
  })
})

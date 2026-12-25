import { describe, expect, it } from 'vitest'
import {
  checkReasonText,
  loopReasonText,
  personNeededIn,
  refusalOf,
  withReasonText
} from './loop-reason-text'

const shown = (detail: string): string | null => personNeededIn(detail, loopReasonText)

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
    expect(withReasonText(reason, () => 'Shorten it.')).toBe(
      'missing a unavailable (Shorten it.); b failed (exit 1); c unavailable (Shorten it.)'
    )
    expect(shown('b failed (exit 1)')).toBeNull()
  })
})

describe('the codes a check, a judge and the budget store', () => {
  const nameOf = (id: string): string | null => (id === 'criterion-1' ? 'Greeting' : null)
  const worded = (text: string): string => withReasonText(text, loopReasonText, nameOf)

  it.each([
    ['mandatory_failed:criterion-1', 'Greeting failed.'],
    ['constraint_unknown:lint', "The constraint lint wasn't measured."],
    ['scored_below_minimum', 'Too few scored criteria passed.'],
    ['incumbent_not_verified', "The earlier version couldn't be judged against the rubric."],
    ['assessor-missed-pictures', /^An answer was dropped, .* every picture\.$/],
    ['required_evidence_not_cited:diff', "The evidence doesn't back up the judge's answer."],
    ['evidence_missing:text:not_found', /^A file: .* isn't there yet\.$/],
    [
      'evidence_missing:screenshot:too_large',
      "A screenshot: the judge couldn't use this evidence."
    ],
    ['rubric-unsupported:folder-diff', 'A folder workspace has no diff for a rubric to read.'],
    ['budget-refused: limit-reached', 'A limit of this loop is reached.'],
    ['the budget refused it: cap-cost', 'Cost cap reached']
  ])('words %s', (code, sentence) => {
    expect(worded(code)).toEqual(
      typeof sentence === 'string' ? sentence : expect.stringMatching(sentence)
    )
  })

  it("spells out a newer host's code, and one that was cut short", () => {
    expect(worded('style_too_close:criterion-1')).toBe('style too close, Greeting')
    expect(worded('scored_below_min')).toBe('scored below min')
    expect(worded('evidence_missing:text:needs_consent')).toBe(
      'evidence missing, text, needs consent'
    )
    expect(loopReasonText(refusalOf('moon-phase'))).toBe('moon phase')
  })

  it.each([
    'exit code 1',
    'src/parse_args.ts',
    'parse_args has no test (mandatory_failed is unused)',
    'the metric command failed (exit code 2)'
  ])('leaves what a command or a judge said alone: %s', (text) => {
    expect(worded(text)).toBe(text)
  })

  it('says nothing that the name of the check already says', () => {
    const said = (checkName: string): string | null =>
      checkReasonText('mandatory_failed:criterion-1', loopReasonText, { nameOf, checkName })
    expect(said('Greeting')).toBeNull()
    expect(said('Greeting, Signature')).toBe('Greeting failed.')
  })
})

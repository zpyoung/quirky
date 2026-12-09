import { describe, expect, it, vi } from 'vitest'
import type * as I18n from '@/i18n/i18n'
import { mapBufferLinesToHead, UNCOMMITTED_LINE } from './blame-line-mapping'
import { formatLineBlameSummary } from './git-blame-presentation'

vi.mock('@/i18n/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof I18n>()),
  getIntlLocale: () => 'en'
}))

describe('editor blame', () => {
  it('says last year when the rounded age reaches twelve months', () => {
    const now = Date.UTC(2026, 11, 9)
    expect(
      formatLineBlameSummary(
        {
          kind: 'commit',
          commit: {
            oid: 'a'.repeat(40),
            author: 'Ada',
            authorEmail: 'ada@example.com',
            authorTime: now - 360 * 86_400_000,
            summary: 'Initial commit'
          }
        },
        now
      )
    ).toBe('Ada, last year')
  })

  it('preserves attribution below insertions while omitting changed lines', () => {
    expect(mapBufferLinesToHead(['a', 'b', 'c'], ['new', 'a', 'b edited', 'c'])).toEqual(
      Int32Array.of(UNCOMMITTED_LINE, 0, UNCOMMITTED_LINE, 2)
    )
  })
})

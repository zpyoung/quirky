import { describe, expect, it } from 'vitest'
import { createGuestHistoryVisitCounter } from './client-hosted-guest-history'

type Report = [string | undefined, string]

function countVisits(reports: Report[]): boolean[] {
  const countsVisit = createGuestHistoryVisitCounter()
  return reports.map(([eventType, url]) => countsVisit(eventType, url))
}

describe('client-hosted guest history visits', () => {
  it('counts a load once and not the title reports that follow', () => {
    expect(
      countVisits([
        ['did-navigate', 'https://a.test/inbox'],
        ['page-title-updated', 'https://a.test/inbox'],
        ['did-stop-loading', 'https://a.test/inbox'],
        ['page-title-updated', 'https://a.test/inbox']
      ])
    ).toEqual([true, false, false, false])
  })

  it('counts an in-page route change but not a same-URL in-page report', () => {
    expect(
      countVisits([
        ['did-navigate', 'https://a.test/inbox'],
        ['did-navigate-in-page', 'https://a.test/inbox'],
        ['did-navigate-in-page', 'https://a.test/sent'],
        ['page-title-updated', 'https://a.test/sent']
      ])
    ).toEqual([true, false, true, false])
  })

  it('counts a reload of the same URL', () => {
    expect(
      countVisits([
        ['did-navigate', 'https://a.test/'],
        ['did-navigate', 'https://a.test/']
      ])
    ).toEqual([true, true])
  })
})

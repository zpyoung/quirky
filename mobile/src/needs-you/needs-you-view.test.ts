import { describe, expect, it } from 'vitest'
import type { InboxItem } from '../../../src/shared/avatar/avatar-types'
import { needsYouItemView } from '../../../src/shared/needs-you/needs-you-types'
import { buildNeedsYouView } from './needs-you-view'

const NOW = Date.UTC(2026, 11, 24, 12)
const HOUR = 60 * 60 * 1000

function report(id: string, title: string, occurredAt: number): InboxItem {
  return {
    id,
    kind: 'agent-finished',
    source: { kind: 'plugin-approval', id: `hold:${id}` },
    originalText: title,
    title,
    floor: null,
    blocked: false,
    informational: true,
    holdKey: `hold:${id}`,
    directNotice: null,
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'direct',
    batchId: null,
    settledBy: null,
    occurredAt,
    // after an app update every report is delivered in the same moment
    createdAt: NOW,
    updatedAt: NOW
  }
}

describe('buildNeedsYouView', () => {
  it('lists updates delivered together by when they were reported, newest first', () => {
    const items = [
      report('a', 'WRK3-3: Copy a week of the digest as Markdown', NOW - 20 * HOUR),
      report(
        'b',
        'WRK2-12: Search finds day notes and change notes, and says which matched',
        NOW - HOUR
      ),
      report('c', 'Days waiting for me', NOW - 9 * HOUR)
    ].map(needsYouItemView)

    const view = buildNeedsYouView(
      [
        {
          hostId: 'host-a',
          name: 'build-box',
          lastConnectedAt: null,
          olderAsks: [],
          feed: {
            connection: 'connected',
            support: 'ledger',
            appVersion: null,
            hasAskRegistry: false,
            hostLabel: null,
            loaded: true,
            items,
            settling: [],
            lastContactAt: null
          }
        }
      ],
      NOW
    )

    expect(view.updates.map((row) => row.item.title)).toEqual([
      'WRK2-12: Search finds day notes and change notes, and says which matched',
      'Days waiting for me',
      'WRK3-3: Copy a week of the digest as Markdown'
    ])
  })
})

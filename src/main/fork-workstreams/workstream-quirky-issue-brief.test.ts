import { describe, expect, it } from 'vitest'
import { IssuesError } from '../../shared/issues/issues-error'
import type { IssueDetail, IssueRecord } from '../../shared/issues/issue-types'
import { fetchQuirkyIssueBrief } from './workstream-quirky-issue-brief'

// only the fields the brief reads matter; the rest satisfy the record type
const ISSUE: IssueRecord = {
  uid: 'uid-12',
  id: 'QRK-12',
  projectKey: 'project:acme',
  number: 12,
  kind: 'bug',
  title: 'Fix reattach',
  description: 'Quarantine every swap path.',
  status: 'todo',
  cancelReason: null,
  priority: 'high',
  labels: [],
  location: { path: 'src/pty.ts', line: 40 },
  relations: [],
  linkedWork: [],
  filedBy: { kind: 'human' },
  workedBy: null,
  aliases: [],
  revision: 1,
  createdAt: 0,
  updatedAt: 0,
  lastTouchedAt: 0
}

function readerOf(result: () => Promise<IssueDetail>) {
  return { get: result }
}

describe('fetchQuirkyIssueBrief', () => {
  it('seeds the description and the kind, priority and location facts', async () => {
    const brief = await fetchQuirkyIssueBrief(
      readerOf(() => Promise.resolve({ issue: ISSUE, activity: [] })),
      ' QRK-12 '
    )

    expect(brief).toEqual({
      description: 'Quarantine every swap path.',
      facts: ['Kind: bug', 'Priority: high', 'Location: src/pty.ts:40']
    })
  })

  // create maps null to tracker_not_found, so a missing issue must not surface as a generic failure
  it('returns null when the issue store has no match', async () => {
    const missing = readerOf(() =>
      Promise.reject(new IssuesError('not_found', 'No issue matches QRK-99'))
    )

    await expect(fetchQuirkyIssueBrief(missing, 'QRK-99')).resolves.toBeNull()
  })

  it('rethrows when the issue store is unavailable', async () => {
    const unavailable = readerOf(() =>
      Promise.reject(new IssuesError('unavailable', 'Issues is unavailable'))
    )

    await expect(fetchQuirkyIssueBrief(unavailable, 'QRK-12')).rejects.toMatchObject({
      code: 'unavailable'
    })
  })
})

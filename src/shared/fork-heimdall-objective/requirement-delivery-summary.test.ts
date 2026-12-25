import { expect, it } from 'vitest'
import type { ObjectiveDetailRequirements } from './requirement-contract'
import { REQUIREMENT_FIXTURE_REVISION } from './requirement-contract-fixtures'
import { renderRequirementDeliverySummary } from './requirement-delivery-summary'
import { unverifiedRequirementEntry } from './requirement-verification'

const [csv, json] = REQUIREMENT_FIXTURE_REVISION.requirements

const DETAIL: ObjectiveDetailRequirements = {
  version: 1,
  mode: 'advisory',
  status: 'approved',
  approvedRevision: 1,
  planRevision: 1,
  sourceDigest: 'digest',
  sourceChanged: false,
  complete: true,
  uncoveredIds: [],
  outdatedIds: [],
  requirements: [csv, json].map(({ text, ...requirement }) => ({
    ...requirement,
    excerpt: text,
    coverage: 'planned',
    taskKeys: ['export']
  })),
  pending: null
}

it('tells a reviewer what was planned and what was proven, never one as the other', () => {
  const summary = renderRequirementDeliverySummary({
    ...DETAIL,
    verification: {
      version: 1,
      approvedRevision: 1,
      asOfMs: 1,
      requirements: [
        { ...unverifiedRequirementEntry(csv), verdict: 'met', recorded: 'met' },
        // proof of an older wording proves nothing about this one
        { ...unverifiedRequirementEntry(json), digest: 'older', verdict: 'met', recorded: 'met' }
      ]
    }
  })
  expect(summary).toContain('Planned: 2 of 2 required. Independently verified: 1 of 2 required.')
  expect(summary).toContain('writes a CSV file. [planned; met]')
  expect(summary).toContain('writes a JSON file. [planned; unverified]')

  expect(renderRequirementDeliverySummary(DETAIL)).toContain(
    'Independently verified: not available.'
  )
  expect(renderRequirementDeliverySummary(undefined)).toBeNull()
})

// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ObjectiveDetailRequirements } from '../../../shared/fork-heimdall-objective/requirement-contract'
import type { RequirementVerificationEntry } from '../../../shared/fork-heimdall-objective/requirement-verification'
import { ObjectiveRequirements } from './ObjectiveRequirements'

const SOURCE = {
  kind: 'brief',
  sourceId: 'objective-text',
  itemId: 'item-1',
  revision: null,
  range: null,
  digest: 'source-digest',
  itemDigest: 'item-digest'
} as const

const INCOMPLETE: ObjectiveDetailRequirements = {
  version: 1,
  mode: 'advisory',
  status: 'approved',
  approvedRevision: 2,
  planRevision: 1,
  sourceDigest: 'source-digest',
  sourceChanged: false,
  complete: false,
  uncoveredIds: ['R2'],
  outdatedIds: [],
  requirements: [
    {
      id: 'R1',
      kind: 'deliver',
      required: true,
      digest: 'digest-1',
      excerpt: 'Add an export command',
      verification: null,
      source: SOURCE,
      coverage: 'planned',
      taskKeys: ['export-command']
    },
    {
      id: 'R2',
      kind: 'preserve',
      required: true,
      digest: 'digest-2',
      excerpt: 'Keep the import format readable',
      verification: null,
      source: SOURCE,
      coverage: 'uncovered',
      taskKeys: []
    }
  ],
  pending: null
}

let container: HTMLDivElement
let root: Root

function render(requirements: ObjectiveDetailRequirements): string {
  act(() => root.render(<ObjectiveRequirements requirements={requirements} />))
  return container.textContent ?? ''
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('ObjectiveRequirements', () => {
  it('names the requirement no task is planned for', () => {
    const text = render({ ...INCOMPLETE, outdatedIds: ['R2'] })
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'No current task is planned for R2.'
    )
    expect(text).toContain('Approved revision 2 · plan revision 1')
  })

  it('counts current proof apart from planned tasks, and says when a pass lapsed', () => {
    const reviewed: Omit<
      RequirementVerificationEntry,
      'id' | 'digest' | 'verdict' | 'applicability' | 'reasons'
    > = {
      required: true,
      recorded: 'met',
      reason: 'Checked by hand',
      evidence: [],
      evidenceId: null,
      findingId: null,
      cause: null,
      inputDigest: null,
      verifiedAtMs: 1
    }
    const text = render({
      ...INCOMPLETE,
      verification: {
        version: 1,
        approvedRevision: 2,
        asOfMs: 1,
        requirements: [
          {
            ...reviewed,
            id: 'R1',
            digest: 'digest-1',
            verdict: 'unverified',
            applicability: 'stale',
            reasons: ['input_changed']
          },
          {
            ...reviewed,
            id: 'R2',
            digest: 'digest-2',
            verdict: 'met',
            applicability: 'applies',
            reasons: []
          }
        ]
      }
    })
    expect(text).toContain('1 of 2 planned · 1 of 2 verified')
    expect(text).toContain('A review said “Verified”, but it no longer covers the current files.')
    expect(render(INCOMPLETE)).toContain('1 of 2 planned · verification not available')
  })

  it('never presents an unsupported host as covered', () => {
    const text = render({
      ...INCOMPLETE,
      status: 'unsupported',
      unsupportedReason: 'contract-version',
      approvedRevision: null,
      planRevision: null,
      uncoveredIds: [],
      requirements: []
    })
    expect(text).toContain('coverage isn’t checked')
    expect(text).not.toContain('Planned')
  })
})

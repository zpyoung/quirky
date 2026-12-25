// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ObjectiveDetailRequirements } from '../../../shared/fork-heimdall-objective/requirement-contract'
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

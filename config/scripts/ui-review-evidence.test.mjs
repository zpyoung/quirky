import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { selectPrE2eSpecs } from './pr-e2e-source-routing.mjs'
import { GALLERY_SPEC, isUiSource, validatePlan } from './ui-review-plan.mjs'
import { collectProof, independentApproval, screenCases, verifyRun } from './ui-review-evidence.mjs'
import { prepareGroups } from './ui-review-packet.mjs'

const spec = 'tests/e2e/picker.spec.ts'
const source = 'src/renderer/src/components/ui/searchable-picker.tsx'
const surface = { prefix: 'picker', platform: 'desktop', spec, sources: [source], stable: true }
const plan = {
  kind: 'redesign',
  intent: 'Choose a repository by name',
  reference: source,
  referenceImage: 'sibling',
  referenceSpec: spec,
  reuse: ['Command'],
  interactions: 'Escape returns focus to the trigger',
  states: ['error'],
  remote: true,
  surfaces: [surface],
  mockup: 'docs/picker.svg'
}
const tracked = new Set([source, spec, plan.mockup])
const entry = { id: 'picker', runId: 123, sourceSha: 'a'.repeat(40), specs: [spec] }
const run = {
  id: 123,
  head_repository: { full_name: 'org/project' },
  path: '.github/workflows/e2e.yml',
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success'
}

function image(red) {
  const png = new PNG({ width: 1, height: 1 })
  png.data.set([red, 0, 0, 255])
  return PNG.sync.write(png)
}

const names = [
  'sibling',
  'picker-light-regular-populated',
  'picker-dark-regular-populated',
  'picker-light-narrow-populated',
  'picker-dark-narrow-populated',
  'picker-dark-narrow-long',
  'picker-dark-narrow-error'
]
function proof(selected = names, title = 'keyboard navigation under latency') {
  const data = image(10)
  return {
    tests: [{ spec, title }],
    images: new Map(selected.map((name) => [`${spec}:${name}`, { spec, name, data }]))
  }
}

describe('UI evidence scope', () => {
  it('routes shared controls and native palettes without selecting test fixtures', () => {
    expect(selectPrE2eSpecs([source])).toContain(GALLERY_SPEC)
    expect(selectPrE2eSpecs(['mobile/src/theme/mobile-theme.ts'])).toContain(GALLERY_SPEC)
    expect(isUiSource('src/renderer/src/components/ui/button.test.tsx')).toBe(false)
    expect(isUiSource('src/main/app.ts')).toBe(false)
    expect(validatePlan(plan, [source], tracked)).toEqual([spec, GALLERY_SPEC])
  })
  it('requires the mockup and coverage of every platform changed', () => {
    expect(() => validatePlan({ ...plan, mockup: undefined }, [source], tracked)).toThrow(/mockup/)
    expect(() => validatePlan(plan, [source, 'mobile/src/Picker.tsx'], tracked)).toThrow(
      /uncovered/
    )
  })
  it.each([
    { conclusion: 'failure' },
    { event: 'push' },
    { path: 'unrelated.yml' },
    { head_repository: { full_name: 'fork/project' } }
  ])('rejects unrelated or failed runs: %j', (override) => {
    expect(() => verifyRun(entry, { ...run, ...override }, 'org/project')).toThrow(/passing E2E/)
  })
  it('requires actual bytes attached by a passing test of the tested source', () => {
    const png = image(5)
    const digest = createHash('sha256').update(png).digest('hex')
    const receipt = {
      ...entry,
      tests: [{ spec, title: 'picker', screenshots: [{ name: 'picker', digest }] }]
    }
    const zip = {
      'ui-receipt.json': Buffer.from(JSON.stringify(receipt)),
      'test/appearance-screenshots/picker.png': png
    }
    expect(collectProof(entry, [zip]).images.get(`${spec}:picker`).data).toEqual(png)
    expect(() => collectProof({ ...entry, sourceSha: 'b'.repeat(40) }, [zip])).toThrow(/commit/)
    expect(() => collectProof({ ...entry, specs: [GALLERY_SPEC] }, [zip])).toThrow(/passing tests/)
    expect(() =>
      collectProof(entry, [{ ...zip, 'test/appearance-screenshots/picker.png': image(6) }])
    ).toThrow(/PNGs/)
  })
  it('does not let populated screenshots replace long/error or interaction cases', () => {
    for (const missing of names.slice(1)) {
      expect(() =>
        screenCases(proof(names.filter((name) => name !== missing)), plan, surface)
      ).toThrow(/missing/)
    }
    expect(() => screenCases(proof(names, 'keyboard'), plan, surface)).toThrow(/latency/)
    expect(() => screenCases(proof(names, 'latency'), plan, surface)).toThrow(/keyboard/)
  })
  it('rejects any undeclared pixel difference, stale expectations and missing pairs', () => {
    const persist = (shot, role) => `${role}:${shot.name}`
    const after = proof()
    const name = names[1]
    after.images.get(`${spec}:${name}`).data = image(11)
    expect(() => prepareGroups(plan, after, proof(), persist)).toThrow(
      /Unexpected changes: picker-light/
    )
    const approved = { ...plan, expectedChanges: [name] }
    expect(prepareGroups(approved, after, proof(), persist)[0].images).toEqual([
      'reference:sibling',
      `before:${name}`,
      `after:${name}`
    ])
    expect(() => prepareGroups(approved, proof(), proof(), persist)).toThrow(
      /Stale expectations: picker-light/
    )
    expect(() => prepareGroups(plan, after, proof(names.slice(2)), persist)).toThrow(
      /Missing before/
    )
  })
})

it('requires a complete, current review from someone other than the author', () => {
  const request = { head: 'head', author: 'writer', runId: 123 }
  const body = `UI review: 123\nconsistency: pass\nhierarchy: pass\ncraft: pass\nsimplicity: pass\ninteraction: pass\naccessibility: pass\nresilience: pass\ncopy: pass\nObserved: The focused item is distinct in both palettes.`
  const review = {
    user: { login: 'reader' },
    author_association: 'COLLABORATOR',
    state: 'APPROVED',
    commit_id: 'head',
    body
  }
  expect(independentApproval([review], request)).toBe(true)
  for (const change of [
    { user: { login: 'writer' } },
    { commit_id: 'old' },
    { author_association: 'NONE' },
    { body: body.replace('123', '12') },
    { body: body.replace('copy: pass', 'copy: blocking') }
  ]) {
    expect(independentApproval([{ ...review, ...change }], request)).toBe(false)
  }
  expect(independentApproval([review, { ...review, state: 'CHANGES_REQUESTED' }], request)).toBe(
    false
  )
})

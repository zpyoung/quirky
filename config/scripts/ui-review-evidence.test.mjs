import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { selectPrE2eSpecs } from './pr-e2e-source-routing.mjs'
import { GALLERY_SPEC, visualScope, visualSurfaces } from './pr-visual-scope.mjs'
import { validatePlan } from './ui-review-plan.mjs'
import { collectProof, screenCases, verifyRun } from './ui-review-evidence.mjs'
import { prepareGroups, save } from './ui-review-packet.mjs'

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
    const story = 'config/storybook/Controls/Gallery.stories.tsx'
    const files = [
      story,
      source,
      'src/renderer/src/components/ui/button.test.tsx',
      'src/main/app.ts'
    ]
    const diff = { files, lines: new Map(), visualChange: false }
    expect(visualSurfaces(diff)).toEqual([story, source])
    expect(visualScope(diff).e2e_specs).toContain(GALLERY_SPEC)
    const shared = { specs: [spec, GALLERY_SPEC], compareGallery: true }
    expect(validatePlan(plan, [source], tracked)).toEqual(shared)
    expect(validatePlan(plan, [], tracked)).toEqual(shared)
  })
  it('requires the mockup and coverage of every platform changed', () => {
    expect(() => validatePlan({ ...plan, mockup: undefined }, [source], tracked)).toThrow(/mockup/)
    const mobile = 'mobile/src/Picker.tsx'
    const files = new Set([...tracked, mobile])
    const phone = { ...surface, prefix: 'phone', sources: [mobile] }
    expect(() =>
      validatePlan({ ...plan, surfaces: [surface, phone] }, [source, mobile], files)
    ).toThrow(/uncovered sources: mobile\/src\/Picker\.tsx/)
    expect(
      validatePlan(
        { ...plan, surfaces: [surface, { ...phone, platform: 'mobile' }] },
        [source, mobile],
        files
      )
    ).toEqual({ specs: [spec, GALLERY_SPEC], compareGallery: true })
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
  it('preserves identically named captures from different specs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ui-packet-'))
    try {
      const name = 'picker-dark-regular-populated'
      const left = save({ name, spec, data: image(10) }, 'after', dir)
      const right = save({ name, spec: GALLERY_SPEC, data: image(20) }, 'after', dir)
      expect(readFileSync(join(dir, left.path))).toEqual(image(10))
      expect(readFileSync(join(dir, right.path))).toEqual(image(20))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('uses only the requested sibling from a reference-only gallery, but compares shared controls', () => {
    const local = 'src/renderer/src/screens/Picker.tsx'
    const referenceImage = 'gallery-mobile-light-regular-populated'
    const siblingPlan = {
      ...plan,
      referenceSpec: GALLERY_SPEC,
      referenceImage,
      surfaces: [{ ...surface, sources: [local] }]
    }
    const files = new Set([...tracked, local, GALLERY_SPEC])
    const review = { plan: siblingPlan, ...validatePlan(siblingPlan, [local], files) }
    expect(review.specs).toEqual([spec, GALLERY_SPEC])
    const after = proof()
    after.tests.push({ spec: GALLERY_SPEC, title: 'keyboard' })
    after.images.set(`${GALLERY_SPEC}:${referenceImage}`, {
      name: referenceImage,
      spec: GALLERY_SPEC,
      data: image(42)
    })
    const persist = (shot, role) => `${role}:${shot.name}`
    const groups = prepareGroups(review, after, proof(), persist)
    expect(groups.map(({ name }) => name)).toEqual(names.slice(1))
    expect(groups[0].images[0]).toBe(`reference:${referenceImage}`)
    const shared = { ...siblingPlan, surfaces: [surface] }
    expect(() =>
      prepareGroups(
        { plan: shared, ...validatePlan(shared, [source], files) },
        after,
        proof(),
        persist
      )
    ).toThrow(/missing gallery-desktop/)
  })
  it.each(['desktop', 'mobile'])('reserves gallery-%s for the actual gallery', (platform) => {
    const captures = proof()
    captures.tests.push({ spec: GALLERY_SPEC, title: 'keyboard' })
    const impostor = { ...surface, prefix: `gallery-${platform}`, platform }
    expect(() =>
      prepareGroups(
        { plan: { ...plan, surfaces: [impostor] }, compareGallery: true },
        captures,
        null,
        () => 'image'
      )
    ).toThrow(`gallery-${platform} is reserved`)
  })
  it('enforces extra states and latency for a declared gallery alongside implicit comparisons', () => {
    const desktop = { ...surface, spec: GALLERY_SPEC, prefix: 'gallery-desktop' }
    const galleryPlan = { ...plan, surfaces: [desktop] }
    const captures = proof()
    const gallery = { spec: GALLERY_SPEC, title: 'keyboard' }
    captures.tests.push(gallery)
    const states = ['empty', 'loading', 'disconnected'].map(
      (state) => `picker-dark-narrow-${state}`
    )
    for (const platform of ['desktop', 'mobile']) {
      for (const item of [...names.slice(1), ...states]) {
        const name = item.replace('picker', `gallery-${platform}`)
        captures.images.set(`${GALLERY_SPEC}:${name}`, {
          spec: GALLERY_SPEC,
          name,
          data: image(10)
        })
      }
    }
    const prepare = (plan) =>
      prepareGroups({ plan, compareGallery: true }, captures, null, () => 'image')
    expect(() => prepare(galleryPlan)).toThrow(/latency/)
    gallery.title = 'keyboard under latency'
    expect(() => prepare({ ...galleryPlan, states: ['retrying'] })).toThrow(/retrying/)
    expect(prepare(galleryPlan).map((group) => group.name)).toContain(
      'gallery-mobile-dark-narrow-empty'
    )
  })
  it('rejects any undeclared pixel difference, stale expectations and missing pairs', () => {
    const persist = (shot, role) => `${role}:${shot.name}`
    const after = proof()
    const name = names[1]
    after.images.get(`${spec}:${name}`).data = image(11)
    expect(() => prepareGroups({ plan }, after, proof(), persist)).toThrow(
      /Unexpected changes: picker-light/
    )
    const approved = { ...plan, expectedChanges: [name] }
    expect(prepareGroups({ plan: approved }, after, proof(), persist)[0].images).toEqual([
      'reference:sibling',
      `before:${name}`,
      `after:${name}`
    ])
    expect(() => prepareGroups({ plan: approved }, proof(), proof(), persist)).toThrow(
      /Stale expectations: picker-light/
    )
    expect(() => prepareGroups({ plan }, after, proof(names.slice(2)), persist)).toThrow(
      /Missing before/
    )
  })
})

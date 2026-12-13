import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const {
  assertNoDarkOutputOfOffSwitches,
  assertNotDarkBuild,
  darkBuildDefines,
  darkBuildMarkers,
  e2ePackageAllowance,
  turnedOnDarkBuildDefines
} = createRequire(import.meta.url)('../dark-build-switches.cjs')

const scratch = []
afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('dark build switches', () => {
  it.each(['QUIRKY_LAYOUT_OWNER', 'QUIRKY_SIDEBAR_INPUTS', 'QUIRKY_MERCURY_JOURNEY_PROVIDER'])(
    'compiles the dark path in only when %s=main asks',
    (variable) => {
      expect(darkBuildDefines({ [variable]: 'main' })[variable]).toBe('"main"')
      const off = variable === 'QUIRKY_MERCURY_JOURNEY_PROVIDER' ? '"fixed"' : '"window"'
      expect(darkBuildDefines({ [variable]: 'window' })[variable]).toBe(off)
      expect(darkBuildDefines({})[variable]).toBe(off)
      expect(turnedOnDarkBuildDefines({ [variable]: 'main' })).toEqual({ [variable]: '"main"' })
      expect(turnedOnDarkBuildDefines({})).toEqual({})
    }
  )

  it('keeps the layout-owner marker name packaging already refuses', () => {
    expect(darkBuildMarkers({ QUIRKY_LAYOUT_OWNER: 'main' })).toEqual([
      {
        fileName: 'QUIRKY_LAYOUT_OWNER_MAIN',
        text: 'Built with QUIRKY_LAYOUT_OWNER=main, for dark testing only.\n'
      }
    ])
    expect(darkBuildMarkers({})).toEqual([])
  })

  it.each(['QUIRKY_LAYOUT_OWNER', 'QUIRKY_SIDEBAR_INPUTS', 'QUIRKY_MERCURY_JOURNEY_PROVIDER'])(
    'refuses %s at packaging time, and any output its dark build marked',
    async (variable) => {
      const clean = await mkdtemp(join(tmpdir(), 'quirky-dark-build-clean-'))
      const dark = await mkdtemp(join(tmpdir(), 'quirky-dark-build-dark-'))
      scratch.push(clean, dark)
      const [marker] = darkBuildMarkers({ [variable]: 'main' })
      await writeFile(join(dark, marker.fileName), marker.text)

      expect(() => assertNotDarkBuild([clean], {})).not.toThrow()
      expect(() => assertNotDarkBuild([clean], { [variable]: 'main' })).toThrow(`${variable}=main`)
      expect(() => assertNotDarkBuild([clean, dark], {})).toThrow(dark)
    }
  )

  it.each([
    ['QUIRKY_LAYOUT_OWNER', 'QUIRKY_SIDEBAR_INPUTS'],
    ['QUIRKY_SIDEBAR_INPUTS', 'QUIRKY_LAYOUT_OWNER']
  ])('lets a dark build carry its own %s output, never one of %s', async (own, other) => {
    const dark = await mkdtemp(join(tmpdir(), 'quirky-dark-build-own-'))
    scratch.push(dark)
    const [marker] = darkBuildMarkers({ [own]: 'main' })
    await writeFile(join(dark, marker.fileName), marker.text)

    expect(() => assertNoDarkOutputOfOffSwitches([dark], { [own]: 'main' })).not.toThrow()
    expect(() => assertNoDarkOutputOfOffSwitches([dark], { [other]: 'main' })).toThrow(dark)
    expect(() => assertNoDarkOutputOfOffSwitches([dark], {})).toThrow(dark)
  })

  describe('the signed-qualification e2e package', () => {
    const lane = { QUIRKY_E2E_PACKAGE: 'mercury-signed-qualification', VITE_EXPOSE_STORE: 'true' }
    const journey = { QUIRKY_MERCURY_JOURNEY_PROVIDER: 'main' }

    it('packages the journey provider switch and its marker, and nothing else dark', async () => {
      const dark = await mkdtemp(join(tmpdir(), 'quirky-dark-build-lane-'))
      scratch.push(dark)
      const [marker] = darkBuildMarkers(journey)
      await writeFile(join(dark, marker.fileName), marker.text)

      expect(e2ePackageAllowance(lane)).toEqual(['QUIRKY_MERCURY_JOURNEY_PROVIDER'])
      expect(() => assertNotDarkBuild([dark], { ...lane, ...journey })).not.toThrow()
      expect(() =>
        assertNotDarkBuild([dark], { ...lane, ...journey, QUIRKY_LAYOUT_OWNER: 'main' })
      ).toThrow('QUIRKY_LAYOUT_OWNER=main')
      const [layout] = darkBuildMarkers({ QUIRKY_LAYOUT_OWNER: 'main' })
      await writeFile(join(dark, layout.fileName), layout.text)
      expect(() => assertNotDarkBuild([dark], { ...lane, ...journey })).toThrow(dark)
    })

    it('still refuses the journey switch in every other package', async () => {
      const dark = await mkdtemp(join(tmpdir(), 'quirky-dark-build-release-'))
      scratch.push(dark)
      const [marker] = darkBuildMarkers(journey)
      await writeFile(join(dark, marker.fileName), marker.text)

      expect(() => assertNotDarkBuild([], journey)).toThrow('QUIRKY_MERCURY_JOURNEY_PROVIDER=main')
      expect(() => assertNotDarkBuild([dark], {})).toThrow(dark)
    })

    it.each([
      ['an unknown lane', { ...lane, QUIRKY_E2E_PACKAGE: 'release' }, 'names no e2e package lane'],
      [
        'a build without the e2e store',
        { QUIRKY_E2E_PACKAGE: lane.QUIRKY_E2E_PACKAGE },
        'VITE_EXPOSE_STORE'
      ],
      ['a Mac release', { ...lane, QUIRKY_MAC_RELEASE: '1' }, "can't package a release"],
      ['a stable build', { ...lane, QUIRKY_BUILD_IDENTITY: 'stable' }, "can't package a release"],
      ['an rc build', { ...lane, QUIRKY_BUILD_IDENTITY: 'rc' }, "can't package a release"]
    ])('fails closed for %s', (_name, env, message) => {
      expect(() => e2ePackageAllowance(env)).toThrow(message)
      expect(() => assertNotDarkBuild([], { ...env, ...journey })).toThrow(message)
    })
  })
})

import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { harnessModuleStandings, readPiBoltBuild } from './harness-module-standing'
import {
  PI_BOLT_COMPATIBILITY_REPORTS,
  type PiBoltCompatibilityReport
} from './pi-bolt-compatibility-reports'

const RESULTS = join(__dirname, '../../../../config/scripts/pi-bolt-probe/results')
const [tested] = PI_BOLT_COMPATIBILITY_REPORTS
if (!tested) {
  throw new Error('Quirky ships no compatibility report')
}
const build = {
  version: tested.piBoltVersion,
  piVersion: tested.piVersion,
  platform: tested.platform
}

/** The same report, with the part of Pi-Bolt that run summaries need broken or unproven. */
function reportWith(status: 'does-not-work' | 'could-not-check'): PiBoltCompatibilityReport {
  return {
    ...tested!,
    modules: tested!.modules.map((module) =>
      module.id === 'turn-settlement'
        ? {
            ...module,
            available: false,
            blockedBy: [{ check: 'cancellation', status, reason: 'the probe’s words' }]
          }
        : module
    )
  }
}

const stand = (
  changes: Partial<Parameters<typeof harnessModuleStandings>[0]> = {}
): ReturnType<typeof harnessModuleStandings> =>
  harnessModuleStandings({
    enabled: ['run-summary'],
    allowUntested: false,
    build,
    reports: PI_BOLT_COMPATIBILITY_REPORTS,
    ...changes
  })

it('knows every probe report in the repository', () => {
  const files = readdirSync(RESULTS).filter((file) => /^\d.*-.*\.json$/.test(file))
  expect(
    PI_BOLT_COMPATIBILITY_REPORTS.map(
      ({ piBoltVersion, platform }) => `${piBoltVersion}-${platform}.json`
    ).toSorted()
  ).toEqual(files.toSorted())
})

it.each([
  ['Pi-Bolt 1.7.2, Pi 1.10.0, linux-x64, JIT off\n', ['1.7.2', '1.10.0', 'linux-x64']],
  ['a notice\nPi-Bolt 1.7.2, Pi 1.10.0, darwin-arm64', ['1.7.2', '1.10.0', 'darwin-arm64']]
])('reads the build out of %j', (output, [version, piVersion, platform]) => {
  expect(readPiBoltBuild(output)).toEqual({ version, piVersion, platform })
})

it.each(['Pi-Bolt 1.7.2\n', 'pi 1.10.0', 'Not Pi-Bolt 1.7.2, Pi 1.10.0, linux-x64', ''])(
  'names no build for %j',
  (output) => {
    expect(readPiBoltBuild(output)).toBeNull()
  }
)

describe('whether a module runs', () => {
  it('runs on a tested build', () => {
    expect(stand()).toMatchObject([{ id: 'run-summary', runs: 'tested' }])
  })

  it('runs trajectory-history on the reported darwin-arm64 build', () => {
    expect(
      stand({
        enabled: ['trajectory-history'],
        build: { version: '1.5.0', piVersion: tested.piVersion, platform: 'darwin-arm64' }
      })
    ).toMatchObject([{ id: 'trajectory-history', runs: 'tested' }])
  })

  it.each([
    [
      'an unreported build on darwin-arm64',
      { ...build, version: '99.0.0', platform: 'darwin-arm64' }
    ],
    ['another version', { ...build, version: '99.0.0' }],
    ['another Pi inside the same version', { ...build, piVersion: '99.0.0' }],
    ['a program that names no build', null]
  ])('stays off on %s until the person allows untested builds', (_case, untested) => {
    expect(stand({ build: untested })).toMatchObject([{ runs: 'off', reason: 'not-tested' }])
    // Never 'tested': the chat has to keep saying so.
    expect(stand({ build: untested, allowUntested: true })).toMatchObject([{ runs: 'untested' }])
  })

  it('never runs a module that adds a tool on an untested build', () => {
    const reports = { enabled: ['present'], allowUntested: true }
    expect(stand(reports)).toMatchObject([{ id: 'present', runs: 'tested' }])
    expect(stand({ ...reports, build: { ...build, version: '99.0.0' } })).toMatchObject([
      { id: 'present', runs: 'off', reason: 'not-tested' }
    ])
  })

  it('stays off where its report says it could not be checked, whatever the person allows', () => {
    expect(stand({ reports: [reportWith('could-not-check')], allowUntested: true })).toMatchObject([
      { runs: 'off', reason: 'does-not-work', detail: 'the probe’s words' }
    ])
  })

  it('takes a failure on another platform as evidence, but not a gap', () => {
    const elsewhere = { build: { ...build, platform: 'darwin-arm64' }, allowUntested: true }
    expect(stand({ ...elsewhere, reports: [reportWith('does-not-work')] })).toMatchObject([
      { runs: 'off', reason: 'does-not-work' }
    ])
    expect(stand({ ...elsewhere, reports: [reportWith('could-not-check')] })).toMatchObject([
      { runs: 'untested' }
    ])
  })

  it('keeps corrections off on a build without the hook that continues a run, and nothing else', () => {
    const missing = {
      check: 'one-continuation',
      status: 'unsupported',
      reason: 'no such hook'
    } as const
    const older: PiBoltCompatibilityReport = {
      ...tested,
      modules: tested.modules.map((module) =>
        module.id === 'turn-continuation'
          ? { ...module, available: false, blockedBy: [missing] }
          : module
      )
    }
    expect(
      stand({ enabled: ['check-plan', 'check-correction'], allowUntested: true, reports: [older] })
    ).toMatchObject([
      { id: 'check-plan', runs: 'tested' },
      { id: 'check-correction', runs: 'off', reason: 'does-not-work', detail: 'no such hook' }
    ])
  })

  it('leaves out a module this Quirky does not have', () => {
    expect(stand({ enabled: ['from-the-future'] })).toMatchObject([
      { id: 'from-the-future', runs: 'off', reason: 'unknown-module' }
    ])
  })
})

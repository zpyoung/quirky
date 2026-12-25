// Whether each module a person turned on may run on the Pi-Bolt that is about to start.

import {
  harnessModuleContract,
  type HarnessModuleContract
} from '../../../shared/harness-bridge/harness-module-contracts'
import type { PiBoltCompatibilityReport } from './pi-bolt-compatibility-reports'

export type PiBoltBuild = { version: string; piVersion: string; platform: string }

/** `untested` runs only because the person allowed it, and is always shown as untested. */
export type HarnessModuleStanding = {
  id: string
  name: string
  runs: 'tested' | 'untested' | 'off'
  /** Why it is off. `detail` is the probe's own words. */
  reason?: 'unknown-module' | 'not-tested' | 'does-not-work'
  detail?: string
}

const BUILD_LINE = /(?:^|\n)Pi-Bolt (\S+), Pi (\S+), ([a-z0-9]+(?:-[a-z0-9]+)+)(?:,|\s|$)/

/** The build a program says it is; null for one that doesn't call itself Pi-Bolt. */
export function readPiBoltBuild(versionOutput: string): PiBoltBuild | null {
  const [, version, piVersion, platform] = BUILD_LINE.exec(versionOutput) ?? []
  return version && piVersion && platform ? { version, piVersion, platform } : null
}

export function describePiBoltBuild(build: PiBoltBuild | null): string {
  return build ? `Pi-Bolt ${build.version} on ${build.platform}` : 'this build'
}

function blockedBy(report: PiBoltCompatibilityReport, contract: HarnessModuleContract) {
  const needs: readonly string[] = contract.needs
  return report.modules.flatMap((module) =>
    !module.available && needs.includes(module.id) ? module.blockedBy : []
  )
}

/** Whether a committed report of this very build shows that a probed part of it works. */
export function buildQualifies(
  build: PiBoltBuild | null,
  part: PiBoltCompatibilityReport['modules'][number]['id'],
  reports: readonly PiBoltCompatibilityReport[]
): boolean {
  return reports.some(
    (report) =>
      report.piBoltVersion === build?.version &&
      report.piVersion === build.piVersion &&
      report.platform === build.platform &&
      report.modules.some(({ id, available }) => id === part && available)
  )
}

function standing(
  contract: HarnessModuleContract,
  build: PiBoltBuild | null,
  allowUntested: boolean,
  reports: readonly PiBoltCompatibilityReport[]
): HarnessModuleStanding {
  const { id, name } = contract
  const sameVersion = reports.filter(
    (report) => report.piBoltVersion === build?.version && report.piVersion === build.piVersion
  )
  const tested = sameVersion.find((report) => report.platform === build?.platform)
  if (tested) {
    const [block] = blockedBy(tested, contract)
    return block
      ? { id, name, runs: 'off', reason: 'does-not-work', detail: block.reason }
      : { id, name, runs: 'tested' }
  }
  // Broken for this version on another platform is evidence; working there is not.
  const broken = sameVersion
    .flatMap((report) => blockedBy(report, contract))
    .find(({ status }) => status === 'does-not-work')
  if (broken) {
    return { id, name, runs: 'off', reason: 'does-not-work', detail: broken.reason }
  }
  return allowUntested && contract.access === 'read'
    ? { id, name, runs: 'untested' }
    : { id, name, runs: 'off', reason: 'not-tested' }
}

export function harnessModuleStandings(input: {
  enabled: readonly string[]
  allowUntested: boolean
  build: PiBoltBuild | null
  reports: readonly PiBoltCompatibilityReport[]
}): HarnessModuleStanding[] {
  return input.enabled.map((id) => {
    const contract = harnessModuleContract(id)
    return contract
      ? standing(contract, input.build, input.allowUntested, input.reports)
      : { id, name: id, runs: 'off', reason: 'unknown-module' }
  })
}

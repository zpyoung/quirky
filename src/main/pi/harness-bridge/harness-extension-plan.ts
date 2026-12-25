// What one start of a Pi agent does with its approved extension: which modules run, from which copy
// of the code, or why the chat goes on without them.

import { DEFAULT_CARD_MODE, type CardMode } from '../../../shared/harness-bridge/card-mode'
import type { ApprovedAgentExtension } from '../../../shared/plugins/plugin-approval'
import {
  holdsApprovedCode,
  keepApprovedExtension,
  type ApprovedExtensionCopy
} from './approved-extension-copy'
import {
  buildQualifies,
  harnessModuleStandings,
  readPiBoltBuild,
  type HarnessModuleStanding,
  type PiBoltBuild
} from './harness-module-standing'
import { PI_BOLT_COMPATIBILITY_REPORTS } from './pi-bolt-compatibility-reports'

export type HarnessExtensionSource = {
  /** The extension as its approval stands now; null when none is on. */
  approved(): ApprovedAgentExtension | null
  /** The plugin's own file, refused when it lies outside the plugin. */
  read(extension: ApprovedAgentExtension): Promise<Buffer>
  /** Tells when what is approved may have changed; returns how to stop. */
  onChanged(listener: () => void): () => void
}

export type HarnessExtensionProblem = 'changed' | 'unreadable' | 'not-loadable'

export type HarnessExtensionPlan = {
  build: PiBoltBuild | null
  /** How the modules on at the start stand now; none when no module was on. */
  standings(): HarnessModuleStanding[]
  problem?: HarnessExtensionProblem
  /** Null when nothing is loaded. */
  copy: ApprovedExtensionCopy | null
  /** Asked again right before Pi starts, with nothing awaited in between. */
  mayLoad(): boolean
  /** Whether the copy a running chat was started on is untouched. */
  holdsCode(): boolean
  /** The modules the person has on now, whether or not they can run here. */
  turnedOn(): ReadonlySet<string>
  /** The modules that may act now, so turning one off reaches a running chat. */
  enabled(): ReadonlySet<string>
  /** When the person lets the agent show cards now. */
  cards(): CardMode
  /** Whether the build that starts was shown to do this part of what the probe checks. */
  qualifies(part: Parameters<typeof buildQualifies>[1]): boolean
  /** Whether the person decided something since this start, which the next one goes by. */
  decidedSince(): boolean
  onChanged: HarnessExtensionSource['onChanged']
}

export type HarnessExtensionPlanInput = {
  source: HarnessExtensionSource
  versionOutput: string
  stateDirectory: string
  /** Starts Pi once with only this file and no session: a file Pi can't load would end the chat. */
  loads(path: string, mayLoad: () => boolean): Promise<boolean>
  reports?: typeof PI_BOLT_COMPATIBILITY_REPORTS
}

/** The decision itself: an update of the plugin's files alone leaves it as it was. */
function decision(extension: ApprovedAgentExtension | null): string {
  return JSON.stringify([extension?.modules, extension?.allowUntested])
}

async function approvedCopy(
  { source, stateDirectory }: HarnessExtensionPlanInput,
  extension: ApprovedAgentExtension
): Promise<ApprovedExtensionCopy | null> {
  try {
    return keepApprovedExtension(stateDirectory, await source.read(extension), extension.sha256)
  } catch (error) {
    console.warn('[harness-extension] the approved extension could not be used', error)
    return null
  }
}

export async function planHarnessExtension(
  input: HarnessExtensionPlanInput
): Promise<HarnessExtensionPlan> {
  const { source } = input
  const extension = source.approved()
  const build = readPiBoltBuild(input.versionOutput)
  const reports = input.reports ?? PI_BOLT_COMPATIBILITY_REPORTS
  const atStart = harnessModuleStandings({
    enabled: extension?.modules ?? [],
    allowUntested: extension?.allowUntested ?? false,
    build,
    reports
  })
  const standings = (): HarnessModuleStanding[] => {
    const allowUntested = source.approved()?.allowUntested ?? false
    return atStart.map((standing) =>
      standing.runs === 'untested' && !allowUntested
        ? { ...standing, runs: 'off', reason: 'not-tested' }
        : standing
    )
  }
  const turnedOn = (): ReadonlySet<string> => new Set(source.approved()?.modules)
  const enabled = (): ReadonlySet<string> => {
    const on = turnedOn()
    return new Set(
      standings().flatMap(({ id, runs }) => (runs !== 'off' && on.has(id) ? [id] : []))
    )
  }
  const live = {
    build,
    standings,
    turnedOn,
    enabled,
    cards: () => source.approved()?.cards ?? DEFAULT_CARD_MODE,
    qualifies: (part: Parameters<typeof buildQualifies>[1]) => buildQualifies(build, part, reports),
    decidedSince: () => {
      const now = source.approved()
      return decision(now) !== decision(extension) || Boolean(extension?.changed && !now?.changed)
    },
    onChanged: (listener: () => void) => source.onChanged(listener)
  }
  const without = (problem?: HarnessExtensionProblem): HarnessExtensionPlan => ({
    ...live,
    ...(problem ? { problem } : {}),
    copy: null,
    mayLoad: () => false,
    holdsCode: () => false
  })
  if (extension?.changed) {
    return without('changed')
  }
  if (!extension || enabled().size === 0) {
    return without()
  }
  const copy = await approvedCopy(input, extension)
  if (!copy) {
    return without('unreadable')
  }
  const mayLoad = (): boolean => {
    const now = source.approved()
    return (
      now?.sha256 === copy.sha256 && !now.changed && enabled().size > 0 && holdsApprovedCode(copy)
    )
  }
  if (!(await input.loads(copy.path, mayLoad))) {
    return without(mayLoad() ? 'not-loadable' : 'changed')
  }
  return { ...live, copy, mayLoad, holdsCode: () => holdsApprovedCode(copy) }
}

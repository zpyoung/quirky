// What one start of a Pi agent does with its approved extension: which modules run, from which copy
// of the code, or why the chat goes on without them.

import type { ApprovedAgentExtension } from '../../../shared/plugins/plugin-approval'
import {
  holdsApprovedCode,
  keepApprovedExtension,
  type ApprovedExtensionCopy
} from './approved-extension-copy'
import {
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
}

export type HarnessExtensionProblem = 'changed' | 'unreadable' | 'not-loadable'

export type HarnessExtensionPlan = {
  build: PiBoltBuild | null
  standings: HarnessModuleStanding[]
  problem?: HarnessExtensionProblem
  /** Null when nothing is loaded. */
  copy: ApprovedExtensionCopy | null
  /** Asked again right before Pi starts, with nothing awaited in between. */
  mayLoad(): boolean
  /** Whether the copy a running chat was started on is untouched. */
  holdsCode(): boolean
  /** The modules that may act now, so turning one off reaches a running chat. */
  enabled(): ReadonlySet<string>
}

export type HarnessExtensionPlanInput = {
  source: HarnessExtensionSource
  versionOutput: string
  stateDirectory: string
  /** Starts Pi once with only this file and no session: a file Pi can't load would end the chat. */
  loads(path: string, mayLoad: () => boolean): Promise<boolean>
  reports?: typeof PI_BOLT_COMPATIBILITY_REPORTS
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

/** Null when the person turned no module on, which is how every agent starts out. */
export async function planHarnessExtension(
  input: HarnessExtensionPlanInput
): Promise<HarnessExtensionPlan | null> {
  const extension = input.source.approved()
  if (!extension || extension.modules.length === 0) {
    return null
  }
  const build = readPiBoltBuild(input.versionOutput)
  const standings = harnessModuleStandings({
    enabled: extension.modules,
    allowUntested: extension.allowUntested,
    build,
    reports: input.reports ?? PI_BOLT_COMPATIBILITY_REPORTS
  })
  const running = new Set(standings.filter(({ runs }) => runs !== 'off').map(({ id }) => id))
  const enabled = (): ReadonlySet<string> =>
    new Set((input.source.approved()?.modules ?? []).filter((id) => running.has(id)))
  const without = (problem?: HarnessExtensionProblem): HarnessExtensionPlan => ({
    build,
    standings,
    ...(problem ? { problem } : {}),
    copy: null,
    mayLoad: () => false,
    holdsCode: () => false,
    enabled
  })
  if (extension.changed) {
    return without('changed')
  }
  if (running.size === 0) {
    return without()
  }
  const copy = await approvedCopy(input, extension)
  if (!copy) {
    return without('unreadable')
  }
  const mayLoad = (): boolean => {
    const now = input.source.approved()
    return now?.sha256 === copy.sha256 && !now.changed && holdsApprovedCode(copy)
  }
  if (!(await input.loads(copy.path, mayLoad))) {
    return without(mayLoad() ? 'not-loadable' : 'changed')
  }
  return {
    build,
    standings,
    copy,
    mayLoad,
    holdsCode: () => holdsApprovedCode(copy),
    enabled
  }
}

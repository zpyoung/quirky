// What differs between agents that speak Pi's RPC protocol: built-in Pi, and a plugin's fork of it.

import { join } from 'node:path'
import { compareAppVersions, parseCliVersion } from '../../shared/app-version'
import { resolveCliCommand } from '../../shared/node-cli-command-resolution'
import type { ApprovedPluginAgent } from '../../shared/plugins/plugin-approval'
import { isStableCliVersionFrom, isStableCliVersionOnLine } from '../agent-cli-version-probe'
import {
  resolveStructuredAgentCommand,
  type StructuredAgentCommandSettings
} from '../native-chat/structured-agent-command-resolution'

export type PiRpcAgentProfile = {
  agent: string
  displayName: string
  resolveCommand(env: Readonly<Record<string, string>>): string
  extraArgs: readonly string[]
  checkVersion(output: string): { supported: boolean; found: string | null }
  supportsSkillFlag(output: string): boolean
  /** The arguments that print the version; absent, the shared CLI probe runs `--version`. */
  versionArgs?: readonly string[]
}

// Stable releases from 0.84.0 emit agent_settled after retries and detached compaction; older
// Pi (the 0.73.x package included) keeps the terminal chat.
const PI_RPC_RELEASE_LINES = [
  { major: 0, floor: '0.84.0' },
  { major: 1, floor: '1.0.0' }
] as const

// Why 0.50.0: the first release whose changelog lists the `--skill <path>` option.
const PI_SKILL_FLAG_FIRST_VERSION = '0.50.0'

const VERSION_OUTPUT_LIMIT = 4096

export function supportsPiRpcVersion(version: string): boolean {
  return PI_RPC_RELEASE_LINES.some((line) => isStableCliVersionOnLine(version, line))
}

/** The binary a Pi launch with `env` spawns; create support resolves through here too. */
export function resolvePiRpcCommand(
  env: Readonly<Record<string, string>>,
  commandSettings: StructuredAgentCommandSettings = {},
  resolve?: typeof resolveCliCommand
): string {
  const homePath = env.HOME ?? env.USERPROFILE
  return resolveStructuredAgentCommand(
    'pi',
    commandSettings,
    { pathEnv: env.PATH ?? env.Path ?? null, ...(homePath ? { homePath } : {}) },
    resolve ? { resolve } : {}
  )
}

/** Built-in Pi, resolved under the user's Command setting for it. */
export function builtInPiRpcProfile(
  commandSettings?: StructuredAgentCommandSettings,
  resolve?: typeof resolveCliCommand
): PiRpcAgentProfile {
  return {
    agent: 'pi',
    displayName: 'Pi',
    resolveCommand: (env) => resolvePiRpcCommand(env, commandSettings, resolve),
    extraArgs: [],
    checkVersion: (output) => {
      const found = parseCliVersion(output)
      return { supported: found !== null && supportsPiRpcVersion(found), found }
    },
    supportsSkillFlag: (output) => {
      const found = parseCliVersion(output)
      return found !== null && isStableCliVersionFrom(found, PI_SKILL_FLAG_FIRST_VERSION)
    }
  }
}

/** The first version after the literal `label` in the head of `output`; null without one. */
function versionAfterLabel(output: string, label: string): string | null {
  const head = output.slice(0, VERSION_OUTPUT_LIMIT)
  const at = head.indexOf(label)
  if (at === -1) {
    return null
  }
  const match = /(?<![\d.])(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/.exec(
    head.slice(at + label.length)
  )
  return match?.[1] ?? null
}

/** `range` is the manifest's space-separated comparators. A prerelease counts only where a
 *  comparator names a prerelease of the same release. */
function versionInRange(version: string, range: string): boolean {
  const comparators = range
    .split(' ')
    .filter(Boolean)
    .map((comparator) => {
      const [, operator = '=', target = ''] = /^(>=|<=|>|<|=)?(.*)$/.exec(comparator) ?? []
      return { operator, target }
    })
  const [core, prerelease] = version.split(/-(.*)/)
  if (prerelease && !comparators.some(({ target }) => target.startsWith(`${core}-`))) {
    return false
  }
  return comparators.every(({ operator, target }) => {
    const order = compareAppVersions(version, target)
    switch (operator) {
      case '>=':
        return order >= 0
      case '<=':
        return order <= 0
      case '>':
        return order > 0
      case '<':
        return order < 0
      default:
        return order === 0
    }
  })
}

/** The profile of an approved plugin agent that declares the `pi-rpc` driver. Throws for another
 *  driver. */
export function pluginPiRpcAgentProfile(
  approved: Pick<ApprovedPluginAgent, 'agent' | 'harness' | 'rootDir'>,
  resolve: typeof resolveCliCommand = resolveCliCommand
): PiRpcAgentProfile {
  const { agent, harness, rootDir } = approved
  if (harness.driver !== 'pi-rpc') {
    throw new Error(`${harness.title} does not use the pi-rpc driver`)
  }
  const checkVersion: PiRpcAgentProfile['checkVersion'] = (output) => {
    const found = versionAfterLabel(output, harness.version.label)
    return { supported: found !== null && versionInRange(found, harness.version.supported), found }
  }
  return {
    agent,
    displayName: harness.title,
    resolveCommand: (env) => {
      if (harness.command.startsWith('./')) {
        return join(rootDir, harness.command)
      }
      const homePath = env.HOME
      return resolve(harness.command, {
        pathEnv: env.PATH ?? null,
        ...(homePath ? { homePath } : {})
      })
    },
    extraArgs: harness.args,
    versionArgs: harness.version.args,
    checkVersion,
    // A fork is passed `--skill` only when it names an upstream Pi release that takes it.
    supportsSkillFlag: (output) => {
      const upstream = versionAfterLabel(output, 'Pi ')
      return upstream !== null && isStableCliVersionFrom(upstream, PI_SKILL_FLAG_FIRST_VERSION)
    }
  }
}

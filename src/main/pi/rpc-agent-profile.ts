// What differs between agents that speak Pi's RPC protocol: built-in Pi, and a plugin's fork of it.

import { parseCliVersion } from '../../shared/app-version'
import type { resolveCliCommand } from '../../shared/node-cli-command-resolution'
import { isStableCliVersionFrom, isStableCliVersionOnLine } from '../agent-cli-version-probe'
import {
  resolveStructuredAgentCommand,
  type StructuredAgentCommandSettings
} from '../native-chat/structured-agent-command-resolution'
import type { HarnessExtensionSource } from './harness-bridge/harness-extension-plan'
import type { DeclaredProgramStart } from '../runtime/structured-agent-declared-launch-check'

export type PiRpcAgentProfile = {
  agent: string
  displayName: string
  resolveCommand(env: Readonly<Record<string, string>>): string
  extraArgs: readonly string[]
  checkVersion(output: string): { supported: boolean; found: string | null }
  supportsSkillFlag(output: string): boolean
  /** The arguments that print the version; absent, the shared CLI probe runs `--version`. */
  versionArgs?: readonly string[]
  /** A plugin program's start gate, so pin it where its arguments are read; absent, built-in Pi. */
  pinStart?(): DeclaredProgramStart
  /** The plugin's own extension for this agent; absent, it can have none. */
  harnessExtension?: HarnessExtensionSource
}

// Stable releases from 0.84.0 emit agent_settled after retries and detached compaction; older
// Pi (the 0.73.x package included) keeps the terminal chat.
const PI_RPC_RELEASE_LINES = [
  { major: 0, floor: '0.84.0' },
  { major: 1, floor: '1.0.0' }
] as const

// Why 0.50.0: the first release whose changelog lists the `--skill <path>` option.
const PI_SKILL_FLAG_FIRST_VERSION = '0.50.0'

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

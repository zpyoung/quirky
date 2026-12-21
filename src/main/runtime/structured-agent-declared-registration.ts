// A plugin's declared agent as the roster runs it, on either driver. Everything that can change with
// a new approval is read when it is used, so a running chat is never rebuilt for it.

import { basename } from 'node:path'
import { notePluginAgentPermissionDriver } from '../../shared/agent-chat-permission-mode'
import type { ApprovedPluginAgent } from '../../shared/plugins/plugin-approval'
import { declaredAcpLaunchSpec } from '../acp/acp-declared-launch-spec'
import { isStableCliVersionFrom } from '../agent-cli-version-probe'
import {
  checkDeclaredAgentLaunch,
  checkDeclaredProgram,
  declaredLaunchRefusalError,
  readDeclaredAgentVersion,
  satisfiesDeclaredVersionRange
} from './structured-agent-declared-launch-check'
import { pluginAgentSessionHistory } from './structured-agent-roster'
import { acpRuntimeRegistration } from './structured-agent-runtime-registrations'
import type {
  DeclaredAgentLaunchCheck,
  PluginAgentPresentation,
  StructuredAgentRuntimeRegistration
} from './structured-agent-runtime-registration-types'

/** What the Pi RPC driver is built from; mirrors the driver's `PiRpcAgentProfile`. */
export type PiRpcAgentProfile = {
  agent: string
  displayName: string
  resolveCommand(env: Readonly<Record<string, string>>): string
  extraArgs: readonly string[]
  /** What makes the program print its version; absent runs the driver's own command. */
  versionArgs?: readonly string[]
  checkVersion(output: string): { supported: boolean; found: string | null }
  supportsSkillFlag(output: string): boolean
}

export type DeclaredAgentSource = {
  agent: string
  /** The approval that holds now; undefined once it no longer does. */
  approved(): ApprovedPluginAgent | undefined
  /** The last approval seen, for names that outlive it. */
  latest(): ApprovedPluginAgent
}

// The first Pi release that takes `--skill`; a harness that names no Pi release gets no skills.
const PI_SKILL_FLAG_FIRST_VERSION = '0.50.0'

export function declaredAgentRegistration(
  source: DeclaredAgentSource,
  createPiRpcRegistration: (profile: PiRpcAgentProfile) => StructuredAgentRuntimeRegistration
): StructuredAgentRuntimeRegistration {
  const { agent } = source
  notePluginAgentPermissionDriver(agent, source.latest().harness.driver)
  const current = () => source.approved() ?? source.latest()
  const name = () => current().harness.title
  const presentation: PluginAgentPresentation = {
    get displayName() {
      return name()
    },
    get icon() {
      return current().iconDataUrl
    },
    get plugin() {
      const { pluginKey, pluginName } = current()
      return { key: pluginKey, name: pluginName }
    },
    driver: source.latest().harness.driver
  }
  const declaredLaunchCheck: DeclaredAgentLaunchCheck = ({ env, cwd }) =>
    checkDeclaredAgentLaunch({ approved: source.approved(), env, cwd })

  if (presentation.driver === 'acp') {
    const spec = declaredAcpLaunchSpec({
      agent,
      displayName: name,
      command: () => source.approved()?.resolvedPath ?? current().harness.command,
      args: () => current().harness.args,
      verifyLaunch: async ({ command, env, cwd }) => {
        const refusal = await declaredLaunchCheck({ env, cwd })
        if (refusal) {
          throw declaredLaunchRefusalError(name(), refusal)
        }
        // Only the program the approval names is ever spawned.
        if (command !== source.approved()?.resolvedPath) {
          throw declaredLaunchRefusalError(name(), { kind: 'approval-needed' })
        }
      }
    })
    return { ...acpRuntimeRegistration(spec), presentation, declaredLaunchCheck }
  }

  const profile: PiRpcAgentProfile = {
    agent,
    get displayName() {
      return name()
    },
    resolveCommand: () => {
      const declared = checkDeclaredProgram(source.approved())
      if ('refusal' in declared) {
        throw declaredLaunchRefusalError(name(), declared.refusal)
      }
      return declared.program
    },
    get extraArgs() {
      return current().harness.args
    },
    get versionArgs() {
      return current().harness.version.args
    },
    checkVersion: (output) => {
      const { label, supported } = current().harness.version
      const found = readDeclaredAgentVersion(output, label)
      return {
        supported: found !== null && satisfiesDeclaredVersionRange(found, supported),
        found
      }
    },
    supportsSkillFlag: (output) => {
      const pi = readDeclaredAgentVersion(output, 'Pi ')
      return pi !== null && isStableCliVersionFrom(pi, PI_SKILL_FLAG_FIRST_VERSION)
    }
  }
  return {
    ...createPiRpcRegistration(profile),
    presentation,
    declaredLaunchCheck,
    // Built-in Pi imports terminal sessions, so one never appears under two agents.
    transcriptImport: null,
    sessionHistory: pluginAgentSessionHistory('pi-rpc', () => [basename(current().harness.command)])
  }
}

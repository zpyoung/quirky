import { basename, join } from 'node:path'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import { agentSessionSignInFor } from '../../shared/agent-session-sign-in'
import { directoryAccountBinding, type AcpAccountBinding } from '../acp/acp-account-binding'
import { HERMES_ACP_DIALECT } from '../acp/acp-dialects/hermes-dialect'
import type { AcpLaunchSpec } from '../acp/acp-launch-specs'
import { isStableCliVersionFrom } from '../agent-cli-version-probe'
import { resumeInvocationFromOptions } from '../native-chat/structured-agent-cli-conversations'
import {
  assertHermesPinnedHome,
  hermesActiveHome,
  hermesArgumentsProfile,
  hermesProfileRoot,
  liveHermesProfile
} from './hermes-chat-profile'
import { scrubHermesAcpEnvironment } from './hermes-acp-environment'
import { HERMES_TRANSCRIPT_IMPORT } from './hermes-transcript-import'

const root = directoryAccountBinding('HERMES_HOME', (home) => join(home, '.hermes'))

const account: AcpAccountBinding = {
  ...root,
  resolve: async (input) => {
    const home = await root.resolve(input)
    if (!isLegacyAgentSessionAccountHome(home)) {
      return home
    }
    const rootHome = hermesProfileRoot(home.path)
    const profile = hermesArgumentsProfile(input.launchArgs?.() ?? [])
    const selected =
      profile && profile !== 'default' ? await liveHermesProfile(rootHome, profile) : null
    const path = selected ?? (await hermesActiveHome(profile === 'default' ? rootHome : home.path))
    if (
      hermesProfileRoot(path) !== path &&
      !(await liveHermesProfile(hermesProfileRoot(path), basename(path)))
    ) {
      throw new Error('The configured Hermes profile is no longer available.')
    }
    return { ...home, path }
  },
  prepare: async (env) => {
    if (!env.HERMES_HOME) {
      throw new Error('The chat has no pinned Hermes home.')
    }
    await assertHermesPinnedHome(env.HERMES_HOME)
  }
}

export const HERMES_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'hermes',
  command: 'hermes',
  args: () => ['acp'],
  versionArgs: ['acp'],
  env: {},
  scrubEnvironment: scrubHermesAcpEnvironment,
  dialect: HERMES_ACP_DIALECT,
  loginCommand: agentSessionSignInFor('hermes')?.loginCommand ?? [],
  account,
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  supportsVersion: (version) => isStableCliVersionFrom(version, '0.23.0'),
  permissionModeConfig: {
    values: { ask: 'ask', 'accept-edits': 'workspace_session', 'full-access': 'session' },
    fullAccessAnswersRequests: true,
    reopenReportsEnforcedMode: true
  },
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    discardSession: async ({ sessionId, runAgent }) => {
      if (/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(sessionId)) {
        await runAgent(['sessions', 'delete', '--yes', sessionId])
      }
    }
  },
  compaction: true,
  sharedToolProcess: true,
  transcriptImport: HERMES_TRANSCRIPT_IMPORT,
  sessionHistory: {
    rowAgents: ['hermes'],
    rowSessionId: ({ handle }) => handle.nativeId,
    parseResumeArgs: (args) => {
      const end = args.indexOf('--')
      return resumeInvocationFromOptions(end === -1 ? args : args.slice(0, end), {
        targetless: ['-c', '--continue'],
        markers: ['-r', '--resume']
      })
    },
    // The handle is an id, not Hermes' mutable terminal title.
    resumeTargetMatches: (target, rowSessionId) => rowSessionId.startsWith(target)
  }
}

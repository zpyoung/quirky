import { homedir } from 'node:os'
import { join } from 'node:path'
import { agentSessionSignInFor } from '../../shared/agent-session-sign-in'
import type { AcpLaunchSpec } from '../acp/acp-launch-specs'
import { COPILOT_ACP_DIALECT } from '../acp/acp-dialects/copilot-dialect'
import { directoryAccountBinding } from '../acp/acp-account-binding'
import { isStableCliVersionFrom } from '../agent-cli-version-probe'
import {
  resumeInvocationFromOptions,
  sessionFileResumeTargetMatches
} from '../native-chat/structured-agent-cli-conversations'
import { resolveCopilotUserLaunchArgs } from './copilot-acp-user-launch-args'
import { discardCopilotListingSession } from './copilot-listing-session-discard'
import { COPILOT_TRANSCRIPT_IMPORT } from './copilot-transcript-import'

const AMBIENT_COPILOT_ENV = [
  'COPILOT_ALLOW_ALL',
  'COPILOT_ASSISTED_APPROVAL',
  'COPILOT_GITHUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN'
] as const

export const COPILOT_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'copilot',
  command: 'copilot',
  args: () => ['--acp'],
  userLaunchArgs: (tokens, env) =>
    resolveCopilotUserLaunchArgs(tokens, env.HOME?.trim() || homedir()),
  env: {},
  scrubEnvironment: (env) => {
    for (const key of AMBIENT_COPILOT_ENV) {
      delete env[key]
    }
    return [...AMBIENT_COPILOT_ENV]
  },
  dialect: COPILOT_ACP_DIALECT,
  loginCommand: agentSessionSignInFor('copilot')?.loginCommand ?? [],
  account: directoryAccountBinding('COPILOT_HOME', (homePath) => join(homePath, '.copilot')),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // Earlier ACP sessions ignored managed enterprise settings.
  supportsVersion: (version) => isStableCliVersionFrom(version, '1.0.88'),
  permissionModeConfig: {
    minimumVersion: '1.0.119',
    values: { ask: 'off', auto: 'auto', 'full-access': 'on' }
  },
  modelDiscovery: {
    kind: 'session',
    listingNamesConfiguredModel: false,
    discardSession: discardCopilotListingSession
  },
  imagePrompts: true,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: COPILOT_TRANSCRIPT_IMPORT,
  sessionHistory: {
    rowAgents: ['copilot'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      resumeInvocationFromOptions(args, {
        targetless: ['--continue'],
        markers: ['-r', '--resume', '--session-id']
      }),
    resumeTargetMatches: sessionFileResumeTargetMatches
  }
}

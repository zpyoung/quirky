import { join } from 'node:path'
import { agentSessionSignInFor } from '../../shared/agent-session-sign-in'
import type { AcpLaunchSpec } from '../acp/acp-launch-specs'
import { KIMI_ACP_DIALECT } from '../acp/acp-dialects/kimi-dialect'
import { directoryAccountBinding } from '../acp/acp-account-binding'
import { isStableCliVersionFrom } from '../agent-cli-version-probe'
import { resumeInvocationFromOptions } from '../native-chat/structured-agent-cli-conversations'
import { KIMI_TRANSCRIPT_IMPORT } from './kimi-transcript-import'

export const KIMI_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'kimi',
  command: 'kimi',
  args: () => ['acp'],
  env: { KIMI_CODE_NO_AUTO_UPDATE: '1' },
  scrubEnvironment: (env) => {
    delete env.KIMI_API_KEY
    return ['KIMI_API_KEY']
  },
  dialect: KIMI_ACP_DIALECT,
  loginCommand: agentSessionSignInFor('kimi')?.loginCommand ?? [],
  account: directoryAccountBinding('KIMI_CODE_HOME', (homePath) => join(homePath, '.kimi-code')),
  installDirectories: ({ homePath }) => [join(homePath, '.kimi-code', 'bin')],
  // Earlier CLIs fail initialize if the first request arrives during startup.
  supportsVersion: (version) => isStableCliVersionFrom(version, '2.5.0'),
  permissionModeConfig: {
    // Despite the ACP descriptions, yolo asks on risky calls and auto never asks.
    values: { ask: 'default', auto: 'yolo', 'full-access': 'auto' }
  },
  modelDiscovery: { kind: 'session', listingNamesConfiguredModel: false },
  imagePrompts: true,
  compaction: true,
  compactionInstructions: true,
  transcriptImport: KIMI_TRANSCRIPT_IMPORT,
  sessionHistory: {
    rowAgents: ['kimi'],
    rowSessionId: (link) => link.handle.nativeId,
    parseResumeArgs: (args) =>
      resumeInvocationFromOptions(args, {
        targetless: ['-c', '--continue'],
        markers: ['-S', '--session', '-r', '--resume']
      })
  }
}

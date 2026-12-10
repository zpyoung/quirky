import { join } from 'node:path'
import { agentSessionSignInFor } from '../../shared/agent-session-sign-in'
import { hasReachedAppVersion } from '../../shared/app-version'
import { directoryAccountBinding } from '../acp/acp-account-binding'
import { CURSOR_ACP_DIALECT } from '../acp/acp-dialects/cursor-dialect'
import { readCursorModelCatalog } from '../acp/acp-dialects/cursor-model-catalog'
import type { AcpLaunchSpec } from '../acp/acp-launch-specs'

const CURSOR_AMBIENT_CREDENTIALS = ['CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN'] as const

export const CURSOR_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'cursor',
  command: 'cursor-agent',
  args: () => ['--disable-auto-update', 'acp'],
  env: {},
  scrubEnvironment: (env) => {
    for (const key of CURSOR_AMBIENT_CREDENTIALS) {
      delete env[key]
    }
    return [...CURSOR_AMBIENT_CREDENTIALS]
  },
  dialect: CURSOR_ACP_DIALECT,
  loginCommand: agentSessionSignInFor('cursor')?.loginCommand ?? [],
  account: directoryAccountBinding('CURSOR_CONFIG_DIR', (home, env) =>
    env.XDG_CONFIG_HOME?.startsWith('/')
      ? join(env.XDG_CONFIG_HOME, 'cursor')
      : join(home, '.cursor')
  ),
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // The build hash parses as a prerelease, so use the day before the verified ACP build.
  supportsVersion: (version) => hasReachedAppVersion(version, '2026.10.21'),
  modelDiscovery: {
    kind: 'initialize',
    read: (_initialized, connection) => readCursorModelCatalog(connection),
    listingNamesConfiguredModel: false
  },
  transcriptImport: null,
  sessionHistory: {
    rowAgents: ['cursor'],
    rowSessionId: ({ handle }) => handle.nativeId,
    // --resume opens the terminal store, not ACP.
    parseResumeArgs: () => null
  }
}

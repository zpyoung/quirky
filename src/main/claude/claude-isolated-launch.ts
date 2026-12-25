// How Claude starts in a chat that runs without the person's own settings and keys. It isn't a wall:
// the agent is the same macOS user. CLAUDE_ISOLATION_UNPROVEN says what no signed-in Mac has shown.

import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../shared/claude-profile-routing'
import { AgentSessionPreSpawnError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { isolatedAgentEnvironment } from '../native-chat/isolated-agent-environment'
import { prepareIsolatedAgentFolder } from '../native-chat/isolated-agent-folder'
import type { StructuredAgentLaunchBasis } from '../runtime/structured-agent-launch-composition'
import type { ClaudeCliFlag } from './claude-cli-flag-support'
import { claudeIsolatedFileHooks } from './claude-isolated-file-access'
import { claudeIsolatedSandbox } from './claude-isolated-sandbox'
import { admitClaudeIsolation } from './claude-isolation-admission'
import { CLAUDE_SESSION_STATE_EVENTS_ENV } from './claude-structured-child-env'
import type { ClaudeStructuredSdkOptions } from './claude-structured-launch-resolution'

/** The version whose settings these are written for. An older one could ignore them unsaid. */
export const CLAUDE_ISOLATION: ClaudeCliFlag = { option: '--settings', firstVersion: '2.1.284' }

const CLAUDE_OWN_NAMES = [
  'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'DISABLE_AUTOUPDATER',
  CLAUDE_SESSION_STATE_EVENTS_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
]

/** They reach outside the shell, and so outside its sandbox, or go on after the chat. */
const OUTSIDE_TOOLS = ['WebFetch', 'WebSearch', 'Artifact', 'RemoteTrigger', 'CronCreate']

export function claudeIsolationRefused(reason: string): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(new Error(reason), { reason: 'isolationUnavailable' })
}

/** An isolated launch prepares no visuals and no shared skills. */
export function isolatedLaunchBasis(basis: StructuredAgentLaunchBasis): StructuredAgentLaunchBasis {
  return {
    ...basis,
    visuals: () => Promise.resolve(null),
    sharedSkills: () => Promise.resolve(null)
  }
}

export async function claudeIsolatedLaunch(input: {
  sessionId: string
  workspace: string
  env: Record<string, string>
  claudeConfigDir: string
  providerSessionId: string
  dataDirectory: string
}): Promise<{ env: Record<string, string>; options: Partial<ClaudeStructuredSdkOptions> }> {
  const { sessionId, workspace, claudeConfigDir, providerSessionId, dataDirectory } = input
  const admission = await admitClaudeIsolation({ claudeConfigDir, workspace, env: input.env })
  if (!admission.isAdmitted) {
    throw claudeIsolationRefused(admission.reason)
  }
  const { env, removedNames } = isolatedAgentEnvironment(input.env, CLAUDE_OWN_NAMES)
  if (removedNames.length > 0) {
    console.info(`[claude] isolated chat ${sessionId} starts without: ${removedNames.join(', ')}`)
  }
  const folder = await prepareIsolatedAgentFolder(sessionId, workspace)
  return {
    env: { ...env, ...folder.env },
    options: {
      settingSources: ['project'],
      strictMcpConfig: true,
      mcpServers: {},
      disallowedTools: OUTSIDE_TOOLS,
      hooks: claudeIsolatedFileHooks({
        workspace,
        ownFolder: folder.path,
        claudeConfigDir,
        providerSessionId
      }),
      settings: {
        autoMemoryEnabled: false,
        autoDreamEnabled: false,
        disableClaudeAiConnectors: true,
        enabledPlugins: Object.fromEntries(admission.projectPlugins.map((id) => [id, false])),
        // Over the project's own `env`, which would win over the environment.
        env: folder.env,
        permissions: { blockReadsOutsideWorkingDirectories: true },
        sandbox: await claudeIsolatedSandbox({
          workspace,
          ownFolder: folder.path,
          dataDirectory,
          pathVariable: env.PATH ?? ''
        })
      }
    }
  }
}

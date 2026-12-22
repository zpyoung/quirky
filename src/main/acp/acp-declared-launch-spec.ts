// How Quirky starts an ACP agent a plugin declares: the generic protocol with no extensions, and
// nothing Quirky knows only about a built-in.

import type { StructuredAgentId } from '../../shared/agent-session-provider-handle'
import type { DeclaredProgramStart } from '../runtime/structured-agent-declared-launch-check'
import { pluginAgentSessionHistory } from '../runtime/structured-agent-roster'
import { directoryAccountBinding } from './acp-account-binding'
import { noteDeclaredAcpProgramStart } from './acp-declared-program-start'
import { GENERIC_ACP_DIALECT } from './acp-dialects/acp-dialect'
import type { AcpLaunchSpec } from './acp-launch-specs'

/** The readers answer for the agent as it is approved now, so a re-approval needs no new spec. */
export type DeclaredAcpAgent = {
  agent: StructuredAgentId
  displayName: () => string
  command: () => string
  args: () => readonly string[]
  verifyLaunch: NonNullable<AcpLaunchSpec['verifyLaunch']>
  pinStart: () => DeclaredProgramStart
}

export function declaredAcpLaunchSpec(declared: DeclaredAcpAgent): AcpLaunchSpec {
  const spec: AcpLaunchSpec = {
    agent: declared.agent,
    get displayName() {
      return declared.displayName()
    },
    get command() {
      return declared.command()
    },
    ignoreAgentCommandSetting: true,
    args: () => [...declared.args()],
    env: {},
    dialect: GENERIC_ACP_DIALECT,
    loginCommand: [],
    // Its account is wherever it keeps one under the user's home; Quirky knows no variable for it.
    account: directoryAccountBinding('HOME', (homePath) => homePath),
    installDirectories: () => [],
    verifyLaunch: declared.verifyLaunch,
    modelDiscovery: { kind: 'session', listingNamesConfiguredModel: false },
    transcriptImport: null,
    sessionHistory: pluginAgentSessionHistory('acp', () => [])
  }
  noteDeclaredAcpProgramStart(spec, declared.pinStart)
  return spec
}

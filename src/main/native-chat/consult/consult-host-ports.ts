// What the consult service reads and does on the host and its runtime, named as one surface so the
// service never imports the host class and its tests drive a fake.

import type { PluginConsultRegistry } from '../../plugins/plugin-consult-registry'
import type { AgentSessionAgentAvailability } from '../../../shared/agent-session-agent-availability'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/structured-agent-session-logger'
import type { ConsultJournal } from './consult-journal-writer'
import type { PeerTurnHost } from './peer-turn-runner'
import type { PeerSessionCreate, PeerSessionStore } from './peer-session-registry'

/** The issue store a finished debate is saved to as a decision, for the lead's workspace. */
export type DebateDecisionPort = {
  /** Null when the workspace has a store; otherwise why it has none. */
  unavailableReason: (workspaceId: string) => Promise<string | null>
  create: (input: {
    workspaceId: string
    title: string
    context: string
    decision: string
    consequences: string
  }) => Promise<{ decisionId: string }>
}

export type ConsultHostPorts = {
  now: () => number
  randomId: () => string
  logger: StructuredAgentSessionLogger
  store: PeerSessionStore
  journal: (sessionId: string) => Promise<ConsultJournal>
  /** The session's runtime fence, which every journal write and send is admitted against. */
  fence: (sessionId: string) => number
  turns: PeerTurnHost
  /** Whether the chat's agent has a running turn or a send it still owes. */
  isWorking: (sessionId: string) => Promise<boolean>
  /** The saved peers and the budget as settings hold them, unnormalized. */
  settings: () => {
    consultPeers?: unknown
    consultBudgetPerMessage?: unknown
    debateDefaultRounds?: unknown
  }
  /** This host's health verdict for a harness; null before the first check finished. */
  availability: (agent: StructuredAgentId) => AgentSessionAgentAvailability | null
  /** The release a harness's CLI last reported on this host; null before any launch probed it. */
  harnessVersion?: (agent: StructuredAgentId) => string | null
  createPeer: PeerSessionCreate
  closePeerChild: (sessionId: string) => Promise<void>
  consultExports: () => Pick<PluginConsultRegistry, 'list' | 'save'> | undefined
  decisions: DebateDecisionPort
  /** Where a chat's scratch folder lives on this host. */
  stateDirectory: () => string
}

// What the Mercury supervisor adapter reads of a profile, its sessions and its chats, and the
// provider handle a Mercury chat proves: the owner's own id for the session the chat runs in.

import type { AgentSessionProviderHandleLink } from '../../shared/agent-session-provider-handle'
import type { MercuryPolicyGrant } from '../mercury/mercury-execution-policy'
import type { MercuryProfileRef } from '../mercury/mercury-profile-store'
import type { MercuryProfileService } from '../mercury/mercury-profile-service'
import type { MercuryChatOpen } from '../mercury/mercury-session-client'
import type { MercuryChat } from '../mercury/mercury-session-chat'
import type { MercuryStoredAdmission } from '../mercury/mercury-session-store'
import type { MercuryToolTurns } from '../mercury-tools/mercury-tool-turns'
import type { StructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'
import { MERCURY_SUPERVISOR_HANDLE_TRANSPORT } from './mercury-supervisor-metadata'
import type { MercurySupervisorSession } from './mercury-supervisor-sessions'

/** What the adapter reads and asks of a profile. */
export type MercurySupervisorProfiles = Pick<
  MercuryProfileService,
  'readiness' | 'ref' | 'record' | 'openOwnerTurn' | 'openUnattendedTurn'
>

/** The parts of a Mercury chat a supervisor session drives. */
export type MercurySupervisorChat = Pick<
  MercuryChat,
  | 'sessionId'
  | 'isFenced'
  | 'subscribe'
  | 'submit'
  | 'rows'
  | 'admissions'
  | 'openPrompts'
  | 'cancel'
  | 'resolveUnknown'
  | 'flush'
  | 'respondToApproval'
  | 'answerClarification'
>

/** A profile's session client: its owner and the chats it opens. */
export type MercurySupervisorSessions = {
  client(
    ref: MercuryProfileRef,
    grant: MercuryPolicyGrant
  ): Promise<{
    readonly ownerPid: number | null
    chat(chatKey: string, open: MercuryChatOpen): Promise<MercurySupervisorChat>
    /** A chat's admissions as recorded, reconciled when this client attached it. */
    recordedAdmissions(chatKey: string): Promise<MercuryStoredAdmission[]>
  }>
}

export type MercurySupervisorAdapterDeps = {
  agent: string
  /** Main's binding of a session to the Avatar or a Bot; a session it doesn't name never starts. */
  resolveSession: (sessionId: string) => MercurySupervisorSession | null
  profiles: () => MercurySupervisorProfiles | null
  sessions: () => MercurySupervisorSessions
  /** Told of each turn this adapter dispatched, so Quirky's tool bridge checks the turn a call names. */
  toolTurns?: MercuryToolTurns
  readProcessStartTime?: (pid: number) => Promise<number | null>
  logger: StructuredAgentSessionLogger
  now?: () => number
}

/** Whether `handle` names this agent's Mercury session `nativeId`. */
export function sameMercurySession(
  handle: { transport: string; agent: string; nativeId: string },
  agent: string,
  nativeId: string
): boolean {
  return (
    handle.transport === MERCURY_SUPERVISOR_HANDLE_TRANSPORT &&
    handle.agent === agent &&
    handle.nativeId === nativeId
  )
}

/** The handle a chat's open proves at `fence`: its Mercury session, created now or continued. */
export function mercurySessionLink(input: {
  agent: string
  nativeId: string
  fence: number
  resumed: boolean
  observedAt: number
}): AgentSessionProviderHandleLink {
  return {
    linkId: `mercury-${input.fence}-${input.nativeId}`.slice(0, 128),
    handle: {
      transport: MERCURY_SUPERVISOR_HANDLE_TRANSPORT,
      agent: input.agent,
      nativeId: input.nativeId
    },
    origin: input.resumed ? 'resumed' : 'created',
    mintedAtFence: input.fence,
    observedAt: input.observedAt
  }
}

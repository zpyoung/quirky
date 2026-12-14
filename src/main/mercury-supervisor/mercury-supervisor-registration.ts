// The Mercury chat agent's adapter, built when the structured-session host is.

import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'
import { mercuryDispatchOrigins } from '../mercury/mercury-dispatch-origins'
import { getMercuryProfiles } from '../mercury/mercury-profiles-host'
import {
  bindMercuryChatBinder,
  bindMercuryChatToolRevoker,
  getMercurySessionService
} from '../mercury/mercury-session-service'
import {
  mercuryChatBinder,
  mercuryToolTurns,
  revokeMercuryChatTools
} from '../mercury-tools/mercury-tool-host'
import { getProfileUserDataPath } from '../quirky-profiles/profile-storage-paths'
import type { StructuredAgentRuntimeRegistration } from '../runtime/structured-agent-runtime-registration-types'
import { MercurySupervisorAdapter } from './mercury-supervisor-adapter'
import { MERCURY_SUPERVISOR_RUNTIME_METADATA } from './mercury-supervisor-metadata'
import { bindMercuryAdmissionLookup } from './mercury-supervisor-receipts'
import { resolveMercurySupervisorSession } from './mercury-supervisor-sessions'

export const MERCURY_SUPERVISOR_RUNTIME_REGISTRATION: StructuredAgentRuntimeRegistration =
  Object.assign(MERCURY_SUPERVISOR_RUNTIME_METADATA, {
    createAdapter: (
      context: Parameters<StructuredAgentRuntimeRegistration['createAdapter']>[0]
    ) => {
      bindMercuryChatBinder(mercuryChatBinder(getProfileUserDataPath()))
      bindMercuryChatToolRevoker(revokeMercuryChatTools)
      const adapter = new MercurySupervisorAdapter({
        agent: MERCURY_SUPERVISOR_AGENT,
        resolveSession: resolveMercurySupervisorSession,
        profiles: () => getMercuryProfiles()?.service ?? null,
        sessions: () => getMercurySessionService(getProfileUserDataPath()),
        toolTurns: mercuryToolTurns(),
        takeDispatchOrigin: (clientMessageId) => mercuryDispatchOrigins.take(clientMessageId),
        ...(context.deps.readProcessStartTime
          ? { readProcessStartTime: context.deps.readProcessStartTime }
          : {}),
        logger: context.deps.logger
      })
      bindMercuryAdmissionLookup((sessionId, clientMessageId) =>
        adapter.admission(sessionId, clientMessageId)
      )
      return adapter
    }
  })

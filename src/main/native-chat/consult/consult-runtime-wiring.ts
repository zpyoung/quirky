// Gives an installed chat host its consult service, built on the runtime that can create a peer's
// session, read settings and know which harnesses this host can run.

import { randomUUID } from 'node:crypto'
import { consultExports } from '../../plugins/plugin-chat-registry'
import type { AgentSessionAgentAvailability } from '../../../shared/agent-session-agent-availability'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../shared/agent-chat-permission-mode'
import { getProfileUserDataPath } from '../../quirky-profiles/profile-storage-paths'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/structured-pointer-operation-id'
import { createStructuredAgentSessionForWorktree } from '../../runtime/rpc/methods/structured-agent-session-create'
import type { StructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-registry'
import { installConsultsOn, type ConsultRuntimePorts } from './consult-host-installation'
import { consultCallerKey } from './consult-model'
import { observedAgentCliVersion } from '../../agent-cli-observed-versions'

const wired = new WeakSet<StructuredAgentSessionHost>()

/** Installs the consult service on the runtime's chat host, once per host. Settles once what an
 *  earlier start left behind is put in order. */
export async function installHostConsults(runtime: QuirkyRuntimeService): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host || wired.has(host)) {
    return
  }
  wired.add(host)
  await installConsultsOn(host, consultRuntimePorts(runtime, host))
}

function consultRuntimePorts(
  runtime: QuirkyRuntimeService,
  host: StructuredAgentSessionHost
): ConsultRuntimePorts {
  const availability = new Map<string, AgentSessionAgentAvailability>()
  let watchingAvailability = false
  // On first use: subscribing starts the host's harness health checks.
  const readAvailability = (agent: string): AgentSessionAgentAvailability | null => {
    if (!watchingAvailability) {
      watchingAvailability = true
      runtime.subscribeStructuredAgentAvailability((agents) => {
        availability.clear()
        agents.forEach((each) => availability.set(each.agent, each))
      })
    }
    return availability.get(agent) ?? null
  }
  return {
    settings: () => runtime.requireStore().getSettings(),
    availability: readAvailability,
    harnessVersion: observedAgentCliVersion,
    createPeer: async ({ leadSessionId, workspaceId, peer, effort, peerOf }) => {
      const sessionId = randomUUID()
      const created = await createStructuredAgentSessionForWorktree({
        runtime,
        ensureHost: async () => host,
        caller: { callerKey: consultCallerKey(leadSessionId) },
        envelope: {
          sessionId,
          clientOperationId: mintAgentSessionOperationId(Date.now()),
          expectedRuntimeFence: null,
          // Empty on purpose: an at-rest create keys its ledger row by the create's intent.
          payloadFingerprint: ''
        },
        worktree: `id:${workspaceId}`,
        agent: peer.agent,
        activate: false,
        atRest: true,
        options: {
          model: peer.model,
          ...(effort ? { effort } : {}),
          // a task is held to its grant by its launch, and its agent has no such mode
          ...(peerOf.task ? {} : { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'ask' })
        },
        foundingSeed: { peerOf },
        publishTab: false
      })
      return created.ok
        ? { ok: true, sessionId: created.value.sessionId }
        : { ok: false, detail: created.refusal.message }
    },
    consultExports,
    stateDirectory: getProfileUserDataPath
  }
}

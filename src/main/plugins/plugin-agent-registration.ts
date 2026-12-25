// Keeps the runtime roster equal to the approved plugin agents. Turning a plugin off or removing it
// arrives as a bare event, so each pass compares the two sets.

import { basename } from 'node:path'
import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import type { ApprovedPluginAgent, PluginApprovals } from '../../shared/plugins/plugin-approval'
import type { PiRpcAgentProfile } from '../pi/rpc-agent-profile'
import { declaredAgentRegistration } from '../runtime/structured-agent-declared-registration'
import {
  pluginAgentSessionHistory,
  structuredAgentRoster,
  type AbsentStructuredAgent,
  type HostStructuredAgentRoster
} from '../runtime/structured-agent-roster'
import type { StructuredAgentRuntimeRegistration } from '../runtime/structured-agent-runtime-registration-types'

type Approvals = Pick<PluginApprovals, 'approvedAgents' | 'rows' | 'onChanged'>

export type PluginAgentRegistration = {
  /** Brings the roster up to date; resolves once it is, and never rejects. */
  reconcile(): Promise<void>
  /** Stops following approval changes, a pass under way included; the roster keeps what it has. */
  dispose(): void
}

/**
 * Follows `approvals` from now on. Call `reconcile` after a plugin change the approvals don't
 * report. An agent that leaves has its chats stopped first; if one can't be, it stays until the
 * next pass, and its starts are refused meanwhile.
 */
export function installPluginAgentRegistration(input: {
  approvals: Approvals
  createPiRpcRegistration: (profile: PiRpcAgentProfile) => StructuredAgentRuntimeRegistration
  roster?: HostStructuredAgentRoster
}): PluginAgentRegistration {
  const { approvals, createPiRpcRegistration } = input
  const roster = input.roster ?? structuredAgentRoster
  const added = new Map<string, { latest: ApprovedPluginAgent }>()

  const approvedById = (): Map<string, ApprovedPluginAgent> => {
    const byId = new Map<string, ApprovedPluginAgent>()
    for (const approved of approvals.approvedAgents()) {
      if (!byId.has(approved.agent)) {
        byId.set(approved.agent, approved)
      }
    }
    return byId
  }

  const join = (approved: ApprovedPluginAgent): void => {
    const { agent } = approved
    const { driver } = approved.harness
    const entry = { latest: approved }
    // While a replacement is pending, the adapter built for the old driver is handed nothing.
    const approvedForDriver = (): ApprovedPluginAgent | undefined => {
      const now = approvedById().get(agent)
      return now?.harness.driver === driver ? now : undefined
    }
    const registration = declaredAgentRegistration(
      {
        agent,
        approved: approvedForDriver,
        reread: async () => {
          await approvals.rows()
          return approvedForDriver()
        },
        latest: () => entry.latest,
        onChanged: (listener) => approvals.onChanged(listener)
      },
      createPiRpcRegistration
    )
    roster.add(registration)
    added.set(agent, entry)
  }

  let disposed = false
  const pass = async (): Promise<void> => {
    if (disposed) {
      return
    }
    const approved = approvedById()
    for (const [agent, entry] of added) {
      // The driver decides the adapter and the handle format; everything else is read live.
      const next = approved.get(agent)
      // A driver nobody approved yet waits, since removing the agent would stop its running chats.
      if (next && (next.problem || next.harness.driver === entry.latest.harness.driver)) {
        continue
      }
      try {
        await roster.remove(agent)
        added.delete(agent)
      } catch (error) {
        console.warn(`[plugin-agents] ${agent} could not be removed`, error)
      }
      if (disposed) {
        return
      }
    }
    let changed = false
    for (const next of approved.values()) {
      const entry = added.get(next.agent)
      try {
        if (!entry) {
          join(next)
        } else if (
          // An entry still on its old driver waits for the next pass to remove it.
          entry.latest.harness.driver === next.harness.driver &&
          JSON.stringify(entry.latest) !== JSON.stringify(next)
        ) {
          entry.latest = next
          changed = true
        }
      } catch (error) {
        console.warn(`[plugin-agents] ${next.agent} could not be added`, error)
      }
    }
    if (changed) {
      roster.noteChanged()
    }
    const unapproved = await unapprovedAgents(approvals, approved)
    if (!disposed) {
      roster.noteUnapproved(unapproved)
    }
  }

  let running = Promise.resolve()
  const reconcile = (): Promise<void> => {
    running = running.then(pass).catch((error: unknown) => {
      console.warn('[plugin-agents] could not reconcile plugin agents', error)
    })
    return running
  }
  const stop = approvals.onChanged(() => void reconcile())
  void reconcile()
  return {
    reconcile,
    dispose: () => {
      disposed = true
      stop()
    }
  }
}

/** The declared agents waiting for approval: their stored chats still own their conversations. */
async function unapprovedAgents(
  approvals: Pick<Approvals, 'rows'>,
  approved: ReadonlyMap<string, ApprovedPluginAgent>
): Promise<AbsentStructuredAgent[]> {
  return (await approvals.rows()).flatMap(({ pluginKey, subject, title, state, agent }) => {
    const id = subject.kind === 'agent' ? pluginAgentId(pluginKey, subject.id) : null
    if (!id || !agent || state === 'approved' || approved.has(id)) {
      return []
    }
    const program = agent.commandLine[0]
    return [
      {
        agent: id,
        displayName: title,
        driver: agent.driver,
        sessionHistory: pluginAgentSessionHistory(agent.driver, () =>
          program ? [basename(program)] : []
        ),
        reason: 'approval-needed' as const
      }
    ]
  })
}

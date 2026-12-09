import { buildLiaisonPreamble } from '../../shared/fork-workstreams/liaison-preamble'
import { buildOrchestratorPreamble } from '../../shared/fork-workstreams/orchestrator-preamble'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { liaisonAvatarRules } from './workstream-avatar-rules'
import type {
  OrchestratorPatch,
  WorkstreamAgentRole,
  WorkstreamSupervisorDeps
} from './workstream-service-ports'
import { stopReplacementSession } from './workstream-liaison-lifecycle'

export const MAX_ORCHESTRATOR_RESTARTS = 3
export const ORCHESTRATOR_RESTART_WINDOW_MS = 10 * 60_000

export type AgentRestartDeps = Pick<
  WorkstreamSupervisorDeps,
  'service' | 'orchestrator' | 'now' | 'heartbeatIntervalMinutes'
>

type RestartingAgent = {
  agent: string
  model: string | null
  agentSessionId: string | null
  state: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function agentOf(record: Workstream, role: WorkstreamAgentRole): RestartingAgent | null {
  return role === 'orchestrator' ? record.orchestrator : (record.liaison ?? null)
}

/** True when the record's liaison is on the expected Run and session and still enabled, i.e. a compare-and-set patch took effect. */
function holdsSeat(
  record: Workstream,
  role: WorkstreamAgentRole,
  runId: string,
  sessionId: string | null
): boolean {
  return (
    role === 'orchestrator' ||
    (record.settings.liaisonEnabled === true &&
      record.liaison?.runId === runId &&
      record.liaison.agentSessionId === sessionId)
  )
}

/**
 * Brings a dead orchestrator or liaison back: resumed when its conversation can be, else replaced,
 * within a budget of restarts. A replacement is committed only while the workstream still wants it.
 */
export class AgentRestart {
  constructor(private readonly deps: AgentRestartDeps) {}

  async run(record: Workstream, role: WorkstreamAgentRole): Promise<void> {
    const target = role === 'orchestrator' ? record.orchestrator : record.liaison
    if (!target) {
      return
    }
    const runId = role === 'orchestrator' ? record.runId : (record.liaison?.runId ?? '')
    const expectedSessionId = target.agentSessionId
    const update = (patch: OrchestratorPatch): Promise<Workstream> =>
      role === 'orchestrator'
        ? this.deps.service.updateOrchestrator(record.id, patch)
        : this.deps.service.updateLiaison(record.id, {
            ...patch,
            expect: { runId, agentSessionId: expectedSessionId, enabled: true }
          })
    const committed = async (patch: OrchestratorPatch): Promise<boolean> =>
      holdsSeat(await update(patch), role, runId, patch.agentSessionId ?? expectedSessionId)
    const activity = role === 'orchestrator' ? 'orchestrator-restarted' : 'liaison-restarted'
    const now = this.deps.now()
    const recent = target.restarts.filter(
      (at) => now - Date.parse(at) < ORCHESTRATOR_RESTART_WINDOW_MS
    )
    if (recent.length >= MAX_ORCHESTRATOR_RESTARTS) {
      if (!(await committed({ state: 'stopped', restarts: recent }))) {
        return
      }
      await this.note(
        record.id,
        activity,
        `The ${role} stopped ${MAX_ORCHESTRATOR_RESTARTS} times in ${ORCHESTRATOR_RESTART_WINDOW_MS / 60_000} minutes, so it was left stopped`
      )
      return
    }
    const restarts = [...recent, new Date(now).toISOString()]
    const { agent, model, agentSessionId } = target
    const homeWorkspaceKey = record.home.workspaceKey
    if (!(await committed({ state: 'restarting', restarts }))) {
      return
    }

    const providerSessionId = agentSessionId
      ? this.deps.orchestrator.providerConversationOf(agentSessionId)
      : null
    let resumed: { sessionId: string; providerSessionId: string } | null = null
    if (providerSessionId) {
      const sessionId = this.deps.orchestrator.mintSessionId(agent)
      try {
        this.deps.orchestrator.rebindCoordinator(runId, sessionId)
        await this.deps.orchestrator.resume({
          agent,
          model: role === 'orchestrator' && record.orchestrator.launchOverrides ? null : model,
          homeWorkspaceKey,
          sessionId,
          providerSessionId,
          ...(role === 'liaison' ? { role } : {})
        })
        resumed = { sessionId, providerSessionId }
      } catch (error) {
        console.warn(`[workstreams] ${role} resume failed`, record.id, errorMessage(error))
      }
    }
    if (resumed) {
      if (
        !(await this.keepReplacement(record.id, role, agentSessionId, resumed.sessionId, update))
      ) {
        return
      }
      const taken = await this.attachReplacement(record.id, role, resumed.sessionId, () =>
        committed({
          agentSessionId: resumed.sessionId,
          providerSessionId: resumed.providerSessionId,
          state: 'running'
        })
      )
      if (!taken) {
        return
      }
      await this.note(record.id, activity, `The ${role} was resumed`)
      return
    }
    const sessionId = this.deps.orchestrator.mintSessionId(agent)
    try {
      this.deps.orchestrator.rebindCoordinator(runId, sessionId)
      await this.deps.orchestrator.launchFresh({
        agent,
        model,
        homeWorkspaceKey,
        sessionId,
        prompt: this.restartPreamble(record, role),
        ...(role === 'orchestrator' && record.orchestrator.launchOverrides
          ? { launchOverrides: record.orchestrator.launchOverrides }
          : {}),
        ...(role === 'liaison' ? { role } : {})
      })
    } catch (error) {
      const failed = {
        agentSessionId: sessionId,
        providerSessionId: null,
        state: 'stopped'
      } as const
      if (!(await committed(failed))) {
        return
      }
      await this.note(
        record.id,
        activity,
        `The ${role} could not be restarted: ${errorMessage(error)}`
      )
      return
    }
    if (!(await this.keepReplacement(record.id, role, agentSessionId, sessionId, update))) {
      return
    }
    const taken = await this.attachReplacement(record.id, role, sessionId, () =>
      committed({ agentSessionId: sessionId, providerSessionId: null, state: 'running' })
    )
    if (!taken) {
      return
    }
    await this.note(
      record.id,
      activity,
      role === 'orchestrator' ? 'A fresh orchestrator took over' : 'A fresh liaison took over'
    )
  }

  /**
   * Re-reads the record before a replacement is committed: archiving, turning the liaison off or
   * another session taking the seat meanwhile means the new session must close, not run on.
   */
  private async keepReplacement(
    workstreamId: string,
    role: WorkstreamAgentRole,
    replacedSessionId: string | null,
    replacementSessionId: string,
    update: (patch: OrchestratorPatch) => Promise<Workstream>
  ): Promise<boolean> {
    const record = this.recordOrNull(workstreamId)
    const current = record ? agentOf(record, role) : null
    const seatUnchanged = current !== null && current.agentSessionId === replacedSessionId
    const wanted =
      record !== null &&
      seatUnchanged &&
      record.archivedAt === null &&
      (role !== 'liaison' || record.settings.liaisonEnabled === true)
    if (wanted) {
      return true
    }
    await this.closeReplacement(workstreamId, role, replacementSessionId)
    if (seatUnchanged && current.state !== 'stopped') {
      await update({ state: 'stopped' })
    }
    return false
  }

  /** Runs the final commit; the replacement closes unless the commit confirms, including when it rejects (archived). */
  private async attachReplacement(
    workstreamId: string,
    role: WorkstreamAgentRole,
    replacementSessionId: string,
    commit: () => Promise<boolean>
  ): Promise<boolean> {
    let confirmed = false
    try {
      confirmed = await commit()
    } finally {
      if (!confirmed) {
        await this.closeReplacement(workstreamId, role, replacementSessionId)
      }
    }
    return confirmed
  }

  private closeReplacement(
    workstreamId: string,
    role: WorkstreamAgentRole,
    sessionId: string
  ): Promise<void> {
    return stopReplacementSession(sessionId).catch((error: unknown) => {
      console.warn(`[workstreams] ${role} replacement did not stop cleanly`, workstreamId, error)
    })
  }

  private recordOrNull(id: string): Workstream | null {
    try {
      return this.deps.service.get(id).workstream
    } catch {
      return null
    }
  }

  private restartPreamble(record: Workstream, role: WorkstreamAgentRole): string {
    return role === 'orchestrator'
      ? buildOrchestratorPreamble({
          workstreamName: record.name,
          folderPath: record.home.folderPath,
          mode: 'restart',
          workerCap: record.settings.workerCap,
          liaison: record.settings.liaisonEnabled ?? false,
          markReadyAfterQa: record.settings.markReadyAfterQa === true,
          heartbeatIntervalMinutes: this.deps.heartbeatIntervalMinutes?.()
        })
      : buildLiaisonPreamble({
          workstreamName: record.name,
          folderPath: record.home.folderPath,
          mode: 'restart',
          avatarRules: liaisonAvatarRules(record)
        })
  }

  private async note(
    workstreamId: string,
    kind: Workstream['activity'][number]['kind'],
    summary: string
  ): Promise<void> {
    try {
      await this.deps.service.appendActivity(workstreamId, {
        at: new Date(this.deps.now()).toISOString(),
        kind,
        summary,
        subject: null
      })
    } catch (error) {
      console.warn('[workstreams] could not record activity', workstreamId, error)
    }
  }
}

import type { Context } from '@quirky/plugin-sdk'
import { randomUUID } from 'node:crypto'
import { sha256Hex, type WorkstreamsDb } from '../store/workstreams-db'
import { isCoordinatorStarting } from './coordinator-launch'
import { hasOnlyKnownAgents } from './home-workspace-agents'
import { carryOpenQuestions } from './workstream-decision-dispatch'
import { retireClosedConsultations } from './workstream-decision-withdrawal'
import { orchestratorLaunchFailure } from './workstream-launch-failure'
import { buildOrchestratorPreamble, type WorkstreamRecord } from './workstream-types'

const MAX_ORCHESTRATOR_RESTARTS = 3
const restartOwnerId = randomUUID()

/** Older hosts leave `asleep` out, so there a sleeping coordinator still reads as ended. */
function refuseWhileAsleep(
  ws: WorkstreamRecord,
  { asleep }: Awaited<ReturnType<Context['sessions']['inspect']>>
): void {
  if (asleep) {
    throw new Error(
      `The coordinator is asleep. Opening its terminal, "${ws.name} · Orchestrator", resumes it. To replace it instead, close that terminal and restart again. Nothing was started.`
    )
  }
}

/** Makes a restart interrupted by a worker replacement retryable without assuming its agent exited. */
export function recoverInterruptedOrchestratorRestarts(
  db: WorkstreamsDb,
  projectKeys: string[],
  nowMs: () => number = () => Date.now()
): void {
  for (const projectKey of projectKeys) {
    for (const ws of db.listWorkstreams(projectKey)) {
      const restart = ws.orchestratorRestart
      if (ws.status !== 'active' || !restart || restart.ownerId === restartOwnerId) {
        continue
      }
      const revision = ws.revision
      ws.orchestratorRestart = null
      if (restart.lifecycleEpoch === ws.lifecycleEpoch) {
        ws.status = 'stopped'
        ws.stopReason =
          'The app stopped while restarting the agent. Restart agent will check for an old session before trying again.'
      }
      ws.revision += 1
      ws.updatedAt = nowMs()
      db.updateWorkstreamCas(ws, revision)
    }
  }
}

/** Restarts stopped or abandoned coordination only after ruling out a live previous coordinator. */
export async function restartWorkstreamOrchestrator(
  db: WorkstreamsDb,
  ports: { sessions?: Context['sessions']; workspaces?: Context['workspaces'] },
  nowMs: () => number,
  input: {
    operationId: string
    projectKey: string
    workstreamId: string
    expectedRevision?: number
  }
): Promise<
  | { ok: true; sessionId: string; workstream: WorkstreamRecord }
  | { ok: false; code: string; reason: string }
> {
  const ws = db.getWorkstream(input.projectKey, input.workstreamId)
  if (!ws || (ws.status !== 'stopped' && ws.status !== 'active') || ws.orchestratorRestart) {
    return {
      ok: false,
      code: 'not_stopped',
      reason:
        'Only a stopped workstream or one without a live coordinator can be restarted. Refresh to see its current state.'
    }
  }
  if (input.expectedRevision !== undefined && ws.revision !== input.expectedRevision) {
    return {
      ok: false,
      code: 'stale_revision',
      reason: 'The workstream changed. Refresh before restarting.'
    }
  }
  if (ws.orchestratorRestartCount >= MAX_ORCHESTRATOR_RESTARTS) {
    return {
      ok: false,
      code: 'restart_cap_reached',
      reason:
        'This workstream has used its three restart attempts. Close it and create a new workstream to try again.'
    }
  }
  const { sessions, workspaces } = ports
  if (!sessions || !workspaces) {
    return {
      ok: false,
      code: 'sessions_unavailable',
      reason: 'The previous agent cannot be checked on this host. Nothing was started.'
    }
  }

  if (!ws.homeWorkspaceId) {
    return {
      ok: false,
      code: 'workspace_missing',
      reason:
        'This workstream has no home workspace. Use Safe close preview to archive it, then create a new workstream with the saved brief.'
    }
  }
  if (ws.status === 'active') {
    try {
      if (ws.ownerHostId !== 'local') {
        throw new Error(
          'Open Workstreams on the owning host to restart its coordinator. If that host is unavailable, use Safe close preview to archive this workstream and create a new one with the saved brief. Nothing was started.'
        )
      }
      const previous = new Set(
        ws.sessions
          .filter((session) => session.role === 'orchestrator')
          .map((session) => session.sessionId)
      )
      if (ws.orchestratorSessionId) {
        previous.add(ws.orchestratorSessionId)
      }
      if (previous.size === 0 && isCoordinatorStarting(ws.id)) {
        return {
          ok: false,
          code: 'coordinator_starting',
          reason: 'The agent is still starting. Nothing was started. Refresh to check its progress.'
        }
      }
      for (const sessionId of previous) {
        const checked = await sessions.inspect({ projectKey: ws.projectKey, sessionId })
        refuseWhileAsleep(ws, checked)
        if (checked.state !== 'ended' && checked.state !== 'missing') {
          throw new Error(
            'The coordinator is still running or could not be checked. Nothing was started.'
          )
        }
      }
      const directory = await sessions.list({ projectKey: ws.projectKey })
      if (
        directory.sessions.some(
          (session) =>
            previous.has(session.sessionId) ||
            (session.workspaceId === ws.homeWorkspaceId &&
              session.title === `${ws.name} · Orchestrator`)
        )
      ) {
        throw new Error('A coordinator is still listed in Agent sessions. Nothing was started.')
      }
    } catch (error) {
      return {
        ok: false,
        code: 'coordinator_unavailable',
        reason: error instanceof Error ? error.message : String(error)
      }
    }
  }

  const revision = ws.revision
  ws.status = 'active'
  ws.orchestratorRestart = { ownerId: restartOwnerId, lifecycleEpoch: ws.lifecycleEpoch }
  ws.stopReason = null
  ws.revision += 1
  ws.updatedAt = nowMs()
  if (!db.updateWorkstreamCas(ws, revision)) {
    return {
      ok: false,
      code: 'stale_revision',
      reason: 'The workstream changed. Refresh before restarting.'
    }
  }

  const operationId = `restart:${sha256Hex(input.operationId).slice(0, 32)}`
  let launched: Awaited<ReturnType<Context['sessions']['launch']>> | null = null
  let reason: string | null = null
  try {
    const directory = await sessions.list({ projectKey: ws.projectKey })
    const home = await workspaces.inspect({
      projectKey: ws.projectKey,
      workspaceId: ws.homeWorkspaceId,
      hostId: ws.ownerHostId
    })
    if (!home.exists) {
      throw new Error(
        'The home workspace was removed. Use Safe close preview to archive this workstream, then create a new one with the saved brief.'
      )
    }
    if (!home.reachable) {
      throw new Error(
        'The workstream workspace could not be reached. Reconnect its host and try again. Nothing was started.'
      )
    }
    const previous = new Set(
      ws.sessions
        .filter((session) => session.role === 'orchestrator' && !session.stoppedAt)
        .map((session) => session.sessionId)
    )
    if (ws.orchestratorSessionId) {
      previous.add(ws.orchestratorSessionId)
    }
    const homeSessions = directory.sessions.filter(
      (session) => session.workspaceId === ws.homeWorkspaceId
    )
    for (const session of homeSessions) {
      if (session.title === `${ws.name} · Orchestrator`) {
        previous.add(session.sessionId)
      } else if (!ws.sessions.some((recorded) => recorded.sessionId === session.sessionId)) {
        throw new Error(
          'An unrecognized agent is still in this workstream workspace. Stop it from Agent sessions before restarting.'
        )
      }
    }
    if (
      home.activeSessions >
      new Set([...homeSessions.map((session) => session.sessionId), ...previous]).size
    ) {
      throw new Error(
        'A running agent could not be identified. Check Agent sessions on the owning host before restarting.'
      )
    }
    for (const sessionId of previous) {
      const failure = await sessions
        .stop({
          operationId: `${operationId}:stop:${sha256Hex(sessionId).slice(0, 16)}`,
          projectKey: ws.projectKey,
          sessionId
        })
        .then(
          () => null,
          (error: unknown) => error
        )
      const checked = await sessions.inspect({ projectKey: ws.projectKey, sessionId })
      // the host refuses to stop a sleeping agent it can't close, and may not know its terminal's name.
      refuseWhileAsleep(ws, checked)
      if (failure) {
        throw failure
      }
      if (checked.state !== 'ended' && checked.state !== 'missing') {
        throw new Error(
          'The previous agent has not stopped yet. Nothing was started. Try again after it stops.'
        )
      }
      for (const session of ws.sessions) {
        if (session.sessionId === sessionId) {
          session.stoppedAt = new Date(nowMs()).toISOString()
        }
      }
    }
    const isQuiet = await hasOnlyKnownAgents(
      { sessions, workspaces },
      ws,
      ws.homeWorkspaceId,
      (sessionId) =>
        !previous.has(sessionId) && ws.sessions.some((recorded) => recorded.sessionId === sessionId)
    )
    if (!isQuiet) {
      throw new Error(
        'An agent is still running in this workstream workspace. Nothing was started. Check Agent sessions before restarting.'
      )
    }
    const current = db.getWorkstream(ws.projectKey, ws.id)
    if (current?.status !== 'active' || current.lifecycleEpoch !== ws.lifecycleEpoch) {
      throw new Error('The workstream was closed while restarting. Nothing was started.')
    }
    const launchRevision = current.revision
    current.orchestratorRestartCount += 1
    current.revision += 1
    current.updatedAt = nowMs()
    if (!db.updateWorkstreamCas(current, launchRevision)) {
      throw new Error('The workstream changed before its agent could start. Refresh and try again.')
    }
    launched = await sessions.launch({
      operationId,
      projectKey: ws.projectKey,
      workspaceId: ws.homeWorkspaceId,
      hostId: ws.ownerHostId,
      agent: ws.orchestratorAgent,
      model: ws.orchestratorModel,
      title: `${ws.name} · Orchestrator`,
      systemPrompt: buildOrchestratorPreamble(current),
      prompt: current.goal || `Coordinate workstream ${current.name}.`
    })
    reason = orchestratorLaunchFailure(launched)
  } catch (error) {
    reason =
      error instanceof Error && error.message === 'scope_denied'
        ? 'The home workspace is missing or is no longer granted to Workstreams. Restore its project grant in Plugins, or use Safe close preview to archive this workstream and create a new one with the saved brief. Nothing was started.'
        : `Could not restart the agent. ${error instanceof Error ? error.message : String(error)}`
  }

  const saved = db.transaction(() => {
    const current = db.getWorkstream(ws.projectKey, ws.id)
    if (
      !current ||
      current.status !== 'active' ||
      current.lifecycleEpoch !== ws.lifecycleEpoch ||
      current.orchestratorRestart?.ownerId !== restartOwnerId
    ) {
      return null
    }
    const expected = current.revision
    for (const session of current.sessions) {
      const stopped = ws.sessions.find((old) => old.sessionId === session.sessionId)?.stoppedAt
      if (stopped) {
        session.stoppedAt = stopped
      }
    }
    if (launched?.status === 'started') {
      current.orchestratorSessionId = launched.sessionId
      current.sessions.push({
        sessionId: launched.sessionId,
        role: 'orchestrator',
        memberKey: current.members.find((member) => member.kind === 'home')?.memberKey ?? null,
        hostId: current.ownerHostId,
        agent: launched.agent,
        model: launched.model,
        startedAt: launched.startedAt,
        stoppedAt: null
      })
    }
    current.status = reason ? 'stopped' : 'active'
    if (!reason) {
      retireClosedConsultations(current, nowMs())
      carryOpenQuestions(current, true)
    }
    current.orchestratorRestart = null
    current.stopReason = reason
    current.revision += 1
    current.updatedAt = nowMs()
    return db.updateWorkstreamCas(current, expected) ? current : null
  })
  if (!saved) {
    if (launched?.status === 'started') {
      await sessions.stop({
        operationId: `${operationId}:closed`,
        projectKey: ws.projectKey,
        sessionId: launched.sessionId
      })
    }
    return {
      ok: false,
      code: 'not_active',
      reason: 'The workstream was closed while restarting. Refresh to see its current state.'
    }
  }
  if (reason || launched?.status !== 'started') {
    return {
      ok: false,
      code: 'restart_failed',
      reason: reason ?? 'The agent could not be started.'
    }
  }
  return { ok: true, sessionId: launched.sessionId, workstream: saved }
}

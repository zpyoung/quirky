import { rm } from 'node:fs/promises'
import type { PipelineDefinition } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { readWorkstreamDoc } from './workstream-folder'
import type { AttachSingleMember } from './workstream-one-off-create'
import type { WorkstreamLifecyclePipelineHooks } from './workstream-lifecycle'
import type { WorkstreamRecordBook } from './workstream-record-book'
import type { WorkstreamPorts } from './workstream-service-ports'

export type RecoveryDeps = {
  book: WorkstreamRecordBook
  ports: WorkstreamPorts
  hooks: WorkstreamLifecyclePipelineHooks | undefined
  attachMember: AttachSingleMember | undefined
  launchOrchestrator: (id: string, mode: 'fresh' | 'reopen', brief: string) => Promise<void>
  recoverLiaison: (id: string) => Promise<boolean>
}

export type ResumeCreateOptions = {
  /** Raises the attempt stored on the record when a Retry finds it still unfinished. */
  attempt?: number
  /** The pipeline to apply when none is pinned and the record has none yet. */
  pipelineId?: string
}

async function sessionIsLive(ports: WorkstreamPorts, sessionId: string): Promise<boolean> {
  if (!ports.isSessionLive) {
    throw new Error('Cannot tell whether the orchestrator session is running on this host.')
  }
  return ports.isSessionLive(sessionId)
}

/**
 * Brings the orchestrator of a half-made record to running without a second session: a session
 * the runtime already has is adopted, and only a definite "none" launches one. Throws when the
 * runtime cannot tell, or when the launch still leaves the orchestrator stopped.
 */
async function adoptOrLaunchOrchestrator(deps: RecoveryDeps, id: string): Promise<void> {
  const { book, ports } = deps
  await book.serialize(id, async () => {
    const record = book.require(id)
    if (record.archivedAt !== null || record.orchestrator.state === 'running') {
      return
    }
    const sessionId = record.orchestrator.agentSessionId
    if (sessionId && (await sessionIsLive(ports, sessionId))) {
      await book.commit(id, (draft) => {
        draft.orchestrator.state = 'running'
      })
      return
    }
    const brief = await readWorkstreamDoc(record.home.folderPath, 'brief')
    await deps.launchOrchestrator(id, 'fresh', brief.trim())
    if (book.require(id).orchestrator.state !== 'running') {
      throw new Error('The orchestrator did not start.')
    }
  })
}

/**
 * Finishes a half-made workstream in place, doing only what is missing: the journal entry is
 * dropped, the member attached, the pipeline applied and the orchestrator adopted or launched.
 * It never removes the record.
 */
export async function resumeCreateRecord(
  deps: RecoveryDeps,
  id: string,
  pinned: PipelineDefinition | undefined,
  options: ResumeCreateOptions
): Promise<Workstream> {
  const { book, hooks } = deps
  const record = book.requireOwned(id)
  if (record.archivedAt !== null) {
    return structuredClone(record)
  }
  if (record.origin) {
    await book.journal.finish(record.origin.stepKey)
  }
  const { attempt } = options
  if (attempt !== undefined && record.origin && record.origin.attempt < attempt) {
    await book.mutate(id, (draft) => {
      if (draft.origin) {
        draft.origin.attempt = attempt
      }
    })
  }
  if (record.oneOff && record.members.length === 0) {
    if (!deps.attachMember) {
      throw new Error('one_off_attach_unavailable')
    }
    await deps.attachMember(
      id,
      { hostId: record.oneOff.hostId, workspaceKey: record.oneOff.workspaceKey },
      'user'
    )
  }
  const pipelineId = pinned?.id ?? options.pipelineId
  if (!book.require(id).pipelineRun && pipelineId) {
    await hooks?.onPipelineApplyOnCreate?.(id, pipelineId, null, pinned)
  }
  if (book.require(id).pipelineRun?.status !== 'completed') {
    await adoptOrLaunchOrchestrator(deps, id)
  }
  if (!record.oneOff && book.require(id).settings.liaisonEnabled === true) {
    await deps.recoverLiaison(id)
  }
  return structuredClone(book.require(id))
}

/**
 * Gives up on a half-made workstream, only when everything it started is proven gone. Every step
 * it cannot confirm is named in `remaining` and nothing is removed then, so a failed attempt to
 * clean up never destroys work that may still be running.
 */
export async function abandonCreateRecord(
  deps: RecoveryDeps,
  id: string
): Promise<{ proven: boolean; remaining: string[] }> {
  const { book, ports } = deps
  const record = book.all().find((entry) => entry.id === id) ?? null
  const entry = record ? null : book.journal.findByWorkstreamId(id)
  const remaining: string[] = []
  if (record) {
    const sessionIds: { label: string; id: string }[] = []
    const orchestratorId = record.orchestrator.agentSessionId
    if (orchestratorId) {
      await ports.stopOrchestrator(orchestratorId).catch(() => undefined)
      sessionIds.push({ label: 'the orchestrator session', id: orchestratorId })
    }
    await Promise.resolve(deps.hooks?.onWorkstreamClosed?.(record)).catch(() => undefined)
    const stages = record.pipelineRun ? Object.values(record.pipelineRun.stages) : []
    for (const stage of stages) {
      for (const binding of stage.sessions) {
        if (binding.endedAt === null) {
          sessionIds.push({
            label: `the stage session ${binding.sessionId}`,
            id: binding.sessionId
          })
        }
      }
    }
    for (const session of sessionIds) {
      const live = await sessionIsLive(ports, session.id).catch(() => true)
      if (live) {
        remaining.push(session.label)
      }
    }
    await Promise.resolve(ports.releaseWorkers?.(record.runId)).catch(() => undefined)
    if (ports.liveWorkerCount(record.runId) > 0) {
      remaining.push('the workers of the run')
    }
  }
  if (remaining.length > 0) {
    return { proven: false, remaining }
  }
  const folderPath = record?.home.folderPath ?? entry?.folderPath ?? null
  const homeScope = record ? parseWorkspaceKey(record.home.workspaceKey) : null
  const homeId =
    homeScope?.type === 'folder'
      ? homeScope.folderWorkspaceId
      : ((folderPath ? await ports.findFolderWorkspaceByPath?.(folderPath) : null)?.id ?? null)
  try {
    if (record) {
      await book.remove(id)
    }
    if (homeId) {
      await ports.removeFolderWorkspace(homeId)
    }
    if (folderPath) {
      await rm(folderPath, { recursive: true, force: true })
    }
    const stepKey = record?.origin?.stepKey ?? entry?.stepKey
    if (stepKey) {
      await book.journal.finish(stepKey)
    }
  } catch (error) {
    return {
      proven: false,
      remaining: [`the clean-up: ${error instanceof Error ? error.message : String(error)}`]
    }
  }
  return { proven: true, remaining: [] }
}

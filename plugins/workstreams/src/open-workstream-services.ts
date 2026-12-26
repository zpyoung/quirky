import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { applyAcceptedOwnerAnswers } from './domain/workstream-approval-sync'
import { WorkstreamClose } from './domain/workstream-close'
import { WorkstreamCoordination } from './domain/workstream-coordination'
import { WorkstreamDecisions } from './domain/workstream-decisions'
import { WorkstreamLifecycle } from './domain/workstream-lifecycle'
import { recoverInterruptedOrchestratorRestarts } from './domain/workstream-orchestrator-restart'
import { WorkstreamsDb } from './store/workstreams-db'
import type { WorkstreamServices } from './worker-tools'

export async function openServices(context: Context): Promise<WorkstreamServices> {
  const dir = await context.profile.directory()
  const db = new WorkstreamsDb(join(dir.path, 'workstreams.db'))
  recoverInterruptedOrchestratorRestarts(db, context.invocation?.projectKeys ?? [])
  const lifecycle = new WorkstreamLifecycle(db, {
    projects: context.projects,
    workspaces: context.workspaces,
    sessions: context.sessions,
    executionLeases: context.executionLeases
  })
  const coordination = new WorkstreamCoordination(db, {
    workspaces: context.workspaces,
    sessions: context.sessions
  })
  const decisions = new WorkstreamDecisions(db, {
    ownerApprovals: context.ownerApprovals,
    sessions: context.sessions
  })
  return { db, lifecycle, coordination, decisions, closer: openCloser(context, db) }
}

export function openCloser(context: Context, db: WorkstreamsDb): WorkstreamClose {
  return new WorkstreamClose(db, {
    workspaces: context.workspaces,
    sessions: context.sessions,
    projects: context.projects,
    ownerApprovals: context.ownerApprovals,
    applyAcceptedAnswers: (projectKey) => applyAcceptedOwnerAnswers(context, db, projectKey)
  })
}

import { randomUUID } from 'node:crypto'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { createStructuredAgentSessionId } from '../../shared/structured-agent-session-create'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { executeAgentLaunch } from '../agent-launch/agent-launch-executor'
import { agentLaunchSurfaceFactory } from '../runtime/rpc/methods/agent-launch-surfaces'
import { agentLaunchWorkspaceFactory } from '../runtime/rpc/methods/agent-launch-worktree-creation'
import type { AgentJournalMessageItem } from '../../shared/agent-session-journal-types'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { createStructuredAgentSessionOperationId } from '../../shared/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '../../shared/structured-agent-session-send-mutation'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../shared/workspace-scope'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { WorkflowPorts } from './plugin-workflows'
import { beforeDispatch } from './plugin-job-effects'
import { operationDigest } from './plugin-workflow-store'

const WORKFLOW_HOST_CALLER = { callerKey: 'host:plugin-workflows' } as const

function selectorFor(workspaceKey: WorkspaceKey): string {
  const scope = parseWorkspaceKey(workspaceKey)
  if (!scope) {
    throw new Error(`Not a workspace key: ${workspaceKey}`)
  }
  return scope.type === 'worktree' ? `id:${scope.worktreeId}` : `id:${workspaceKey}`
}

function workspaceKeyForSession(location: {
  workspaceKind: string
  workspaceId: string
}): WorkspaceKey {
  if (location.workspaceKind !== 'folder') {
    return worktreeWorkspaceKey(location.workspaceId)
  }
  const scope = parseWorkspaceKey(location.workspaceId)
  return folderWorkspaceKey(
    scope?.type === 'folder' ? scope.folderWorkspaceId : location.workspaceId
  )
}

async function sendStructuredTurn(sessionId: string, text: string): Promise<{ ok: boolean }> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return { ok: false }
  }
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  }
  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID, Date.now()),
    expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
    body
  })
  const result = await host.send(WORKFLOW_HOST_CALLER, mutation)
  return { ok: result.ok }
}

function records(project: string, runtime: QuirkyRuntimeService) {
  const projects = project.startsWith('project:') ? runtime.listProjects() : undefined
  return (getStructuredAgentSessionHost()?.deps.store.listRecords() ?? []).filter((r) => {
    const { location } = r
    if (location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      return false
    }
    if (location.workspaceKind === 'folder') {
      return workspaceKeyForSession(location) === project
    }
    const repoId = getRepoIdFromWorktreeId(location.workspaceId)
    if (!projects) {
      return repoId === project
    }
    const owners = projects.filter((p) => p.sourceRepoIds.includes(repoId))
    return owners.length === 1 && `project:${owners[0]!.id}` === project
  })
}
function sourceFor(project: string, session: string, runtime: QuirkyRuntimeService) {
  const record = records(project, runtime).find(
    (r) => operationDigest([project, r.sessionId]) === session
  )
  if (!record) {
    throw new Error('scope_denied')
  }
  return record
}
export function pluginWorkflowPorts(runtime: QuirkyRuntimeService): WorkflowPorts {
  return {
    completed: (project) =>
      records(project, runtime)
        .flatMap((r) => {
          const completedAt = r.sleptAt ?? r.lease.deathEvidence?.observedAt
          if (!completedAt) {
            return []
          }
          const session = operationDigest([project, r.sessionId])
          const eventId = operationDigest([session, completedAt])
          return [{ session, eventId, cursor: eventId, projectId: project, completedAt }]
        })
        .sort((a, b) => a.completedAt - b.completedAt || a.eventId.localeCompare(b.eventId)),
    start: async (project, source, prompt, check) => {
      const { sourceRecord, agent, scope } = await beforeDispatch(async () => {
        const sourceRecord = sourceFor(project, source, runtime)
        const agent = process.env.QUIRKY_PLUGIN_REVIEW_AGENT
        if (!isTuiAgent(agent) || !(sourceRecord.sleptAt || sourceRecord.lease.deathEvidence)) {
          throw new Error('scope_denied')
        }
        const workspace = workspaceKeyForSession(sourceRecord.location)
        const scope = await runtime.showTerminalWorkspaceLaunchScope(selectorFor(workspace))
        check()
        return { sourceRecord, agent, scope }
      })
      const sessionId = createStructuredAgentSessionId(agent, randomUUID)
      const context = { runtime }
      const result = await executeAgentLaunch({
        runtime,
        intent: {
          agent,
          target: {
            kind: 'existing',
            worktree: scope.id,
            workspacePath: scope.path,
            connectionId: scope.connectionId
          },
          surface: 'chat',
          sessionId,
          prompt: {
            text: `${prompt}\nSource Quirky session ${sourceRecord.sessionId}`,
            delivery: 'submit'
          },
          sessionOptions: { permissionMode: 'ask' }
        },
        surfaces: agentLaunchSurfaceFactory(context, undefined, undefined, false, undefined, {
          early: null,
          presentation: 'background'
        }),
        workspaces: agentLaunchWorkspaceFactory(context, agent)
      })
      if (result.outcome.kind !== 'structured') {
        throw new Error('outcome_unknown')
      }
      return { state: 'running', session: operationDigest([project, result.outcome.sessionId]) }
    },
    inspect: async (project, session) => {
      const record = sourceFor(project, session, runtime)
      const snapshot = await getStructuredAgentSessionHost()?.journalSnapshot(record.sessionId)
      const turn = snapshot?.items.map((i) => readAgentJournalTurn(i.body)).findLast((t) => !!t)
      if (!turn || turn.state === 'running') {
        return { session, state: record.lease.deathEvidence ? 'unavailable' : 'running' }
      }
      if (turn.outcome !== 'success') {
        return { session, state: 'unavailable' }
      }
      const last = snapshot?.items.findLast(
        (i) => i.body.kind === 'message' && i.body.role === 'assistant'
      )?.body
      const summary =
        last?.kind === 'message'
          ? last.blocks
              .flatMap((b) => (b.type === 'text' ? [b.text] : []))
              .join('\n')
              .slice(0, 8192)
          : ''
      return { session, state: summary ? 'completed' : 'unavailable', summary }
    },
    message: async (project, session, prompt, check) => {
      const record = await beforeDispatch(async () => {
        const record = sourceFor(project, session, runtime)
        if (record.provider !== process.env.QUIRKY_PLUGIN_REVIEW_AGENT) {
          throw new Error('scope_denied')
        }
        check()
        return record
      })
      if (!(await sendStructuredTurn(record.sessionId, prompt)).ok) {
        throw new Error('outcome_unknown')
      }
      return { session, state: 'running' }
    }
  }
}

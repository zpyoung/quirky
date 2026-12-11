import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../shared/workspace-scope'
import { currentLocalStageBinding, isWorkstreamLead } from './pipeline-context'

export type CheckApprovalScope = 'current' | 'unverified' | null

/** A continued conversation can still hold a request from its preceding assignment. */
export function checkApprovalScope(
  workstreams: Iterable<Workstream>,
  record: AgentSessionRecord
): CheckApprovalScope {
  const { sessionId, location } = record
  const kind = location.workspaceKind === 'folder' ? 'folder' : 'worktree'
  const scope = parseWorkspaceKey(location.workspaceId)
  const workspaceKey = scope
    ? scope.type === kind
      ? location.workspaceId
      : null
    : kind === 'folder'
      ? folderWorkspaceKey(location.workspaceId)
      : worktreeWorkspaceKey(location.workspaceId)
  let checks = 0
  let bindings = 0
  let current = false
  let isLead = false
  for (const workstream of workstreams) {
    const run = workstream.pipelineRun
    isLead ||= isWorkstreamLead(workstream, sessionId)
    if (!run) {
      continue
    }
    let hasCheck = false
    for (const stage of Object.values(run.stages)) {
      for (const binding of stage.sessions) {
        if (binding.sessionId === sessionId) {
          bindings += 1
          if (binding.role === 'check') {
            checks += 1
            hasCheck = true
          }
        }
      }
    }
    if (!hasCheck || bindings !== 1) {
      continue
    }
    const binding = currentLocalStageBinding(workstream, sessionId)
    if (
      record.provider !== 'claude' ||
      location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      workstream.ownerHostId !== LOCAL_EXECUTION_HOST_ID ||
      !binding ||
      binding.role !== 'check' ||
      binding.surface !== 'chat' ||
      binding.agent !== record.provider ||
      binding.taintedAsAuthor
    ) {
      continue
    }
    const target = binding.memberKey
      ? workstream.members.find((member) => member.workspaceKey === binding.memberKey)
      : workstream.home
    if (target?.hostId !== LOCAL_EXECUTION_HOST_ID || target.workspaceKey !== workspaceKey) {
      continue
    }
    current = true
  }
  return checks === 0 ? null : current && bindings === 1 && !isLead ? 'current' : 'unverified'
}

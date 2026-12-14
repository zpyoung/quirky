import type { Invocation } from '@quirky/plugin-sdk'
import { resolveProjectKey } from './issue-project-resolution'
import type { IssueActor } from './issue-types'
import { parseWorkspaceKey, type ProjectCatalog } from './projects'

export function toolActor(caller: Invocation, catalog: ProjectCatalog): IssueActor {
  if (caller.kind === 'desktop' || caller.kind === 'paired-device') {
    return { kind: 'human' }
  }
  if (caller.kind === 'avatar' || caller.kind === 'bot') {
    return {
      kind: 'agent',
      tool: caller.kind,
      model: null,
      session: { agentSessionId: caller.subject }
    }
  }
  const { source } = caller
  if (!source) {
    return { kind: 'unknown-agent' }
  }
  const workspace = parseWorkspaceKey(source.workspace)
  if (
    caller.kind !== 'local-cli' ||
    caller.projectKeys.length !== 1 ||
    !workspace ||
    resolveProjectKey({ workspace: source.workspace }, catalog) !== caller.projectKeys[0]
  ) {
    throw new Error('scope_denied')
  }
  const worktree =
    workspace.type === 'worktree'
      ? {
          worktreeId: workspace.worktreeId,
          ...(source.branch ? { branch: source.branch } : {}),
          ...(source.commit ? { commit: source.commit } : {})
        }
      : {}
  return {
    kind: 'agent',
    tool: source.agent,
    model: null,
    session: { agentSessionId: source.session },
    ...worktree
  }
}

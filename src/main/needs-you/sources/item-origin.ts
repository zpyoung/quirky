import type { InboxItemOrigin } from '../../../shared/avatar/avatar-types'

/** The names a row prints for the workspace an item came from. */
export type WorkspaceLabels = {
  projectLabel: string | null
  workspaceLabel: string | null
  workspaceKind: 'git' | 'folder-workspace' | null
}

type WorkspaceLabelReader = (workspaceId: string) => WorkspaceLabels | null

let readWorkspaceLabels: WorkspaceLabelReader | null = null
let readAgentName: ((subject: OriginSubject) => string | null) | null = null

/** Installs the owning host's conversation-name reader for terminal and chat questions. */
export function setItemAgentNameReader(reader: typeof readAgentName): void {
  readAgentName = reader
}

/** Installs the host's reader of project and worktree or folder names; null until startup, and in tests. */
export function setWorkspaceLabelReader(reader: WorkspaceLabelReader | null): void {
  readWorkspaceLabels = reader
}

/** What a source knows about where its item came from; the readers fill in the names it doesn't. */
export type OriginSubject = {
  worktreeId?: string | null
  paneKey?: string | null
  sessionId?: string | null
  workstreamId?: string | null
  workstreamLabel?: string | null
  loopLabel?: string | null
  agentLabel?: string | null
}

function safely<T>(read: () => T | null): T | null {
  try {
    return read()
  } catch {
    // a label is presentation: an item without one still shows
    return null
  }
}

/** The workspace's names, or all-null when it is unknown or no reader is installed. */
export function describeWorkspace(workspaceId: string | null | undefined): WorkspaceLabels {
  const labels =
    workspaceId && readWorkspaceLabels
      ? safely(() => readWorkspaceLabels?.(workspaceId) ?? null)
      : null
  return labels ?? { projectLabel: null, workspaceLabel: null, workspaceKind: null }
}

/** The origin path an item carries, with real project, workspace, workstream, loop and agent names. */
export function describeItemOrigin(subject: OriginSubject): InboxItemOrigin {
  const workspace = describeWorkspace(subject.worktreeId)
  const agentName = readAgentName ? safely(() => readAgentName?.(subject) ?? null) : null
  const workstreamId = subject.workstreamId ?? null
  const workstreamLabel = subject.workstreamLabel ?? null
  return {
    ...workspace,
    workspaceLabel: workspace.workspaceLabel ?? agentName,
    worktreeId: subject.worktreeId ?? null,
    paneKey: subject.paneKey ?? null,
    workstreamId,
    workstreamLabel,
    loopLabel: subject.loopLabel ?? null,
    agentLabel: subject.agentLabel ?? (workspace.workspaceLabel ? agentName : null)
  }
}

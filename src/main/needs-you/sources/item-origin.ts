import type { InboxItemOrigin } from '../../../shared/avatar/avatar-types'

/** The names a row prints for the workspace an item came from. */
export type WorkspaceLabels = {
  projectLabel: string | null
  workspaceLabel: string | null
  workspaceKind: 'git' | 'folder-workspace' | null
}

type WorkspaceLabelReader = (workspaceId: string) => WorkspaceLabels | null
type WorkstreamLabelReader = (workstreamId: string) => string | null

let readWorkspaceLabels: WorkspaceLabelReader | null = null
let readWorkstreamLabel: WorkstreamLabelReader | null = null

/** Installs the host's reader of project and worktree or folder names; null until startup, and in tests. */
export function setWorkspaceLabelReader(reader: WorkspaceLabelReader | null): void {
  readWorkspaceLabels = reader
}

/** Installs the reader of workstream names, owned by the workstream service that knows them. */
export function setWorkstreamLabelReader(reader: WorkstreamLabelReader | null): void {
  readWorkstreamLabel = reader
}

/** What a source knows about where its item came from; the readers fill in the names it doesn't. */
export type OriginSubject = {
  worktreeId?: string | null
  paneKey?: string | null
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
  const workstreamId = subject.workstreamId ?? null
  const workstreamLabel =
    subject.workstreamLabel ??
    (workstreamId && readWorkstreamLabel
      ? safely(() => readWorkstreamLabel?.(workstreamId) ?? null)
      : null)
  return {
    ...workspace,
    worktreeId: subject.worktreeId ?? null,
    paneKey: subject.paneKey ?? null,
    workstreamId,
    workstreamLabel,
    loopLabel: subject.loopLabel ?? null,
    agentLabel: subject.agentLabel ?? null
  }
}

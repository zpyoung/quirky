/** SSH hosts written into a stopped profile, so the next launch finds them already saved. */
import type { FolderWorkspace } from '../../../src/shared/folder-workspace-types'
import type { ProjectGroup } from '../../../src/shared/project-group-types'
import type { Repo } from '../../../src/shared/repo-types'
import type { SshTargetCreateInput } from '../../../src/shared/ssh-types'
import { normalizeSshTarget } from '../../../src/main/persistence/leasing-ssh-ptys/ssh-normalization'
import { mutateStoppedProfileState } from './persisted-profile-state'

function pushRow(state: Record<string, unknown>, field: string, row: unknown): void {
  const rows = state[field]
  state[field] = [...(Array.isArray(rows) ? rows : []), row]
}

function nextGeneration(state: Record<string, unknown>): number {
  const targets = Array.isArray(state.sshTargets) ? state.sshTargets : []
  const counter =
    typeof state.sshTargetGenerationCounter === 'number' ? state.sshTargetGenerationCounter : 0
  return (
    Math.max(
      counter,
      ...targets.map((target) => (typeof target?.generation === 'number' ? target.generation : 0))
    ) + 1
  )
}

/** As SshConnectionStore.addTarget registers it: config alias, manual source, fresh generation. */
export function seedSavedSshHost(userDataDir: string, input: SshTargetCreateInput): string {
  const targetId = `ssh-seeded-${Date.now()}`
  mutateStoppedProfileState(userDataDir, (state) => {
    const generation = nextGeneration(state)
    state.sshTargetGenerationCounter = generation
    pushRow(
      state,
      'sshTargets',
      normalizeSshTarget({
        ...input,
        id: targetId,
        configHost: input.host,
        source: 'manual',
        generation
      })
    )
  })
  return targetId
}

/** A project this computer keeps for the host itself, as builds before managed servers saved one. */
export function seedDirectSshProject(
  userDataDir: string,
  targetId: string,
  repoPath: string
): Repo {
  const repo: Repo = {
    id: `repo-${targetId}`,
    path: repoPath,
    displayName: 'Remote project',
    badgeColor: '#737373',
    addedAt: Date.now(),
    connectionId: targetId
  }
  mutateStoppedProfileState(userDataDir, (state) => pushRow(state, 'repos', repo))
  return repo
}

/** The folder workspace counterpart of `seedDirectSshProject`, with the group that holds it. */
export function seedDirectSshFolder(
  userDataDir: string,
  targetId: string,
  input: { name: string; folderPath: string }
): void {
  const now = Date.now()
  const group: ProjectGroup = {
    id: `group-${targetId}`,
    name: 'Remote folders',
    parentPath: input.folderPath,
    connectionId: targetId,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: now,
    updatedAt: now
  }
  const folder: FolderWorkspace = {
    id: `folder-${targetId}`,
    projectGroupId: group.id,
    name: input.name,
    folderPath: input.folderPath,
    connectionId: targetId,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now
  }
  mutateStoppedProfileState(userDataDir, (state) => {
    pushRow(state, 'projectGroups', group)
    pushRow(state, 'folderWorkspaces', folder)
  })
}

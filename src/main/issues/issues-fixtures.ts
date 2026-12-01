import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { IssueActor } from '../../shared/issues/issue-types'
import type { Project } from '../../shared/project-types'
import type { ProjectGroup } from '../../shared/project-group-types'
import type { Repo } from '../../shared/repo-types'
import type { Worktree } from '../../shared/worktree/types'
import type { LedgerCatalog } from '../ledger/ledger-owner-resolution'

export const HUMAN: IssueActor = { kind: 'human' }
export const UNKNOWN_AGENT: IssueActor = { kind: 'unknown-agent' }

export function agentActor(tool = 'claude', session = 'session-1'): IssueActor {
  return {
    kind: 'agent',
    tool,
    model: 'opus',
    session: { agentSessionId: session, terminalHandle: `term-${session}` },
    worktreeId: 'repo-quirky::/work/quirky',
    branch: 'main'
  }
}

export function fixtureProject(id: string, displayName: string, sourceRepoIds: string[]): Project {
  return {
    id,
    displayName,
    badgeColor: '#888888',
    sourceRepoIds,
    createdAt: 1,
    updatedAt: 1
  }
}

export function fixtureRepo(id: string, displayName: string, projectGroupId: string | null): Repo {
  return {
    id,
    path: `/work/${displayName}`,
    displayName,
    badgeColor: '#888888',
    addedAt: 1,
    projectGroupId
  }
}

export function fixtureGroup(id: string, name: string, parentGroupId: string | null): ProjectGroup {
  return {
    id,
    name,
    parentPath: null,
    parentGroupId,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1
  }
}

export function fixtureFolder(id: string, name: string, projectGroupId: string): FolderWorkspace {
  return {
    id,
    projectGroupId,
    name,
    folderPath: `/folders/${name}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
}

export function fixtureWorktree(id: string, repoId: string, projectId: string): Worktree {
  return {
    id,
    repoId,
    projectId,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    path: `/work/${id}`,
    head: 'abc123',
    branch: 'main',
    isBare: false,
    isMainWorktree: true
  }
}

/** Two git projects (quirky, quirky-mobile) in group "platform", plus a folder workspace "notes". */
export function fixtureCatalog(): LedgerCatalog {
  return {
    projects: [
      fixtureProject('p-quirky', 'quirky', ['repo-quirky']),
      fixtureProject('p-mobile', 'quirky-mobile', ['repo-mobile'])
    ],
    groups: [fixtureGroup('g-platform', 'platform', null), fixtureGroup('g-notes', 'notes', null)],
    folders: [fixtureFolder('f-notes', 'notes', 'g-notes')],
    worktrees: [
      fixtureWorktree('repo-quirky::/work/quirky', 'repo-quirky', 'p-quirky'),
      fixtureWorktree('repo-mobile::/work/mobile', 'repo-mobile', 'p-mobile')
    ],
    repos: [
      fixtureRepo('repo-quirky', 'quirky', 'g-platform'),
      fixtureRepo('repo-mobile', 'quirky-mobile', 'g-platform')
    ]
  }
}

export const QUIRKY_TARGET = { workspace: 'repo-quirky::/work/quirky' }
export const QUIRKY_KEY = 'project:p-quirky'
